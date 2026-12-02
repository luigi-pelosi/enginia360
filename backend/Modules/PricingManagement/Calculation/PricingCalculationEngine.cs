using System.Collections.Immutable;
using System.Globalization;
using System.Numerics;
using Enginia360.Modules.PricingManagement.Determination;

namespace Enginia360.Modules.PricingManagement.Calculation;

internal sealed record PricingRoundingPolicy(int CurrencyScale, int UnitPriceScale = 6, string AmountRoundingMode = "HALF_UP")
{
    public int CalculationScale => 18;
    public string RoundingLevel => "LINE";
}

// The unrounded fields are display projections at CalculationScale. Monetary adjustments are
// differences between rounded running balances, not individually rounded raw adjustments.
internal sealed record AppliedPricingCondition(Guid ConditionId, Guid ConditionVersionId, Guid MatchedCriteriaId,
    Guid GroupId, string GroupCode, int Sequence, string ConditionCode, ConditionType ConditionType,
    ConditionCalculationType CalculationType, ConditionCalculationBase CalculationBase, string Rate,
    string BaseAmount, string PreviousAmount, string UnroundedAdjustmentAmount, string ResultingAmount, string AdjustmentAmount);

internal sealed record CommercialPricingResult(string CurrencyCode, string PriceBasis, string Quantity, string PriceQuantity,
    string BaseUnitPrice, string EffectiveUnitPrice, string BaseLineAmount, string TotalDiscountAmount, string TotalSurchargeAmount,
    string UnroundedCommercialAmount, string CommercialAmount, string? EquivalentDiscountPercentage,
    ImmutableArray<AppliedPricingCondition> AppliedConditions);

internal sealed class PricingCalculationException(string code) : Exception(code)
{
    public string Code { get; } = code;
}

internal static class PricingCalculationEngine
{
    private const int SourceScale = 6;
    private const int MaxCurrencyScale = 28;
    private const int MaxUnitPriceScale = 18;
    private const int MaxRationalBits = 4096;
    private static readonly BigInteger AmountLimit = BigInteger.Pow(10, 28);
    private static readonly Exact Hundred = Exact.From(100);

    public static CommercialPricingResult Calculate(DeterminationResult determination, PricingRoundingPolicy policy)
    {
        Require(policy is { CurrencyScale: >= 0 and <= MaxCurrencyScale, UnitPriceScale: >= 0 and <= MaxUnitPriceScale,
            AmountRoundingMode: "HALF_UP" }, "INVALID_ROUNDING_POLICY");
        if (determination is not { IsResolved: true, BasePrice: { } price, Policy: { } resolvedPolicy, Request: { } request } ||
            !ValidSource(request.Quantity) || request.Quantity <= 0 || !ValidSource(price.Price) || !Enum.IsDefined(price.Basis) ||
            request.CurrencyCode is not { Length: 3 } || request.CurrencyCode.Any(c => c is < 'A' or > 'Z') ||
            determination.Conditions.IsDefault || !Enum.IsDefined(resolvedPolicy.Mode) ||
            (resolvedPolicy.Mode != PolicyResolutionMode.POLICY_RESOLVED && !determination.Conditions.IsEmpty))
            throw new PricingCalculationException("INVALID_CALCULATION_INPUT");

        Require(ValidSource(price.PriceQuantity) && price.PriceQuantity > 0, "INVALID_PRICE_QUANTITY");
        ValidateConditions(determination.Conditions);

        var quantity = Exact.From(request.Quantity);
        var baseUnit = Exact.From(price.Price) / Exact.From(price.PriceQuantity);
        var baseLine = baseUnit * quantity;
        var moneyFactor = BigInteger.Pow(10, policy.CurrencyScale);
        var traceFactor = BigInteger.Pow(10, policy.CalculationScale);
        var unitFactor = BigInteger.Pow(10, policy.UnitPriceScale);
        var sourceFactor = BigInteger.Pow(10, SourceScale);
        var roundedBase = baseLine.Round(moneyFactor);
        var baseLineAmount = Money(roundedBase);
        var running = baseLine;
        var roundedRunning = roundedBase;
        var discount = BigInteger.Zero;
        var surcharge = BigInteger.Zero;
        var applied = ImmutableArray.CreateBuilder<AppliedPricingCondition>(determination.Conditions.Length);
        foreach (var condition in determination.Conditions.OrderBy(c => c.Sequence))
        {
            var calculationBase = condition.CalculationBase == ConditionCalculationBase.BASE_PRICE ? baseLine : running;
            var rate = Exact.From(condition.Value);
            var adjustment = calculationBase * rate / Hundred;
            var isDiscount = condition.Type == ConditionType.DISCOUNT;
            if (isDiscount) adjustment = -adjustment;
            var resulting = running + adjustment;
            Require(resulting.Numerator.Sign >= 0, "NEGATIVE_EFFECTIVE_PRICE");
            var roundedResult = resulting.Round(moneyFactor);
            var roundedAdjustment = roundedResult - roundedRunning;
            if (isDiscount) discount -= roundedAdjustment;
            else surcharge += roundedAdjustment;

            applied.Add(new(condition.ConditionId, condition.VersionId, condition.CriterionId, condition.GroupId,
                condition.GroupCode, condition.Sequence, condition.ConditionCode, condition.Type, condition.CalculationType,
                condition.CalculationBase, Format(rate.Round(sourceFactor), sourceFactor, SourceScale),
                Trace(calculationBase), Trace(running), Trace(adjustment), Trace(resulting), Money(roundedAdjustment)));
            roundedRunning = roundedResult;
            running = resulting;
        }

        var equivalent = baseLine.Numerator.IsZero ? null
            : Format(((baseLine - running) / baseLine * Hundred).Round(sourceFactor), sourceFactor, SourceScale);
        return new(request.CurrencyCode, price.Basis.ToString(), Format(quantity.Round(sourceFactor), sourceFactor, SourceScale),
            Format(Exact.From(price.PriceQuantity).Round(sourceFactor), sourceFactor, SourceScale),
            Format(baseUnit.Round(unitFactor), unitFactor, policy.UnitPriceScale),
            Format((running / quantity).Round(unitFactor), unitFactor, policy.UnitPriceScale),
            baseLineAmount, Money(discount), Money(surcharge), Trace(running), Money(roundedRunning), equivalent, applied.MoveToImmutable());

        string Trace(Exact amount) => Format(amount.Round(traceFactor), traceFactor, policy.CalculationScale);
        string Money(BigInteger scaled) => Format(scaled, moneyFactor, policy.CurrencyScale);
    }

    private static void ValidateConditions(ImmutableArray<ResolvedPricingCondition> conditions)
    {
        var sequences = new HashSet<int>();
        var conditionIds = new HashSet<Guid>();
        var groups = new HashSet<Guid>();
        foreach (var condition in conditions)
        {
            Require(condition is not null && condition.ConditionId != Guid.Empty && condition.VersionId != Guid.Empty &&
                condition.CriterionId != Guid.Empty && condition.GroupId != Guid.Empty &&
                !string.IsNullOrWhiteSpace(condition.ConditionCode) && !string.IsNullOrWhiteSpace(condition.GroupCode),
                "INVALID_CALCULATION_INPUT");
            Require(sequences.Add(condition.Sequence) && conditionIds.Add(condition.ConditionId) && groups.Add(condition.GroupId),
                "INVALID_CONDITION_SEQUENCE");
            Require(condition.CalculationType == ConditionCalculationType.PERCENTAGE, "UNSUPPORTED_CALCULATION_TYPE");
            Require(Enum.IsDefined(condition.Type) && Enum.IsDefined(condition.CalculationBase) && ValidSource(condition.Value) &&
                (condition.Type != ConditionType.DISCOUNT || condition.Value <= 100), "INVALID_CONDITION_VALUE");
        }
    }

    private static bool ValidSource(decimal value) => value >= 0 && value < PriceListItemTier.Limit && value.Scale <= SourceScale;

    private static void Require([System.Diagnostics.CodeAnalysis.DoesNotReturnIf(false)] bool valid, string code)
    {
        if (!valid) throw new PricingCalculationException(code);
    }

    private static string Format(BigInteger scaled, BigInteger factor, int scale)
    {
        var whole = BigInteger.DivRem(BigInteger.Abs(scaled), factor, out var fraction);
        Require(whole < AmountLimit, "DECIMAL_OVERFLOW");
        var integer = (scaled.Sign < 0 ? "-" : "") + whole.ToString(CultureInfo.InvariantCulture);
        return scale == 0 ? integer : integer + "." + fraction.ToString(CultureInfo.InvariantCulture).PadLeft(scale, '0');
    }

    // Reduced rational arithmetic retains repeating divisions until projection. Bound the exact
    // state and the exposed magnitudes; never switch to approximate arithmetic on exhaustion.
    private readonly struct Exact
    {
        public BigInteger Numerator { get; }
        private BigInteger Denominator { get; }

        private Exact(BigInteger numerator, BigInteger denominator)
        {
            if (denominator.Sign < 0) { numerator = -numerator; denominator = -denominator; }
            var gcd = BigInteger.GreatestCommonDivisor(numerator, denominator);
            Numerator = numerator / gcd;
            Denominator = denominator / gcd;
            Require(BigInteger.Abs(Numerator).GetBitLength() <= MaxRationalBits && Denominator.GetBitLength() <= MaxRationalBits,
                "DECIMAL_OVERFLOW");
        }

        public static Exact From(decimal value)
        {
            Span<int> bits = stackalloc int[4];
            decimal.GetBits(value, bits);
            var coefficient = (BigInteger)(uint)bits[0] | ((BigInteger)(uint)bits[1] << 32) | ((BigInteger)(uint)bits[2] << 64);
            return new(bits[3] < 0 ? -coefficient : coefficient, BigInteger.Pow(10, value.Scale));
        }

        public BigInteger Round(BigInteger factor)
        {
            var units = BigInteger.DivRem(BigInteger.Abs(Numerator) * factor, Denominator, out var remainder);
            if (2 * remainder >= Denominator) units++;
            return Numerator.Sign < 0 ? -units : units;
        }

        public static Exact operator +(Exact left, Exact right) =>
            new(left.Numerator * right.Denominator + right.Numerator * left.Denominator, left.Denominator * right.Denominator);
        public static Exact operator -(Exact left, Exact right) => left + -right;
        public static Exact operator -(Exact value) => new(-value.Numerator, value.Denominator);
        public static Exact operator *(Exact left, Exact right) => new(left.Numerator * right.Numerator, left.Denominator * right.Denominator);
        public static Exact operator /(Exact left, Exact right) => new(left.Numerator * right.Denominator, left.Denominator * right.Numerator);
    }
}
