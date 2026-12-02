using System.Collections.Immutable;
using static Enginia360.Modules.PricingManagement.Determination.DeterminationError;

namespace Enginia360.Modules.PricingManagement.Determination;

internal static class PricingDeterminationEngine
{
    private sealed class Rejected(DeterminationError error) : Exception
    {
        public DeterminationError Error { get; } = error;
    }

    public static DeterminationResult Determine(DeterminationContext context, DeterminationConfiguration configuration, bool trace)
    {
        var events = trace ? ImmutableArray.CreateBuilder<PricingTraceEvent>() : null;
        try
        {
            ValidateContext(context, configuration);
            Note(events, PricingTraceCode.CONTEXT_ACCEPTED, context.Item.ItemId);
            var price = ResolveList(context, configuration, events);
            var policy = ResolvePolicy(context.Request, configuration, events);
            var conditions = policy.Target is null ? [] : ResolveConditions(context, price.ListId, policy.Target, events);
            return new(context.Request, null, price, policy.Result, conditions, events?.ToImmutable()) { ItemContext = context.Item };
        }
        catch (Rejected rejected)
        {
            return new(context.Request, rejected.Error, null, null, [], events?.ToImmutable());
        }
    }

    private static void ValidateContext(DeterminationContext context, DeterminationConfiguration configuration)
    {
        var (request, item, partner) = context;
        if (request.Scope.TenantId == Guid.Empty || request.Scope.CompanyId == Guid.Empty ||
            request.ItemId == Guid.Empty || request.BusinessPartnerId == Guid.Empty || request.Quantity <= 0 ||
            request.PricingDate == default || !Enum.IsDefined(request.Direction) || !Enum.IsDefined(item.Nature) ||
            request.CurrencyCode is not { Length: 3 } || request.CurrencyCode.Any(c => c is < 'A' or > 'Z') ||
            item.Scope != request.Scope || partner.Scope != request.Scope || item.ItemId != request.ItemId ||
            partner.BusinessPartnerId != request.BusinessPartnerId)
            throw new Rejected(INVALID_PRICING_CONTEXT);

        Require(configuration.Scope == request.Scope && !configuration.ListAssignments.IsDefault &&
            !configuration.Lists.IsDefault && !configuration.PolicyAssignments.IsDefault && !configuration.Policies.IsDefault);
        var sale = request.Direction == PriceListDirection.SALE;
        if (!(sale ? partner.SaleEnabled : partner.PurchaseEnabled)) throw new Rejected(BUSINESS_PARTNER_NOT_ELIGIBLE);
        if (!(sale ? item.SaleEnabled : item.PurchaseEnabled)) throw new Rejected(INVALID_PRICING_CONTEXT);
        if (request.UnitOfMeasureId == Guid.Empty || item.AllowedUnitIds.IsDefaultOrEmpty ||
            !item.AllowedUnitIds.Contains(request.UnitOfMeasureId)) throw new Rejected(INVALID_ITEM_UOM);
    }

    private static ResolvedBasePrice ResolveList(DeterminationContext context, DeterminationConfiguration config,
        ImmutableArray<PricingTraceEvent>.Builder? events)
    {
        var (request, item, _) = context;
        var candidates = config.ListAssignments.Where(a => a.Scope == request.Scope && a.Direction == request.Direction &&
            a.CurrencyCode == request.CurrencyCode && a.Status == PricingAssignmentStatus.PUBLISHED && a.Period.Contains(request.PricingDate) &&
            Matches(a.BusinessPartnerId, request.BusinessPartnerId) && Matches(a.BrandId, item.BrandId) &&
            Matches(a.CategoryId, item.CategoryId) && Matches(a.ItemId, item.ItemId) && Matches(a.Nature, item.Nature));
        var ranks = candidates.GroupBy(a => (a.BusinessPartnerId.HasValue, a.Priority,
            Specificity(a.BrandId.HasValue, a.CategoryId.HasValue, a.ItemId.HasValue, a.Nature.HasValue)))
            .OrderByDescending(rank => rank.Key);

        var missing = false;
        foreach (var rank in ranks)
        {
            var assignment = Unique(rank, AMBIGUOUS_PRICE_LIST_ASSIGNMENT)!;
            Require(assignment.Id != Guid.Empty && assignment.Priority >= 0);
            var list = GetList(config, assignment.ListId, request);
            Require(list.CurrencyCode == request.CurrencyCode);
            Note(events, PricingTraceCode.LIST_ASSIGNMENT_CONSIDERED, assignment.Id, list.Id);
            var price = FindBasePrice(request, list, assignment.Id);
            if (price is not null)
            {
                Note(events, PricingTraceCode.BASE_PRICE_SELECTED, price.VersionId, price.TierId);
                return price;
            }

            Note(events, PricingTraceCode.BASE_PRICE_MISSING, list.Id);
            if (!assignment.FallbackAllowed) throw new Rejected(BASE_PRICE_NOT_FOUND);
            Note(events, PricingTraceCode.FALLBACK_ALLOWED, assignment.Id, list.Id);
            missing = true;
        }

        if (config.DefaultListId is Guid defaultId)
        {
            var list = GetList(config, defaultId, request);
            // Il predefinito è configurato per direzione, non per valuta.
            if (list.CurrencyCode == request.CurrencyCode)
            {
                Note(events, PricingTraceCode.DEFAULT_LIST_CONSIDERED, list.Id);
                var price = FindBasePrice(request, list, null);
                if (price is not null)
                {
                    Note(events, PricingTraceCode.BASE_PRICE_SELECTED, price.VersionId, price.TierId);
                    return price;
                }
                Note(events, PricingTraceCode.BASE_PRICE_MISSING, list.Id);
                missing = true;
            }
        }

        throw new Rejected(missing ? BASE_PRICE_NOT_FOUND : PRICE_LIST_NOT_RESOLVED);
    }

    private static DeterminationPriceList GetList(DeterminationConfiguration config, Guid listId, PricingRequest request)
    {
        var list = Unique(config.Lists.Where(l => l.Id == listId && l.Scope == request.Scope));
        if (list is null || listId == Guid.Empty || list.Direction != request.Direction)
            throw new Rejected(INVALID_PRICING_CONFIGURATION);
        return list;
    }

    private static ResolvedBasePrice? FindBasePrice(PricingRequest request, DeterminationPriceList list, Guid? assignmentId)
    {
        if (list.Status != PriceListStatus.ACTIVE) throw new Rejected(PRICE_LIST_NOT_AVAILABLE);
        Require(Enum.IsDefined(list.Basis) && !string.IsNullOrWhiteSpace(list.Code) && !list.Items.IsDefault);
        var item = Unique(list.Items.Where(i => i.ItemId == request.ItemId && i.UnitOfMeasureId == request.UnitOfMeasureId));
        if (item is null) return null;
        Require(item.Id != Guid.Empty && !item.Versions.IsDefault);
        var version = Unique(item.Versions.Where(v => v.Status == PriceListItemVersionStatus.PUBLISHED &&
            v.Period.Contains(request.PricingDate)), AMBIGUOUS_PRICE_VERSION);
        if (version is null) return null;
        Require(version.Id != Guid.Empty && !version.Tiers.IsDefaultOrEmpty && version.Tiers.Any(t => t.MinimumQuantity == 0) &&
            version.Tiers.Select(t => t.MinimumQuantity).Distinct().Count() == version.Tiers.Length &&
            version.Tiers.Select(t => t.Id).Distinct().Count() == version.Tiers.Length &&
            version.Tiers.All(t => t.Id != Guid.Empty && ValidDecimal(t.MinimumQuantity) && ValidDecimal(t.Price) &&
                t.PriceQuantity > 0 && ValidDecimal(t.PriceQuantity)));
        var tier = version.Tiers.Where(t => t.MinimumQuantity <= request.Quantity).MaxBy(t => t.MinimumQuantity)!;
        return new(assignmentId, list.Id, list.Code, item.Id, version.Id, tier.Id, list.Basis, tier.Price, tier.PriceQuantity, tier.MinimumQuantity);
    }

    private static (ResolvedPricingPolicy Result, DeterminationPolicy? Target) ResolvePolicy(PricingRequest request,
        DeterminationConfiguration config, ImmutableArray<PricingTraceEvent>.Builder? events)
    {
        var best = config.PolicyAssignments.Where(a => a.Scope == request.Scope && a.Direction == request.Direction &&
            a.Status == PricingAssignmentStatus.PUBLISHED && a.Period.Contains(request.PricingDate) &&
            Matches(a.BusinessPartnerId, request.BusinessPartnerId))
            .GroupBy(a => (a.BusinessPartnerId.HasValue, a.Priority)).OrderByDescending(rank => rank.Key).FirstOrDefault();
        if (best is null)
        {
            Note(events, PricingTraceCode.NO_POLICY_ASSIGNED);
            return (new(PolicyResolutionMode.NO_POLICY_ASSIGNED), null);
        }
        var assignment = Unique(best, AMBIGUOUS_POLICY_ASSIGNMENT)!;
        Require(assignment.Id != Guid.Empty && assignment.Priority >= 0);
        if (assignment.Mode == PricingAssignmentMode.NO_POLICY && assignment.PolicyId is null)
        {
            Note(events, PricingTraceCode.EXPLICIT_NO_POLICY, assignment.Id);
            return (new(PolicyResolutionMode.EXPLICIT_NO_POLICY, assignment.Id), null);
        }
        Require(assignment.Mode == PricingAssignmentMode.APPLY_POLICY && assignment.PolicyId is Guid id && id != Guid.Empty);
        var target = Unique(config.Policies.Where(p => p.Id == assignment.PolicyId && p.Scope == request.Scope));
        if (target is null || target.Direction != request.Direction || target.Status != PriceListStatus.ACTIVE)
            throw new Rejected(PRICING_POLICY_NOT_AVAILABLE);
        Require(!string.IsNullOrWhiteSpace(target.Code));
        Note(events, PricingTraceCode.POLICY_SELECTED, assignment.Id, target.Id);
        return (new(PolicyResolutionMode.POLICY_RESOLVED, assignment.Id, target.Id, target.Code), target);
    }

    private static ImmutableArray<ResolvedPricingCondition> ResolveConditions(DeterminationContext context, Guid listId,
        DeterminationPolicy policy, ImmutableArray<PricingTraceEvent>.Builder? events)
    {
        Require(!policy.Groups.IsDefault && policy.Groups.Select(g => g.Sequence).Distinct().Count() == policy.Groups.Length &&
            policy.Groups.Select(g => g.Id).Distinct().Count() == policy.Groups.Length);
        var result = ImmutableArray.CreateBuilder<ResolvedPricingCondition>();
        var conditionIds = new HashSet<Guid>();
        foreach (var group in policy.Groups.OrderBy(g => g.Sequence))
        {
            Require(group.Id != Guid.Empty && !string.IsNullOrWhiteSpace(group.Code) && !group.Conditions.IsDefault &&
                group.Strategy == ConditionSelectionStrategy.EXCLUSIVE && Enum.IsDefined(group.CalculationBase));
            var candidates = new List<(DeterminationCondition Condition, DeterminationConditionVersion Version,
                DeterminationCriterion Row, ConditionRank Rank)>();
            // L'ID ordina solo gli eventi diagnostici, non sceglie la condizione vincente.
            var ordered = events is null ? (IEnumerable<DeterminationCondition>)group.Conditions : group.Conditions.OrderBy(c => c.Id);
            foreach (var condition in ordered)
            {
                Require(condition.Id != Guid.Empty && conditionIds.Add(condition.Id) &&
                    !string.IsNullOrWhiteSpace(condition.Code) && !condition.Versions.IsDefault);
                var version = Unique(condition.Versions.Where(v => v.Status == PriceListItemVersionStatus.PUBLISHED &&
                    v.Period.Contains(context.Request.PricingDate)));
                if (version is null) continue;
                Require(version.Id != Guid.Empty && version.Priority >= 0 && Enum.IsDefined(version.Type) &&
                    version.CalculationType == ConditionCalculationType.PERCENTAGE && ValidDecimal(version.Value) &&
                    (version.Type != ConditionType.DISCOUNT || version.Value <= 100) && !version.Criteria.IsDefaultOrEmpty &&
                    version.Criteria.Select(r => r.Id).Distinct().Count() == version.Criteria.Length);
                var bestRow = BestCriterion(context, listId, version);
                if (bestRow is { } best) candidates.Add((condition, version, best.Row, best.Rank));
                else Note(events, PricingTraceCode.CONDITION_NOT_MATCHED, condition.Id, group.Id);
            }

            if (candidates.Count == 0) continue;
            var bestRank = candidates.Max(c => c.Rank);
            var winners = candidates.Where(c => c.Rank == bestRank).Take(2).ToArray();
            if (winners.Length != 1) throw new Rejected(AMBIGUOUS_PRICING_CONDITION);
            var winner = winners[0];
            if (events is not null)
                foreach (var candidate in candidates.Where(c => c.Condition.Id != winner.Condition.Id))
                    Note(events, PricingTraceCode.CONDITION_SUPERSEDED, candidate.Condition.Id, group.Id);
            Note(events, PricingTraceCode.CONDITION_SELECTED, winner.Condition.Id, winner.Row.Id);
            result.Add(new(winner.Condition.Id, winner.Version.Id, winner.Row.Id, group.Id, group.Code, group.Sequence,
                winner.Condition.Code, winner.Version.Type, winner.Version.CalculationType, group.CalculationBase, winner.Version.Value)
                { MatchedCriterion = winner.Row });
        }
        return result.ToImmutable();
    }

    private readonly record struct ConditionRank(int Priority, int Specificity, decimal? MinimumQuantity) : IComparable<ConditionRank>
    {
        public int CompareTo(ConditionRank other) => (Priority, Specificity, MinimumQuantity)
            .CompareTo((other.Priority, other.Specificity, other.MinimumQuantity));
    }

    private static (DeterminationCriterion Row, ConditionRank Rank)? BestCriterion(DeterminationContext context, Guid listId,
        DeterminationConditionVersion version)
    {
        var (request, item, _) = context;
        (DeterminationCriterion Row, ConditionRank Rank)? best = null;
        foreach (var row in version.Criteria)
        {
            Require(row.Id != Guid.Empty && row.MinimumQuantity.HasValue == row.QuantityUnitId.HasValue &&
                row.QuantityUnitId != Guid.Empty && (row.MinimumQuantity is not decimal q || ValidDecimal(q)) &&
                ((row.CommercialCategoryCode is null && row.CommercialFamilyCode is null) || row.BrandId.HasValue));
            if (!Matches(row.ListId, listId) || !Matches(row.BrandId, item.BrandId) || !Matches(row.CategoryId, item.CategoryId) ||
                !Matches(row.ItemId, item.ItemId) || !Matches(row.Nature, item.Nature) ||
                (row.CommercialCategoryCode is not null && row.CommercialCategoryCode != item.CommercialCategoryCode) ||
                (row.CommercialFamilyCode is not null && row.CommercialFamilyCode != item.CommercialFamilyCode) ||
                (row.MinimumQuantity is decimal minimum && (row.QuantityUnitId != request.UnitOfMeasureId || request.Quantity < minimum))) continue;

            var rank = new ConditionRank(version.Priority, Specificity(row.ListId.HasValue, row.BrandId.HasValue, row.CategoryId.HasValue,
                row.CommercialCategoryCode is not null, row.CommercialFamilyCode is not null, row.ItemId.HasValue, row.Nature.HasValue), row.MinimumQuantity);
            // Stabilizza solo la provenienza di righe equivalenti della stessa condizione.
            if (best is not { } previous || rank.CompareTo(previous.Rank) > 0 ||
                (rank == previous.Rank && row.Id.CompareTo(previous.Row.Id) < 0)) best = (row, rank);
        }
        return best;
    }

    private static bool Matches<T>(T? expected, T? actual) where T : struct =>
        !expected.HasValue || EqualityComparer<T?>.Default.Equals(expected, actual);

    private static int Specificity(params bool[] dimensions) => dimensions.Count(dimension => dimension);

    private static bool ValidDecimal(decimal value) => value >= 0 && value < PriceListItemTier.Limit && value.Scale <= 6;

    private static T? Unique<T>(IEnumerable<T> rows, DeterminationError error = INVALID_PRICING_CONFIGURATION) where T : class
    {
        using var enumerator = rows.GetEnumerator();
        if (!enumerator.MoveNext()) return null;
        var first = enumerator.Current;
        if (enumerator.MoveNext()) throw new Rejected(error);
        return first;
    }

    private static void Require(bool valid)
    {
        if (!valid) throw new Rejected(INVALID_PRICING_CONFIGURATION);
    }

    private static void Note(ImmutableArray<PricingTraceEvent>.Builder? events, PricingTraceCode code,
        Guid? reference = null, Guid? related = null) => events?.Add(new(code, reference, related));
}
