using System.Globalization;
using Enginia360.Modules.PricingManagement;
using Enginia360.Modules.PricingManagement.Calculation;
using Enginia360.Modules.PricingManagement.Determination;
using static Enginia360.Modules.PricingManagement.ConditionCalculationBase;
using static Enginia360.Modules.PricingManagement.ConditionType;

namespace Enginia360.Verification.PricingManagement;

internal static class PricingCalculationSelfTests
{
    public static void Run()
    {
        CommercialCases();
        ReconciledBreakdown();
        PrecisionAndBasis();
        InvalidInputs();
        DeterministicReconciliation();
        Console.WriteLine("Pricing Calculation: 5 test groups passed.");
    }

    private static Guid Id(int n) => new(n, 0, 0, new byte[8]);

    private static DeterminationResult Given(decimal price = 100m, decimal quantity = 1m, decimal priceQuantity = 1m,
        PriceBasis basis = PriceBasis.NET, params ResolvedPricingCondition[] conditions) =>
        new(new(new(Id(1), Id(2)), PriceListDirection.SALE, Id(3), Id(4), quantity, Id(5), "EUR", new(2026, 12, 1)), null,
            new(Id(6), Id(7), "LIST", Id(8), Id(9), Id(10), basis, price, priceQuantity, 0m),
            conditions.Length == 0 ? new(PolicyResolutionMode.NO_POLICY_ASSIGNED) : new(PolicyResolutionMode.POLICY_RESOLVED, Id(11), Id(12), "POLICY"),
            [.. conditions], null);

    private static ResolvedPricingCondition Condition(int sequence, decimal rate, ConditionType type = DISCOUNT,
        ConditionCalculationBase basis = BASE_PRICE) =>
        new(Id(100 + sequence), Id(200 + sequence), Id(300 + sequence), Id(400 + sequence), $"G{sequence}", sequence,
            $"C{sequence}", type, ConditionCalculationType.PERCENTAGE, basis, rate);

    private static CommercialPricingResult Calculate(DeterminationResult input, PricingRoundingPolicy? policy = null) =>
        PricingCalculationEngine.Calculate(input, policy ?? new(2));

    private static void Equal<T>(T expected, T actual, string label)
    {
        if (!EqualityComparer<T>.Default.Equals(expected, actual))
            throw new InvalidOperationException($"{label}: expected {expected}, got {actual}.");
    }

    private static void CommercialCases()
    {
        Equal("100.00", Calculate(Given()).CommercialAmount, "No conditions");
        Equal("87.00", Calculate(Given(conditions: [Condition(10, 13)])).CommercialAmount, "Discount");
        var surcharge = Calculate(Given(conditions: [Condition(10, 15, SURCHARGE)]));
        Equal("115.00", surcharge.CommercialAmount, "Surcharge");
        Equal("-15.000000", surcharge.EquivalentDiscountPercentage, "Surcharge equivalent discount");
        Equal("85.00", Calculate(Given(conditions: [Condition(10, 10), Condition(20, 5)])).CommercialAmount, "Base discounts");
        Equal("85.50", Calculate(Given(conditions: [Condition(20, 5, basis: RUNNING_PRICE), Condition(10, 10)])).CommercialAmount, "Ordered running discounts");
        Equal("99.00", Calculate(Given(conditions: [Condition(10, 10), Condition(20, 10, SURCHARGE, RUNNING_PRICE)])).CommercialAmount, "Mixed conditions");
        Equal("0.00", Calculate(Given(conditions: [Condition(10, 100)])).CommercialAmount, "100% discount");
        Equal(null, Calculate(Given(price: 0)).EquivalentDiscountPercentage, "Zero base equivalent discount");
        var purchase = Given(price: 72);
        Equal("72.00", Calculate(purchase with { Request = purchase.Request with { Direction = PriceListDirection.PURCHASE },
            Policy = new(PolicyResolutionMode.EXPLICIT_NO_POLICY, Id(11)) }).CommercialAmount, "Explicit NO_POLICY purchase");
    }

    private static void ReconciledBreakdown()
    {
        var second = Condition(20, 5, basis: RUNNING_PRICE);
        var x = Calculate(Given(95m, 10m, conditions: [second, Condition(10, 13)]));
        Equal("950.00", x.BaseLineAmount, "Base amount");
        Equal("785.18", x.CommercialAmount, "HALF_UP commercial amount");
        Equal(785.175m, Number(x.UnroundedCommercialAmount), "Unrounded amount");
        Equal("78.517500", x.EffectiveUnitPrice, "Effective unit price");
        Equal("164.82", x.TotalDiscountAmount, "Reconciled discount");
        Equal("17.350000", x.EquivalentDiscountPercentage, "Exact equivalent discount");
        var applied = x.AppliedConditions[1];
        Equal(second.ConditionId, applied.ConditionId, "Condition provenance");
        Equal(second.VersionId, applied.ConditionVersionId, "Version provenance");
        Equal(second.CriterionId, applied.MatchedCriteriaId, "Criterion provenance");
        Equal(second.GroupId, applied.GroupId, "Group provenance");
        Equal(826.5m, Number(applied.BaseAmount), "Running basis");
        Equal(-41.325m, Number(applied.UnroundedAdjustmentAmount), "Unrounded adjustment");
        Equal("-41.32", applied.AdjustmentAmount, "Reconciled adjustment");
    }

    private static void PrecisionAndBasis()
    {
        Equal("0.350000", Calculate(Given(35m, 100m, 100m)).BaseUnitPrice, "Price per 100 units");
        Equal("12.50", Calculate(Given(12.5m, 1000m, 1000m), new(2, 2)).CommercialAmount, "No early unit rounding");
        var repeating = Calculate(Given(1m, 3m, 3m), new(4, 0));
        Equal("0", repeating.BaseUnitPrice, "Unit display may round to zero");
        Equal("1.0000", repeating.CommercialAmount, "Recurring division cancels exactly");
        // The exact amount is just below 0.005, but the 18-place display rounds to 0.005.
        var belowTie = Calculate(Given(49999999999.999999m, 1m, 9999999999999.999999m));
        Equal("0.00", belowTie.CommercialAmount, "Money is rounded from the exact rational, not the trace value");
        var gross = Calculate(Given(122m, basis: PriceBasis.GROSS, conditions: [Condition(10, 10)]));
        Equal("GROSS", gross.PriceBasis, "GROSS is preserved");
        Equal("109.80", gross.CommercialAmount, "GROSS amount is not split by Pricing");
        Equal("NET", repeating.PriceBasis, "NET is preserved");
        Equal("2", Calculate(Given(1.5m), new(0)).CommercialAmount, "Zero-decimal currency tie");
        Equal("0.00", Calculate(Given(9000000000000m, 9000000000000m, 0.01m,
            conditions: [Condition(10, 100)])).CommercialAmount, "Intermediate numerator is not a monetary amount");
    }

    private static void InvalidInputs()
    {
        var valid = Given();
        var first = Condition(10, 70);
        void Reject(string expected, DeterminationResult input, PricingRoundingPolicy? rounding = null)
        {
            try { Calculate(input, rounding); }
            catch (PricingCalculationException e) { Equal(expected, e.Code, "Typed error"); return; }
            throw new InvalidOperationException($"Expected {expected} but calculation succeeded.");
        }

        Reject("INVALID_CALCULATION_INPUT", valid with { Error = DeterminationError.BASE_PRICE_NOT_FOUND });
        Reject("INVALID_CALCULATION_INPUT", valid with { Request = valid.Request with { Quantity = -1 } });
        Reject("INVALID_PRICE_QUANTITY", Given(priceQuantity: 0));
        Reject("INVALID_ROUNDING_POLICY", valid, new(-1));
        Reject("INVALID_ROUNDING_POLICY", valid, new(2, 19));
        Reject("INVALID_ROUNDING_POLICY", valid, new(2, 6, "HALF_EVEN"));
        Reject("INVALID_CONDITION_VALUE", Given(conditions: [Condition(10, 100.000001m)]));
        Reject("UNSUPPORTED_CALCULATION_TYPE", Given(conditions: [first with { CalculationType = (ConditionCalculationType)1 }]));
        Reject("INVALID_CONDITION_SEQUENCE", Given(conditions: [first, Condition(20, 10) with { Sequence = 10 }]));
        Reject("INVALID_CONDITION_SEQUENCE", Given(conditions: [first, Condition(20, 10) with { ConditionId = first.ConditionId }]));
        Reject("NEGATIVE_EFFECTIVE_PRICE", Given(conditions: [first, Condition(20, 40), Condition(30, 50, SURCHARGE)]));
        Reject("DECIMAL_OVERFLOW", Given(9999999999999m, 9999999999999m, 0.000001m));
        Reject("DECIMAL_OVERFLOW", Given(conditions: Enumerable.Range(1, 200)
            .Select(sequence => Condition(sequence, 0.000001m, basis: RUNNING_PRICE)).ToArray()));
    }

    private static decimal Number(string value) => decimal.Parse(value, CultureInfo.InvariantCulture);

    private static void DeterministicReconciliation()
    {
        var rng = new Random(600);
        for (var i = 0; i < 250; i++)
        {
            var conditions = Enumerable.Range(1, 8).Select(n => Condition(n, rng.Next(0, 1000001) / 10000m,
                n % 2 == 0 ? SURCHARGE : DISCOUNT, RUNNING_PRICE)).ToArray();
            var input = Given(rng.Next(0, 100000) / 100m, rng.Next(1, 10000) / 100m, rng.Next(1, 17), conditions: conditions);
            var policy = new PricingRoundingPolicy(i % 5, i % 7);
            var result = Calculate(input, policy);
            var reversed = Calculate(input with { Conditions = [..conditions.Reverse()] }, policy);
            var final = Number(result.CommercialAmount);
            Equal(true, final >= 0, "Non-negative running conditions");
            Equal(result.CommercialAmount, reversed.CommercialAmount, "Deterministic total under permutation");
            Equal(true, result.AppliedConditions.SequenceEqual(reversed.AppliedConditions), "Deterministic ordered trace");
            Equal(final, Number(result.BaseLineAmount) + result.AppliedConditions.Sum(x => Number(x.AdjustmentAmount)), "Trace reconciliation");
            Equal(final, Number(result.BaseLineAmount) - Number(result.TotalDiscountAmount) + Number(result.TotalSurchargeAmount), "Totals reconciliation");
        }
    }
}
