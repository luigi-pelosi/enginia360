using System.Globalization;
using System.Text;
using System.Text.Json;
using Enginia360.Api.Resources;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Presentation;

internal sealed class DocumentInput
{
    public const long MaxSafeInteger = 9_007_199_254_740_991L;
    private readonly Dictionary<string, JsonElement> values = new(StringComparer.Ordinal);

    public DocumentInput(JsonElement body, params string[] fields)
    {
        Check.Require(body.ValueKind == JsonValueKind.Object);
        foreach (var property in body.EnumerateObject())
        {
            var name = Resources.ReadName(property);
            Check.Require(fields.Contains(name, StringComparer.Ordinal));
            if (!values.TryAdd(name, property.Value)) throw Invalid(name);
        }
    }

    public static ApiException Invalid(string field) => new(400, "document_invalid_field", field);
    public bool Has(string field) => values.ContainsKey(field);
    public JsonElement Value(string field) => values.TryGetValue(field, out var value) ? value : throw Invalid(field);

    public JsonElement Array(string field, int max) => values.TryGetValue(field, out var value) && value.ValueKind == JsonValueKind.Array
        && value.GetArrayLength() <= max ? value : throw Invalid(field);

    public string RawString(string field, int max)
    {
        if (!values.TryGetValue(field, out var value) || value.ValueKind != JsonValueKind.String) throw Invalid(field);
        var text = Resources.ReadString(value);
        return text.Length <= max ? text : throw Invalid(field);
    }

    public string? OptionalText(string field, int max) => !values.TryGetValue(field, out var value) || value.ValueKind == JsonValueKind.Null
        ? null : Text(field, max);

    public string? Text(string field, int max, bool optional = false)
    {
        if (!values.TryGetValue(field, out var value) || value.ValueKind == JsonValueKind.Null)
            return optional ? null : throw Invalid(field);
        if (value.ValueKind != JsonValueKind.String) throw Invalid(field);
        var text = Resources.ReadString(value).Trim();
        return text.Contains('\0') || text.EnumerateRunes().Count() > max || !optional && text.Length == 0
            ? throw Invalid(field) : text.Length == 0 ? null : text;
    }

    public string? Choice(string field, bool optional, params string[] choices)
    {
        if (optional && (!values.TryGetValue(field, out var value) || value.ValueKind == JsonValueKind.Null)) return null;
        var text = Text(field, 32)!;
        return choices.Contains(text, StringComparer.Ordinal) ? text : throw Invalid(field);
    }

    public static Guid ParseId(string? value, string field) => value is { Length: 36 } && Guid.TryParseExact(value, "D", out var id)
        && id != Guid.Empty ? id : throw Invalid(field);

    public Guid? Id(string field, bool optional = false)
    {
        if (!values.TryGetValue(field, out var value) || value.ValueKind == JsonValueKind.Null)
            return optional ? null : throw Invalid(field);
        return value.ValueKind == JsonValueKind.String ? ParseId(Resources.ReadString(value), field) : throw Invalid(field);
    }

    public Guid[] Ids(string field)
    {
        if (!values.TryGetValue(field, out var value) || value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > 500)
            throw Invalid(field);
        var ids = new HashSet<Guid>();
        foreach (var item in value.EnumerateArray())
            if (item.ValueKind != JsonValueKind.String || !ids.Add(ParseId(Resources.ReadString(item), field))) throw Invalid(field);
        return ids.Order().ToArray();
    }

    public bool Boolean(string field) => values.TryGetValue(field, out var value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False
        ? value.GetBoolean() : throw Invalid(field);

    public long Number(string field, long min, long max) => values.TryGetValue(field, out var value) && value.ValueKind == JsonValueKind.Number
        && value.TryGetInt64(out var number) && number >= min && number <= max ? number : throw Invalid(field);

    public DateOnly? Date(string field, bool optional = false)
    {
        if (!values.TryGetValue(field, out var value) || value.ValueKind == JsonValueKind.Null)
            return optional ? null : throw Invalid(field);
        return value.ValueKind == JsonValueKind.String && DateOnly.TryParseExact(Resources.ReadString(value), "yyyy-MM-dd", CultureInfo.InvariantCulture,
            DateTimeStyles.None, out var date) ? date : throw Invalid(field);
    }

    public long ExpectedVersion() => Number("expectedVersion", 1, MaxSafeInteger);
}

internal sealed class DocumentQuery
{
    private readonly IQueryCollection values;
    public DocumentQuery(HttpContext ctx, params string[] fields)
    {
        values = ctx.Request.Query;
        foreach (var (key, value) in values)
            if (key != "tenantId" && !fields.Contains(key, StringComparer.Ordinal) || value.Count != 1)
                throw DocumentInput.Invalid(key);
        if (Get("tenantId") is { } tenant) _ = DocumentInput.ParseId(tenant, "tenantId");
    }

    public string? Get(string field) => values.TryGetValue(field, out var value) ? value[0] : null;
    public Guid? Id(string field, bool required = false) => Get(field) is { } value ? DocumentInput.ParseId(value, field)
        : required ? throw DocumentInput.Invalid(field) : null;
    public int Page => Number("page", 1, int.MaxValue);
    public int PageSize => Number("pageSize", 25, 100);
    public long ExpectedVersion => Number("expectedVersion", 0L, DocumentInput.MaxSafeInteger);
    public string? Search => Get("q")?.Trim() switch
    {
        null or "" => null,
        var value when value.Length <= 150 && !value.Contains('\0') => value,
        _ => throw DocumentInput.Invalid("q")
    };
    public bool? Active => Get("status") switch
    {
        null or "ALL" => null, "ACTIVE" => true, "INACTIVE" => false, _ => throw DocumentInput.Invalid("status")
    };

    private int Number(string field, int fallback, int max) => (int)Number(field, (long)fallback, max);
    private long Number(string field, long fallback, long max) => Get(field) is { } raw
        ? long.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var value) && value >= 1 && value <= max
            ? value : throw DocumentInput.Invalid(field)
        : fallback > 0 ? fallback : throw DocumentInput.Invalid(field);
}
