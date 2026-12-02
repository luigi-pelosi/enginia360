using System.Text.Json;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement;

internal enum PricingAssignmentMode { APPLY_POLICY, NO_POLICY }
internal enum PricingAssignmentStatus { DRAFT, PUBLISHED, CANCELLED }
internal enum PricingAssignmentNature { GOOD, INTANGIBLE, SERVICE, CHARGE }

internal sealed record PricingAssignmentFamily(string Route, string Resource, string Table, string TargetTable, string TargetField, string TargetFilter, bool IsList)
{
    public static readonly PricingAssignmentFamily Lists = new("price-list-assignments", PricingPermissions.ListAssignments,
        "pricing.price_list_assignments", "pricing.price_lists", "price_list_id", "priceListId", true);
    public static readonly PricingAssignmentFamily Policies = new("policy-assignments", PricingPermissions.PolicyAssignments,
        "pricing.pricing_policy_assignments", "pricing.pricing_policies", "pricing_policy_id", "policyId", false);
    public string Permission(string action) => $"{Resource}.{action}";
}

internal sealed record PricingAssignmentDraft(string Code, string Name, int Priority, ValidityPeriod Period, Guid? Partner,
    Guid? Target, string? Direction, PricingAssignmentMode? Mode, bool Fallback, Guid? Brand, Guid? Category, Guid? Item, string? Nature)
{
    internal static readonly string[] Common = ["code", "name", "priority", "valid_from", "valid_to", "business_partner_id"];
    internal static readonly string[] List = ["price_list_id", "fallback_allowed", "brand_id", "item_category_id", "item_id", "item_nature"];
    internal static readonly string[] Policy = ["direction", "assignment_mode", "pricing_policy_id"];

    public static PricingAssignmentDraft Parse(Dictionary<string, JsonElement> fields, PricingAssignmentFamily family)
    {
        var identity = Identity(fields);
        var priority = PricingConditionInput.Integer(fields, "priority");
        if (priority < 0) throw PricingConditionInput.Invalid("priority");
        var period = new ValidityPeriod(PricingItemInput.Date(fields,"valid_from")!.Value,
            fields.ContainsKey("valid_to") ? PricingItemInput.Date(fields,"valid_to",true) : null);
        var partner = OptionalId(fields, "business_partner_id");
        if (family.IsList)
        {
            var fallback = false;
            if (fields.TryGetValue("fallback_allowed", out var raw))
            {
                if (raw.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) throw PricingConditionInput.Invalid("fallback_allowed");
                fallback = raw.GetBoolean();
            }
            var nature = PricingInput.Text(fields,"item_nature",20,false);
            return new(identity.Code, identity.Name, priority, period, partner, PricingInput.Reference(fields,"price_list_id"),
                null, null, fallback, OptionalId(fields,"brand_id"), OptionalId(fields,"item_category_id"), OptionalId(fields,"item_id"),
                nature is null ? null : PricingInput.Choice<PricingAssignmentNature>(nature,"item_nature").ToString());
        }
        var direction = PricingConditionInput.Choice<PriceListDirection>(fields,"direction");
        var mode = PricingInput.Choice<PricingAssignmentMode>(PricingInput.Text(fields,"assignment_mode",20)!,"assignment_mode");
        var target = OptionalId(fields,"pricing_policy_id");
        if ((mode == PricingAssignmentMode.APPLY_POLICY) != target.HasValue) throw new ApiException(400,"pricing_assignment_policy_mode","pricing_policy_id");
        return new(identity.Code, identity.Name, priority, period, partner, target, direction, mode, false, null, null, null, null);
    }

    public static (string Code,string Name) Identity(Dictionary<string,JsonElement> fields) =>
        (PricingInput.Text(fields,"code",50)!, PricingInput.Text(fields,"name",150)!);
    private static Guid? OptionalId(Dictionary<string,JsonElement> fields, string key) =>
        fields.ContainsKey(key) ? PricingInput.Reference(fields,key,true) : null;
}

internal static class PricingAssignmentLifecycle
{
    public static PricingAssignmentStatus Status(JsonElement row) => Enum.Parse<PricingAssignmentStatus>(row.GetProperty("status").GetString()!);
    public static ValidityPeriod Period(JsonElement row) => PricingItemInput.Period(new()
    {
        ["valid_from"] = row.GetProperty("valid_from"), ["valid_to"] = row.GetProperty("valid_to")
    });
    public static void Draft(JsonElement row) => Check.Require(Status(row) == PricingAssignmentStatus.DRAFT,409,"pricing_assignment_not_draft");
    public static void Cancel(JsonElement row, DateOnly today) => Check.Require(Status(row) == PricingAssignmentStatus.DRAFT ||
        Status(row) == PricingAssignmentStatus.PUBLISHED && Period(row).From > today,409,"pricing_assignment_not_cancellable");
    public static void Close(JsonElement row, DateOnly end, DateOnly today)
    {
        var period = Period(row);
        Check.Require(Status(row) == PricingAssignmentStatus.PUBLISHED && period.Contains(today),409,"pricing_assignment_not_current");
        if (end <= today || end >= period.To) throw new ApiException(400,"pricing_invalid_close_date","valid_to");
    }
}
