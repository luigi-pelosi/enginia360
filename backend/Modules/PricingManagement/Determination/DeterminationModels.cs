using System.Collections.Immutable;

namespace Enginia360.Modules.PricingManagement.Determination;

internal readonly record struct PricingScope(Guid TenantId, Guid CompanyId);

internal sealed record PricingRequest(PricingScope Scope, PriceListDirection Direction, Guid BusinessPartnerId,
    Guid ItemId, decimal Quantity, Guid UnitOfMeasureId, string CurrencyCode, DateOnly PricingDate);

internal sealed record DeterminationContext(PricingRequest Request, ItemPricingContext Item, PartnerPricingContext Partner);

internal sealed record ItemPricingContext(PricingScope Scope, Guid ItemId, Guid? BrandId, Guid? CategoryId,
    string? CommercialCategoryCode, string? CommercialFamilyCode, PricingAssignmentNature Nature,
    bool SaleEnabled, bool PurchaseEnabled, ImmutableArray<Guid> AllowedUnitIds);

internal sealed record PartnerPricingContext(PricingScope Scope, Guid BusinessPartnerId, bool SaleEnabled, bool PurchaseEnabled);

internal sealed record DeterminationConfiguration(PricingScope Scope,
    ImmutableArray<DeterminationPriceListAssignment> ListAssignments, Guid? DefaultListId,
    ImmutableArray<DeterminationPriceList> Lists, ImmutableArray<DeterminationPolicyAssignment> PolicyAssignments,
    ImmutableArray<DeterminationPolicy> Policies);

internal sealed record DeterminationPriceListAssignment(Guid Id, PricingScope Scope, Guid ListId,
    PriceListDirection Direction, string CurrencyCode, PricingAssignmentStatus Status, ValidityPeriod Period,
    int Priority, bool FallbackAllowed, Guid? BusinessPartnerId = null, Guid? BrandId = null,
    Guid? CategoryId = null, Guid? ItemId = null, PricingAssignmentNature? Nature = null);

internal sealed record DeterminationPriceList(Guid Id, PricingScope Scope, string Code, PriceListDirection Direction,
    string CurrencyCode, PriceBasis Basis, PriceListStatus Status, ImmutableArray<DeterminationPriceItem> Items);

internal sealed record DeterminationPriceItem(Guid Id, Guid ItemId, Guid UnitOfMeasureId,
    ImmutableArray<DeterminationPriceVersion> Versions);

internal sealed record DeterminationPriceVersion(Guid Id, PriceListItemVersionStatus Status, ValidityPeriod Period,
    ImmutableArray<DeterminationPriceTier> Tiers);

internal sealed record DeterminationPriceTier(Guid Id, decimal MinimumQuantity, decimal Price, decimal PriceQuantity);

internal sealed record DeterminationPolicyAssignment(Guid Id, PricingScope Scope, PriceListDirection Direction,
    PricingAssignmentStatus Status, ValidityPeriod Period, int Priority, Guid? BusinessPartnerId,
    PricingAssignmentMode Mode, Guid? PolicyId);

internal sealed record DeterminationPolicy(Guid Id, PricingScope Scope, string Code, PriceListDirection Direction,
    PriceListStatus Status, ImmutableArray<DeterminationConditionGroup> Groups);

internal sealed record DeterminationConditionGroup(Guid Id, string Code, int Sequence, ConditionSelectionStrategy Strategy,
    ConditionCalculationBase CalculationBase, ImmutableArray<DeterminationCondition> Conditions);

internal sealed record DeterminationCondition(Guid Id, string Code, ImmutableArray<DeterminationConditionVersion> Versions);

internal sealed record DeterminationConditionVersion(Guid Id, PriceListItemVersionStatus Status, ValidityPeriod Period,
    int Priority, ConditionType Type, ConditionCalculationType CalculationType, decimal Value,
    ImmutableArray<DeterminationCriterion> Criteria);

internal sealed record DeterminationCriterion(Guid Id, Guid? ListId = null, Guid? BrandId = null, Guid? CategoryId = null,
    string? CommercialCategoryCode = null, string? CommercialFamilyCode = null, Guid? ItemId = null,
    PricingAssignmentNature? Nature = null, decimal? MinimumQuantity = null, Guid? QuantityUnitId = null);

internal enum DeterminationError
{
    INVALID_PRICING_CONTEXT, INVALID_ITEM_UOM, BUSINESS_PARTNER_NOT_ELIGIBLE,
    PRICE_LIST_NOT_RESOLVED, AMBIGUOUS_PRICE_LIST_ASSIGNMENT, BASE_PRICE_NOT_FOUND,
    AMBIGUOUS_PRICE_VERSION, PRICE_LIST_NOT_AVAILABLE, AMBIGUOUS_POLICY_ASSIGNMENT,
    PRICING_POLICY_NOT_AVAILABLE, AMBIGUOUS_PRICING_CONDITION, INVALID_PRICING_CONFIGURATION
}

internal enum PolicyResolutionMode { POLICY_RESOLVED, EXPLICIT_NO_POLICY, NO_POLICY_ASSIGNED }

internal sealed record ResolvedBasePrice(Guid? AssignmentId, Guid ListId, string ListCode, Guid PriceItemId,
    Guid VersionId, Guid TierId, PriceBasis Basis, decimal Price, decimal PriceQuantity, decimal MinimumQuantity);

internal sealed record ResolvedPricingPolicy(PolicyResolutionMode Mode, Guid? AssignmentId = null,
    Guid? PolicyId = null, string? PolicyCode = null);

internal sealed record ResolvedPricingCondition(Guid ConditionId, Guid VersionId, Guid CriterionId, Guid GroupId,
    string GroupCode, int Sequence, string ConditionCode, ConditionType Type, ConditionCalculationType CalculationType,
    ConditionCalculationBase CalculationBase, decimal Value)
{
    public DeterminationCriterion? MatchedCriterion { get; init; }
}

internal enum PricingTraceCode
{
    CONTEXT_ACCEPTED, LIST_ASSIGNMENT_CONSIDERED, DEFAULT_LIST_CONSIDERED, BASE_PRICE_MISSING,
    FALLBACK_ALLOWED, BASE_PRICE_SELECTED, POLICY_SELECTED, EXPLICIT_NO_POLICY, NO_POLICY_ASSIGNED,
    CONDITION_NOT_MATCHED, CONDITION_SUPERSEDED, CONDITION_SELECTED
}

internal sealed record PricingTraceEvent(PricingTraceCode Code, Guid? ReferenceId = null, Guid? RelatedId = null);

internal sealed record DeterminationResult(PricingRequest Request, DeterminationError? Error, ResolvedBasePrice? BasePrice,
    ResolvedPricingPolicy? Policy, ImmutableArray<ResolvedPricingCondition> Conditions,
    ImmutableArray<PricingTraceEvent>? Trace)
{
    public bool IsResolved => Error is null;
    public ItemPricingContext? ItemContext { get; init; }
}
