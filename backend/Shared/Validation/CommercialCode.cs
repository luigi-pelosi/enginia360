using System.Text;
using System.Text.Json;
using Enginia360.Api.Resources;

namespace Enginia360.Shared.Validation;

internal static class CommercialCode
{
    public const string Category = "commercial_category_code", Family = "commercial_family_code";

    public static string? Parse(JsonElement value, string field)
    {
        if (value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined) return null;
        string text;
        try { text = Resources.ReadString(value).Trim(); }
        catch (ApiException) { throw new ApiException(400,"invalid_field_value",field); }
        if (text.Any(char.IsControl)) throw new ApiException(400,"invalid_field_value",field);
        if (text.EnumerateRunes().Count() > 50) throw new ApiException(400,"field_too_long",field);
        return text.Length == 0 ? null : text;
    }

    public static void RequireBrand(Guid? brand, string? category, string? family)
    {
        if (!brand.HasValue && (category != null || family != null))
            throw new ApiException(400,"field_required","brand_id");
    }
}