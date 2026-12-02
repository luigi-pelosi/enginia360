using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Enginia360.Api.Resources;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement;

internal sealed record PricingItemQuery(DateOnly Date, string? Search, int Page, int PageSize, long? ExpectedVersion);

internal static partial class PricingItemInput
{
    public static readonly string[] DraftFields = ["valid_from", "valid_to", "tiers"];
    private static ApiException Invalid(string field) => new(400, "pricing_invalid_field", field);

    [GeneratedRegex(@"\A[0-9]{1,13}(\.[0-9]{1,6})?\z", RegexOptions.CultureInvariant)]
    private static partial Regex ExactDecimal();

    internal static decimal DecimalValue(Dictionary<string, JsonElement> fields, string name)
    {
        if (!fields.TryGetValue(name, out var value) || value.ValueKind != JsonValueKind.String) throw Invalid(name);
        var text = Resources.ReadString(value);
        return ExactDecimal().IsMatch(text) && decimal.TryParse(text, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var result)
            ? result : throw Invalid(name);
    }

    public static PriceListItemTier[] Tiers(JsonElement raw)
    {
        if (raw.ValueKind != JsonValueKind.Array) throw Invalid("tiers");
        return PriceListItem.SortTiers(raw.EnumerateArray().Select(value =>
        {
            var tier = PricingInput.Object(value, "minimum_quantity", "price", "price_quantity");
            return new PriceListItemTier(DecimalValue(tier, "minimum_quantity"), DecimalValue(tier, "price"), DecimalValue(tier, "price_quantity"));
        }));
    }

    public static PriceListItemTier[] Tiers(Dictionary<string, JsonElement> fields) =>
        fields.TryGetValue("tiers", out var raw) ? Tiers(raw) : throw Invalid("tiers");

    private static DateOnly Date(string? text, string field) =>
        text is { Length: 10 } && DateOnly.TryParseExact(text, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var value)
            ? value : throw Invalid(field);

    public static DateOnly? Date(Dictionary<string, JsonElement> fields, string name, bool nullable = false)
    {
        if (!fields.TryGetValue(name, out var raw)) throw Invalid(name);
        if (nullable && raw.ValueKind == JsonValueKind.Null) return null;
        return raw.ValueKind == JsonValueKind.String ? Date(Resources.ReadString(raw), name) : throw Invalid(name);
    }

    public static ValidityPeriod Period(Dictionary<string, JsonElement> fields) =>
        new(Date(fields, "valid_from")!.Value, Date(fields, "valid_to", true));

    public static PricingItemQuery Query(IQueryCollection query, DateOnly today, params string[] keys)
    {
        foreach (var (key, values) in query)
            if ((key != "tenantId" && !keys.Contains(key, StringComparer.Ordinal)) || values.Count != 1) throw Invalid(key);
        string? Get(string field) => query.TryGetValue(field, out var values) ? values[0] : null;
        long Number(string field, long fallback, long max) => Get(field) is not { } text ? fallback :
            long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var value) && value > 0 && value <= max ? value : throw Invalid(field);
        var search = Get("search")?.Trim();
        if (search is { Length: > 150 } || search?.Contains('\0') == true) throw Invalid("search");
        var expected = keys.Contains("expectedVersion", StringComparer.Ordinal) ? Number("expectedVersion", 0, PricingInput.MaxVersion) : 0;
        if (expected == 0 && keys.Contains("expectedVersion", StringComparer.Ordinal)) throw Invalid("expectedVersion");
        return new(Get("date") is { } date ? Date(date, "date") : today, string.IsNullOrEmpty(search) ? null : search,
            (int)Number("page", 1, int.MaxValue), (int)Number("pageSize", 25, 100), expected == 0 ? null : expected);
    }
}
