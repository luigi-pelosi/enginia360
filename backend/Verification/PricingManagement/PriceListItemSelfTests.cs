using System.Text.Json;
using Enginia360.Modules.PricingManagement;
using Enginia360.Shared.Validation;

namespace Enginia360.Verification.PricingManagement;

internal static class PriceListItemSelfTests
{
    public static void Run()
    {
        var today = new DateOnly(2026, 11, 28);
        var current = new ValidityPeriod(today.AddDays(-1), today.AddDays(1));
        var future = new ValidityPeriod(today.AddDays(1), null);
        Assert(!current.Overlaps(future) && !future.Overlaps(current));
        Assert(current.Overlaps(new ValidityPeriod(today, null)));
        Assert(current.Contains(today) && !current.Contains(today.AddDays(1)));
        Reject(() => new ValidityPeriod(today, today), "pricing_invalid_period");
        Assert(PriceListItemVersionStatus.PUBLISHED.Validity(current, today) == "CURRENT");
        Assert(PriceListItemVersionStatus.PUBLISHED.Validity(current, today.AddDays(1)) == "EXPIRED");
        Assert(PriceListItemVersionStatus.PUBLISHED.Validity(future, today) == "FUTURE");
        Assert(PriceListItemVersionStatus.CANCELLED.Validity(future, today) is null);
        Reject(() => PriceListItemVersionStatus.PUBLISHED.RequireDraft(), "pricing_version_not_draft");
        Reject(() => PriceListItemVersionStatus.PUBLISHED.RequireCancellable(current, today), "pricing_version_not_cancellable");
        PriceListItemVersionStatus.PUBLISHED.RequireCancellable(future, today);
        PriceListItemVersionStatus.DRAFT.RequireCancellable(current, today);
        Reject(() => PriceListItemVersionStatus.PUBLISHED.Close(current, today, today), "pricing_invalid_close_date");
        Reject(() => PriceListItemVersionStatus.PUBLISHED.Close(current, today.AddDays(1), today), "pricing_invalid_close_date");
        Reject(() => PriceListItemVersionStatus.PUBLISHED.Close(future, today.AddDays(2), today), "pricing_version_not_current");
        Assert(PriceListItemVersionStatus.PUBLISHED.Close(new(today, null), today.AddDays(1), today).To == today.AddDays(1));
        Reject(() => PriceListItem.ValidatePublication([], false), "pricing_base_tier_required");
        Reject(() => PriceListItem.ValidatePublication([new(0, 0, 1)], true), "pricing_period_overlap");
        PriceListItem.ValidatePublication([new(0, 0, 1)], false);
        var tiers = Tiers("""[{"minimum_quantity":"10.125001","price":"35.123456","price_quantity":"100"},{"minimum_quantity":"0","price":"0","price_quantity":"1"}]""");
        Assert(tiers[0].Price == 0 && tiers[1].Price == 35.123456m && tiers[1].PriceQuantity == 100);
        Reject(() => Tiers("""[{"minimum_quantity":"0","price":"0.0000001","price_quantity":"1"}]"""), "pricing_invalid_field");
        Reject(() => Tiers("""[{"minimum_quantity":"0","price":"10000000000000","price_quantity":"1"}]"""), "pricing_invalid_field");
        Reject(() => Tiers("""[{"minimum_quantity":"0","price":"0","price_quantity":"0"}]"""), "pricing_invalid_field");
        Reject(() => Tiers("""[{"minimum_quantity":"0","price":"0","price_quantity":"1"},{"minimum_quantity":"0.0","price":"1","price_quantity":"1"}]"""), "pricing_duplicate_tier");
        Reject(() => Tiers("""[{"minimum_quantity":"1","price":"0","price_quantity":"1"}]"""), "pricing_base_tier_required");
        Reject(() => Tiers("[]"), "pricing_base_tier_required");
        Console.WriteLine("Pricing Items: dominio temporale, ciclo di vita e decimali verificati.");
    }

    private static PriceListItemTier[] Tiers(string json)
    {
        using var document = JsonDocument.Parse(json);
        return PricingItemInput.Tiers(document.RootElement);
    }

    private static void Reject(Action action, string code)
    {
        try { action(); }
        catch (ApiException e) when (e.Code == code) { return; }
        throw new InvalidOperationException($"Rifiuto atteso: {code}.");
    }

    private static void Assert(bool condition)
    {
        if (!condition) throw new InvalidOperationException("Invariante delle configurazioni di prezzo non rispettata.");
    }
}
