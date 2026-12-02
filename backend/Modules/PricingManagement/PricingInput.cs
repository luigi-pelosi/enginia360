using System.Globalization;
using System.Text;
using System.Text.Json;
using Enginia360.Api.Resources;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement;

internal sealed record PricingQuery(string? Search, Guid? CompanyId, PriceListDirection? Direction, string? CurrencyCode, PriceListStatus? Status, int Page, int PageSize);

internal static class PricingInput
{
    public const long MaxVersion = 9007199254740991;
    private static ApiException Invalid(string field) => new(400, "pricing_invalid_field", field);

    public static Dictionary<string, JsonElement> Object(JsonElement body, params string[] keys)
    {
        Check.Require(body.ValueKind == JsonValueKind.Object);
        var result = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        foreach (var property in body.EnumerateObject())
        {
            var name = Resources.ReadName(property);
            if (!keys.Contains(name, StringComparer.Ordinal)) throw new ApiException(400, "validation_error");
            if (!result.TryAdd(name, property.Value)) throw Invalid(name);
        }
        return result;
    }

    internal static string? Text(Dictionary<string, JsonElement> body, string field, int max, bool required = true)
    {
        if (!body.TryGetValue(field, out var value) || value.ValueKind == JsonValueKind.Null)
            return required ? throw Invalid(field) : null;
        if (value.ValueKind != JsonValueKind.String) throw Invalid(field);
        var raw = Resources.ReadString(value);
        var text = raw.Trim();
        if ((max != int.MaxValue && text.EnumerateRunes().Count() > max) || raw.Contains('\0') || required && text.Length == 0) throw Invalid(field);
        return text.Length == 0 ? null : text;
    }

    internal static Guid Id(string? value, string field) => value is {Length: 36} && Guid.TryParseExact(value, "D", out var id) && id != Guid.Empty
        ? id : throw Invalid(field);

    public static Guid? Reference(Dictionary<string, JsonElement> body, string field, bool nullable = false)
    {
        if (!body.TryGetValue(field, out var value)) throw Invalid(field);
        if (nullable && value.ValueKind == JsonValueKind.Null) return null;
        if (value.ValueKind != JsonValueKind.String) throw Invalid(field);
        return Id(Resources.ReadString(value), field);
    }

    internal static T Choice<T>(string value, string field) where T : struct, Enum =>
        Enum.GetNames<T>().Contains(value, StringComparer.Ordinal) ? Enum.Parse<T>(value) : throw Invalid(field);

    private static string Currency(string value, string field) => value.Length == 3 && value.All(ch => ch is >= 'A' and <= 'Z')
        ? value : throw Invalid(field);

    public static PriceListDetails Details(Dictionary<string, JsonElement> body, bool create) => new(
        Text(body, "code", 50)!, Text(body, "name", 150)!, Text(body, "description", int.MaxValue, false),
        Choice<PriceListDirection>(Text(body, "direction", 50)!, "direction"),
        Currency(Text(body, "currency_code", 3)!, "currency_code"),
        create && !body.ContainsKey("price_basis") ? PriceBasis.NET : Choice<PriceBasis>(Text(body, "price_basis", 50)!, "price_basis"));

    public static long Version(Dictionary<string, JsonElement> body, long min = 1) =>
        body.TryGetValue("expectedVersion", out var value) && value.ValueKind == JsonValueKind.Number &&
        value.TryGetInt64(out var version) && version >= min && version <= MaxVersion ? version : throw Invalid("expectedVersion");

    public static void RequireCurrent(long expected, long actual)
    {
        Check.Require(expected == actual, 409, "stale_version");
        Check.Require(actual < MaxVersion, 409, "version_exhausted");
    }

    public static PricingQuery Query(IQueryCollection query, bool defaults)
    {
        string[] keys = defaults ? ["tenantId", "search", "direction", "page", "pageSize"]
            : ["tenantId", "search", "companyId", "direction", "currencyCode", "status", "page", "pageSize"];
        foreach (var (key, values) in query)
            if (!keys.Contains(key, StringComparer.Ordinal) || values.Count != 1) throw Invalid(key);
        string? Get(string key) => query.TryGetValue(key, out var values) ? values[0] : null;
        int PageValue(string field, int fallback, int max) => Get(field) is not { } raw ? fallback :
            int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var value) && value >= 1 && value <= max ? value : throw Invalid(field);
        var search = Get("search")?.Trim();
        if (search is {Length: > 150} || search?.Contains('\0') == true) throw Invalid("search");
        var direction = Get("direction");
        if (defaults && string.IsNullOrEmpty(direction)) throw Invalid("direction");
        var company = Get("companyId");
        var currency = Get("currencyCode");
        var status = Get("status");
        return new(string.IsNullOrEmpty(search) ? null : search,
            string.IsNullOrEmpty(company) ? null : Id(company, "companyId"),
            string.IsNullOrEmpty(direction) ? null : Choice<PriceListDirection>(direction, "direction"),
            string.IsNullOrEmpty(currency) ? null : Currency(currency, "currencyCode"),
            status is null ? null : Choice<PriceListStatus>(status, "status"),
            PageValue("page", 1, int.MaxValue), PageValue("pageSize", 25, 100));
    }
}
