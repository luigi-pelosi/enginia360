using System.Collections.Immutable;
using Enginia360.Modules.PricingManagement;
using Enginia360.Modules.PricingManagement.Determination;
using static Enginia360.Modules.PricingManagement.Determination.DeterminationError;

namespace Enginia360.Verification.PricingManagement;

internal static class PricingDeterminationSelfTests
{
    private static Guid Id(int n) => new(n, 0, 0, new byte[8]);
    private static readonly PricingScope Scope = new(Id(1), Id(2));
    private static readonly PricingScope Foreign = new(Id(100), Id(2));
    private static readonly DateOnly Date = new(2026, 12, 1);
    private static readonly ValidityPeriod Current = new(Date, null);
    private static readonly DeterminationContext Context = new(
        new(Scope, PriceListDirection.SALE, Id(3), Id(4), 10m, Id(5), "EUR", Date),
        new(Scope, Id(4), Id(6), Id(7), "056", "F01", PricingAssignmentNature.GOOD, true, true, [Id(5), Id(8)]),
        new(Scope, Id(3), true, true));

    private static DeterminationPriceItem Item() => new(Id(20), Id(4), Id(5),
        [new(Id(21), PriceListItemVersionStatus.PUBLISHED, Current, [new(Id(22), 0m, 100m, 1m), new(Id(23), 10m, 95.123456m, 2m)])]);

    private static DeterminationPriceList List(int id, params DeterminationPriceItem[] items) =>
        new(Id(id), Scope, $"LIST-{id}", PriceListDirection.SALE, "EUR", PriceBasis.NET, PriceListStatus.ACTIVE, [..items]);

    private static DeterminationPriceListAssignment Assignment(int id, int list, bool specific = false) =>
        new(Id(id), Scope, Id(list), PriceListDirection.SALE, "EUR", PricingAssignmentStatus.PUBLISHED, Current,
            specific ? 1 : 100, false, specific ? Id(3) : null);

    private static DeterminationConfiguration Config(ImmutableArray<DeterminationPriceListAssignment> assignments,
        params DeterminationPriceList[] lists) => new(Scope, assignments, null, [..lists], [], []);

    private static DeterminationResult Evaluate(DeterminationConfiguration config, DeterminationContext? context = null, bool trace = false) =>
        PricingDeterminationEngine.Determine(context ?? Context, config, trace);

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    private static void Error(DeterminationError expected, DeterminationResult result) =>
        Assert(result.Error == expected && !result.IsResolved && result.BasePrice is null && result.Policy is null && result.Conditions.IsEmpty,
            $"Atteso {expected}, ricevuto {result.Error}; nessun risultato parziale ammesso.");

    public static void Run()
    {
        ListPrecedenceAndTier();
        FallbackAndAvailability();
        TemporalSelection();
        ScopeAndContext();
        PolicyResolution();
        ConditionMatchingAndOrder();
        ConditionAmbiguityAndInvalidSnapshots();
        Console.WriteLine("Pricing Determination: 7 gruppi di test superati.");
    }

    private static void ListPrecedenceAndTier()
    {
        var result = Evaluate(Config([Assignment(30, 10), Assignment(31, 11, true)], List(10, Item()), List(11, Item())));
        Assert(result is { IsResolved: true, BasePrice: { Price: 95.123456m, PriceQuantity: 2m, MinimumQuantity: 10m, Basis: PriceBasis.NET } price }
            && price.AssignmentId == Id(31) && price.ListId == Id(11) && price.PriceItemId == Id(20) &&
            price.VersionId == Id(21) && price.TierId == Id(23) && result.Trace is null,
            "La controparte specifica precede la priorità aziendale; la soglia esatta conserva importi e riferimenti originali.");
    }

    private static void FallbackAndAvailability()
    {
        var lead = Assignment(30, 10, true) with { FallbackAllowed = true };
        var next = Assignment(31, 11);
        var config = Config([lead, next], List(10), List(11, Item()));
        var result = Evaluate(config, trace: true);
        Assert(result.BasePrice?.AssignmentId == next.Id && result.Trace is { } trace &&
            trace.Contains(new(PricingTraceCode.FALLBACK_ALLOWED, lead.Id, lead.ListId)), "Il fallback autorizzato passa alla prossima assegnazione.");
        Error(BASE_PRICE_NOT_FOUND, Evaluate(config with { ListAssignments = [lead with { FallbackAllowed = false }, next] }));
        Error(PRICE_LIST_NOT_AVAILABLE, Evaluate(config with { Lists = [List(10) with { Status = PriceListStatus.INACTIVE }, config.Lists[1]] }));
        Error(INVALID_PRICING_CONFIGURATION, Evaluate(config with { Lists = [config.Lists[1]] }));
        Error(AMBIGUOUS_PRICE_LIST_ASSIGNMENT, Evaluate(config with
        {
            ListAssignments = [lead, next, lead with { Id = Id(32), ListId = Id(11) }]
        }));
        var better = next with { BrandId = Id(6), CategoryId = Id(7) };
        Assert(Evaluate(config with { ListAssignments = [next, better with { Id = Id(32) }] }).BasePrice?.AssignmentId == Id(32),
            "La specificità decide a parità di precedenza e priorità.");
        Assert(Evaluate(config with { ListAssignments = [next with { Status = PricingAssignmentStatus.DRAFT }, lead], DefaultListId = Id(11) })
            .BasePrice is { AssignmentId: null } price && price.ListId == Id(11), "Il predefinito è l'ultimo candidato.");

        var item = Item();
        var zero = item with { Versions = [item.Versions[0] with { Tiers = [new(Id(22), 0m, 0m, 1m)] }] };
        Assert(Evaluate(config with { Lists = [List(10, zero), config.Lists[1]] }).BasePrice is { Price: 0m, AssignmentId: not null } selected &&
            selected.AssignmentId == lead.Id, "Zero non autorizza il fallback.");
    }

    private static void TemporalSelection()
    {
        var item = Item();
        var version = item.Versions[0];
        var expired = version with { Id = Id(24), Period = new(Date.AddDays(-1), Date) };
        var future = version with { Id = Id(25), Period = new(Date.AddDays(1), null) };
        var cancelled = version with { Id = Id(26), Status = PriceListItemVersionStatus.CANCELLED };
        var assignment = Assignment(30, 10) with { FallbackAllowed = true };
        var config = Config([assignment], List(10, item with { Versions = [expired, future, cancelled, version] }));
        Assert(Evaluate(config).BasePrice?.VersionId == version.Id, "Intervallo semiaperto e solo pubblicate.");
        Assert(Evaluate(config, Context with { Request = Context.Request with { Quantity = 9.999999m } }).BasePrice?.TierId == Id(22),
            "Una quantità inferiore non raggiunge la soglia successiva.");
        Error(BASE_PRICE_NOT_FOUND, Evaluate(config with { Lists = [List(10, item with { Versions = [expired, future, cancelled] })] }));
        Error(AMBIGUOUS_PRICE_VERSION, Evaluate(config with
        {
            DefaultListId = Id(11), Lists = [List(10, item with { Versions = [version, version with { Id = Id(25) }] }), List(11, Item())]
        }));
        Error(INVALID_PRICING_CONFIGURATION, Evaluate(config with { Lists = [List(10, item with { Versions = [version with { Tiers = [] }] })] }));
    }

    private static void ScopeAndContext()
    {
        var assignment = Assignment(30, 10);
        var config = Config([assignment], List(10, Item()));
        Error(INVALID_PRICING_CONTEXT, Evaluate(config, Context with { Request = Context.Request with { PricingDate = default } }));
        Error(INVALID_PRICING_CONTEXT, Evaluate(config, Context with { Request = Context.Request with { Quantity = 0 } }));
        Error(INVALID_PRICING_CONTEXT, Evaluate(config, Context with { Item = Context.Item with { Scope = Foreign } }));
        Error(BUSINESS_PARTNER_NOT_ELIGIBLE, Evaluate(config, Context with { Partner = Context.Partner with { SaleEnabled = false } }));
        Error(INVALID_ITEM_UOM, Evaluate(config, Context with { Request = Context.Request with { UnitOfMeasureId = Id(9) } }));
        Error(BASE_PRICE_NOT_FOUND, Evaluate(config, Context with { Request = Context.Request with { UnitOfMeasureId = Id(8) } }));
        Error(PRICE_LIST_NOT_RESOLVED, Evaluate(config with { DefaultListId = Id(10) },
            Context with { Request = Context.Request with { CurrencyCode = "USD" } }));
        Error(INVALID_PRICING_CONFIGURATION, Evaluate(config with { Scope = Foreign }));
        Error(PRICE_LIST_NOT_RESOLVED, Evaluate(config with
        {
            ListAssignments = [assignment with { Scope = Foreign }, assignment with { Scope = Scope with { CompanyId = Id(9) } }]
        }));
        var crossScope = Evaluate(config with { Lists = [List(10, Item()) with { Scope = Foreign }] }, trace: true);
        Error(INVALID_PRICING_CONFIGURATION, crossScope);
        Assert(crossScope.Trace is { } trace && trace.All(e => e.ReferenceId != Id(10)), "Il trace non espone riferimenti fuori perimetro.");
    }

    private static DeterminationPolicyAssignment Apply() => new(Id(40), Scope, PriceListDirection.SALE, PricingAssignmentStatus.PUBLISHED,
        Current, 100, null, PricingAssignmentMode.APPLY_POLICY, Id(41));

    private static DeterminationPolicy Policy(params DeterminationConditionGroup[] groups) =>
        new(Id(41), Scope, "POLICY", PriceListDirection.SALE, PriceListStatus.ACTIVE, [..groups]);

    private static void PolicyResolution()
    {
        var config = Config([Assignment(30, 10)], List(10, Item()));
        Assert(Evaluate(config).Policy is { Mode: PolicyResolutionMode.NO_POLICY_ASSIGNED }, "L'assenza di assegnazione è un esito valido.");
        var purchase = Context with { Request = Context.Request with { Direction = PriceListDirection.PURCHASE } };
        var official = config.Lists[0] with { Direction = PriceListDirection.PURCHASE };
        var net = List(11, Item()) with { Direction = PriceListDirection.PURCHASE };
        var company = Apply() with { Direction = PriceListDirection.PURCHASE };
        var exemption = company with { Id = Id(42), BusinessPartnerId = Id(3), Priority = 1, Mode = PricingAssignmentMode.NO_POLICY, PolicyId = null };
        var purchaseConfig = config with
        {
            Lists = [official, net], DefaultListId = official.Id,
            ListAssignments = [Assignment(32, 11, true) with { Direction = PriceListDirection.PURCHASE }],
            PolicyAssignments = [company, exemption]
        };
        var result = Evaluate(purchaseConfig, purchase);
        Assert(result.BasePrice?.ListId == net.Id && result.Policy is { Mode: PolicyResolutionMode.EXPLICIT_NO_POLICY } p &&
            p.AssignmentId == exemption.Id && result.Conditions.IsEmpty, "NO_POLICY specifico interrompe la ricerca, senza alterare la fonte del prezzo d'acquisto.");
        Error(BASE_PRICE_NOT_FOUND, Evaluate(purchaseConfig with { Lists = [official, net with { Items = [] }] }, purchase));
        Error(AMBIGUOUS_POLICY_ASSIGNMENT, Evaluate(config with { PolicyAssignments = [Apply(), Apply() with { Id = Id(43) }] }));
        Error(PRICING_POLICY_NOT_AVAILABLE, Evaluate(config with { PolicyAssignments = [Apply()], Policies = [Policy() with { Status = PriceListStatus.ARCHIVED }] }));
    }

    private static DeterminationCondition Condition(int id, int priority, params DeterminationCriterion[] criteria) => new(Id(id), $"COND-{id}",
        [new(Id(id + 100), PriceListItemVersionStatus.PUBLISHED, Current, priority, ConditionType.DISCOUNT,
            ConditionCalculationType.PERCENTAGE, 13.123456m, [..criteria])]);

    private static DeterminationConditionGroup Group(int sequence, ConditionCalculationBase basis, params DeterminationCondition[] conditions) =>
        new(Id(sequence + 200), $"GROUP-{sequence}", sequence, ConditionSelectionStrategy.EXCLUSIVE, basis, [..conditions]);

    private static DeterminationConfiguration WithPolicy(params DeterminationConditionGroup[] groups) =>
        Config([Assignment(30, 10, true) with { FallbackAllowed = true }, Assignment(31, 11)], List(10), List(11, Item())) with
        { PolicyAssignments = [Apply()], Policies = [Policy(groups)] };

    private static void ConditionMatchingAndOrder()
    {
        var generic = Condition(50, 1, new DeterminationCriterion(Id(60)));
        var exact = new DeterminationCriterion(Id(61), ListId: Id(11), BrandId: Id(6), CommercialCategoryCode: "056");
        var specific = Condition(51, 1, exact, exact with { Id = Id(62), MinimumQuantity = 10, QuantityUnitId = Id(5) });
        var wrongCode = Condition(52, 50, exact with { Id = Id(63), CommercialCategoryCode = "56" });
        var wrongList = Condition(53, 50, exact with { Id = Id(64), ListId = Id(10) });
        var wrongUom = Condition(54, 50, exact with { Id = Id(65), MinimumQuantity = 1, QuantityUnitId = Id(8) });
        var lesserThreshold = Condition(55, 1, exact with { Id = Id(66), MinimumQuantity = 5, QuantityUnitId = Id(5) });
        var trade = Group(10, ConditionCalculationBase.BASE_PRICE, specific, generic, wrongCode, wrongList, wrongUom, lesserThreshold);
        var promo = Group(20, ConditionCalculationBase.RUNNING_PRICE, Condition(56, 1, new DeterminationCriterion(Id(67))));
        var skipped = Group(30, ConditionCalculationBase.BASE_PRICE, Condition(57, 1, exact with { Id = Id(68), CommercialFamilyCode = "f01" }));
        var result = Evaluate(WithPolicy(promo, skipped, trade), trace: true);
        Assert(result.Policy is { Mode: PolicyResolutionMode.POLICY_RESOLVED, PolicyCode: "POLICY" } &&
            result.Conditions is [{ Sequence: 10, Value: 13.123456m } first, { Sequence: 20, CalculationBase: ConditionCalculationBase.RUNNING_PRICE }] &&
            first.ConditionId == specific.Id && first.CriterionId == Id(62) && first.VersionId == specific.Versions[0].Id,
            "AND/OR, codici opachi, listino effettivo, soglia e UoM selezionano una sola condizione per gruppo, in sequenza.");

        var reversed = Evaluate(WithPolicy(trade with { Conditions = [..trade.Conditions.Reverse().Select(c => c with
        {
            Versions = [c.Versions[0] with { Criteria = [..c.Versions[0].Criteria.Reverse()] }]
        })] }, skipped, promo), trace: true);
        Assert(result.Conditions.SequenceEqual(reversed.Conditions) && result.Trace!.Value.SequenceEqual(reversed.Trace!.Value),
            "La permutazione delle configurazioni non cambia il risultato o il trace.");
        var higherPriority = generic with { Versions = [generic.Versions[0] with { Priority = 2 }] };
        Assert(Evaluate(WithPolicy(Group(10, ConditionCalculationBase.BASE_PRICE, specific, higherPriority))).Conditions.Single().ConditionId == generic.Id,
            "La priorità precede la specificità.");
    }

    private static void ConditionAmbiguityAndInvalidSnapshots()
    {
        var row = new DeterminationCriterion(Id(61), BrandId: Id(6));
        var a = Condition(50, 1, row, row with { Id = Id(62), BrandId = null, CategoryId = Id(7) });
        var b = Condition(51, 1, row with { Id = Id(63) });
        var group = Group(10, ConditionCalculationBase.BASE_PRICE, a, b);
        Error(AMBIGUOUS_PRICING_CONDITION, Evaluate(WithPolicy(group)));
        Error(AMBIGUOUS_PRICING_CONDITION, Evaluate(WithPolicy(group with { Conditions = [b, a] })));
        var ended = b with { Versions = [b.Versions[0] with { Period = new(Date.AddDays(-1), Date) }] };
        Assert(Evaluate(WithPolicy(group with { Conditions = [ended, a] })).Conditions.Single().CriterionId == row.Id,
            "La riga canonica stabilizza la provenienza della stessa condizione; la versione chiusa non compete.");
        Error(INVALID_PRICING_CONFIGURATION, Evaluate(WithPolicy(group with { Conditions = [a with
        {
            Versions = [a.Versions[0], a.Versions[0] with { Id = Id(159) }]
        }] })));
        Error(INVALID_PRICING_CONFIGURATION, Evaluate(WithPolicy(group, group with { Id = Id(211) })));
    }
}
