using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement;

internal readonly record struct ValidityPeriod
{
    public DateOnly From { get; }
    public DateOnly? To { get; }

    public ValidityPeriod(DateOnly from, DateOnly? to)
    {
        if (to is DateOnly end && from >= end) throw new ApiException(400, "pricing_invalid_period", "valid_to");
        From = from;
        To = to;
    }

    public bool Contains(DateOnly date) => From <= date && (To is null || date < To);
    public bool Overlaps(ValidityPeriod other) => (To is null || other.From < To) && (other.To is null || From < other.To);
}

internal enum PriceListItemVersionStatus { DRAFT, PUBLISHED, CANCELLED }

internal sealed record PriceListItemVersion(Guid Id, ValidityPeriod Period, PriceListItemVersionStatus Status)
{
    public bool IsApplicable(DateOnly date) => Status == PriceListItemVersionStatus.PUBLISHED && Period.Contains(date);
}

internal static class PriceListItemVersionLifecycle
{
    public static string? Validity(this PriceListItemVersionStatus status, ValidityPeriod period, DateOnly date) =>
        status != PriceListItemVersionStatus.PUBLISHED ? null : date < period.From ? "FUTURE" : period.Contains(date) ? "CURRENT" : "EXPIRED";

    public static void RequireDraft(this PriceListItemVersionStatus status) =>
        Check.Require(status == PriceListItemVersionStatus.DRAFT, 409, "pricing_version_not_draft");

    public static void RequireCancellable(this PriceListItemVersionStatus status, ValidityPeriod period, DateOnly today) =>
        Check.Require(status == PriceListItemVersionStatus.DRAFT || status == PriceListItemVersionStatus.PUBLISHED && period.From > today,
            409, "pricing_version_not_cancellable");

    public static ValidityPeriod Close(this PriceListItemVersionStatus status, ValidityPeriod period, DateOnly end, DateOnly today)
    {
        Check.Require(status == PriceListItemVersionStatus.PUBLISHED && period.Contains(today), 409, "pricing_version_not_current");
        if (end <= today || period.To is DateOnly oldEnd && end >= oldEnd) throw new ApiException(400, "pricing_invalid_close_date", "valid_to");
        return new(period.From, end);
    }
}

internal sealed record PriceListItemTier
{
    public const decimal Limit = 10000000000000m;
    public decimal MinimumQuantity { get; }
    public decimal Price { get; }
    public decimal PriceQuantity { get; }

    public PriceListItemTier(decimal minimumQuantity, decimal price, decimal priceQuantity)
    {
        MinimumQuantity = Range(minimumQuantity, "minimum_quantity");
        Price = Range(price, "price");
        PriceQuantity = Range(priceQuantity, "price_quantity", true);
    }

    private static decimal Range(decimal value, string field, bool positive = false)
    {
        if (value < 0 || positive && value == 0 || value >= Limit || value.Scale > 6) throw new ApiException(400, "pricing_invalid_field", field);
        return value;
    }
}

internal sealed record PriceListItem(Guid Id, Guid ItemId, Guid UnitOfMeasureId, long Version)
{
    public static PriceListItemTier[] SortTiers(IEnumerable<PriceListItemTier> tiers)
    {
        var ordered = tiers.OrderBy(x => x.MinimumQuantity).ToArray();
        if (ordered.Select(x => x.MinimumQuantity).Distinct().Count() != ordered.Length)
            throw new ApiException(400, "pricing_duplicate_tier", "minimum_quantity");
        RequireBaseTier(ordered);
        return ordered;
    }

    private static void RequireBaseTier(IReadOnlyList<PriceListItemTier> tiers)
    {
        if (tiers.Count == 0 || tiers[0].MinimumQuantity != 0) throw new ApiException(400, "pricing_base_tier_required", "tiers");
    }

    public static void ValidatePublication(IReadOnlyList<PriceListItemTier> tiers, bool overlaps)
    {
        RequireBaseTier(tiers);
        Check.Require(!overlaps, 409, "pricing_period_overlap");
    }
}
