using System.Text.Json;
using Enginia360.Shared.Validation;
using static Enginia360.Modules.PricingManagement.PricingInput;

namespace Enginia360.Modules.PricingManagement;

internal enum ConditionType { DISCOUNT, SURCHARGE }
internal enum ConditionCalculationType { PERCENTAGE }
internal enum ConditionSelectionStrategy { EXCLUSIVE }
internal enum ConditionCalculationBase { BASE_PRICE, RUNNING_PRICE }

internal enum CriterionItemNature { GOOD, INTANGIBLE, SERVICE, CHARGE }

internal sealed record PricingCriterion(Guid? price_list_id, Guid? brand_id, Guid? item_category_id,
    string? commercial_category_code, string? commercial_family_code, Guid? item_id, string? item_nature,
    decimal? minimum_quantity, Guid? quantity_uom_id);
internal sealed record ConditionDraft(ConditionType Type, ConditionCalculationType Calculation, decimal Value, int Priority, ValidityPeriod Period);

internal static class PricingConditionInput
{
    public static readonly string[] IdentityFields = ["code", "name", "description"];
    public static readonly string[] DraftFields = ["condition_type", "calculation_type", "value", "priority", "valid_from", "valid_to", "criteria"];
    public const string ExpectedVersion = "expected_version";
    public static ApiException Invalid(string field) => new(400, "pricing_invalid_field", field);
    public static Guid? OptionalReference(Dictionary<string, JsonElement> input, string name) => input.ContainsKey(name) ? Reference(input, name, true) : null;
    public static string Choice<T>(Dictionary<string, JsonElement> input, string name) where T : struct, Enum
    {
        var value = Text(input, name, 50)!;
        return Enum.GetNames<T>().Contains(value, StringComparer.Ordinal) ? value : throw Invalid(name);
    }

    public static (string, object?)[] Identity(Dictionary<string, JsonElement> fields) =>
        [("code", Text(fields,"code",50)), ("name", Text(fields,"name",150)), ("description", Text(fields,"description",int.MaxValue,false))];

    public static long Expected(Dictionary<string, JsonElement> input) =>
        input.TryGetValue(ExpectedVersion, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n)
        && n is >= 1 and <= MaxVersion ? n : throw Invalid(ExpectedVersion);

    public static int Integer(Dictionary<string, JsonElement> input, string field) =>
        input.TryGetValue(field, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var n) ? n : throw Invalid(field);

    public static ConditionDraft Draft(Dictionary<string, JsonElement> input)
    {
        var type = Enum.Parse<ConditionType>(Choice<ConditionType>(input,"condition_type"));
        var calculation = Enum.Parse<ConditionCalculationType>(Choice<ConditionCalculationType>(input,"calculation_type"));
        var value = PricingItemInput.DecimalValue(input,"value");
        var priority = Integer(input,"priority");
        if (type == ConditionType.DISCOUNT && value > 100) throw Invalid("value");
        if (priority < 0) throw Invalid("priority");
        return new(type, calculation, value, priority, PricingItemInput.Period(input));
    }

    public static PricingCriterion[] Criteria(JsonElement raw)
    {
        if (raw.ValueKind != JsonValueKind.Array || raw.GetArrayLength() > 100) throw Invalid("criteria");
        var result = raw.EnumerateArray().Select(element =>
        {
            var f = Object(element, "price_list_id", "brand_id", "item_category_id", CommercialCode.Category, CommercialCode.Family,
                "item_id", "item_nature", "minimum_quantity", "quantity_uom_id");
            var unit = OptionalReference(f,"quantity_uom_id");
            decimal? quantity = f.TryGetValue("minimum_quantity", out var q) && q.ValueKind != JsonValueKind.Null
                ? PricingItemInput.DecimalValue(f,"minimum_quantity") : null;
            if (unit.HasValue != quantity.HasValue) throw Invalid(unit.HasValue ? "minimum_quantity" : "quantity_uom_id");
            var nature = f.TryGetValue("item_nature", out var n) && n.ValueKind != JsonValueKind.Null ? Choice<CriterionItemNature>(f,"item_nature") : null;
            var brand = OptionalReference(f,"brand_id");
            var category = CommercialCode.Parse(f.GetValueOrDefault(CommercialCode.Category),CommercialCode.Category);
            var family = CommercialCode.Parse(f.GetValueOrDefault(CommercialCode.Family),CommercialCode.Family);
            CommercialCode.RequireBrand(brand,category,family);
            return new PricingCriterion(OptionalReference(f,"price_list_id"), brand, OptionalReference(f,"item_category_id"),
                category, family, OptionalReference(f,"item_id"), nature, quantity, unit);
        }).ToArray();
        if (result.Distinct().Count() != result.Length) throw new ApiException(400,"pricing_duplicate_criteria","criteria");
        return result;
    }
}
