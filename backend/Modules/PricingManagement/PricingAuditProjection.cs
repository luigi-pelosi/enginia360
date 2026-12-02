using System.Text.Json;

namespace Enginia360.Modules.PricingManagement;

internal static class PricingAuditProjection
{
    private static readonly string[] Policy = ["code", "name", "description", "direction", "status", "first_activated_at"];
    private static readonly string[] Group = ["code", "name", "sequence", "selection_strategy", "calculation_base", "first_published_at"];
    private static readonly string[] Condition = ["code", "name", "description"];
    private static readonly string[] ConditionVersion = ["condition_type", "calculation_type", "value", "priority", "valid_from", "valid_to", "status", "published_at", "criteria"];
    private static readonly string[] Criterion = ["commercial_category_code", "commercial_family_code", "item_nature", "minimum_quantity"];
    private static readonly string[] CriterionReferences = ["price_list", "brand", "item_category", "item", "quantity_uom"];
    private static readonly string[] Reference = ["code", "name"];
    private static readonly string[] Item = ["unit_code", "unit_name"];
    private static readonly string[] ItemVersion = ["valid_from", "valid_to", "status", "published_at", "tiers"];
    private static readonly string[] ItemClassification = ["commercial_category_code", "commercial_family_code"];
    private static readonly string[] Tier = ["minimum_quantity", "price", "price_quantity"];
    private static readonly string[] Assignment = ["code", "name", "direction", "status", "priority", "valid_from", "valid_to",
        "target_code", "target_name", "business_partner_code", "business_partner_name", "published_at"];
    private static readonly string[] ListAssignment = [.. Assignment, "currency_code", "fallback_allowed", "brand_code", "brand_name", "item_category_code", "item_category_name",
        "item_code", "item_name", "item_nature"];
    private static readonly string[] PolicyAssignment = [.. Assignment, "assignment_mode"];

    public sealed record Change(string field, JsonElement? before, JsonElement? after);

    public static Dictionary<string, object?> Row(JsonElement row, bool itemAudit)
    {
        var details = Get(row, "details");
        var action = Get(row, "action")?.GetString();
        var resource = Get(row, "resource")?.GetString();
        var itemRoot = itemAudit && (action == "delete" || (action == "create" && Get(details, "item") is not null));
        var fields = itemAudit ? (itemRoot ? Item : ItemVersion) : resource switch
        {
            "pricing.policies" => Policy,
            "pricing.condition_groups" => Group,
            "pricing.conditions" => Condition,
            "pricing.condition_versions" => ConditionVersion,
            PricingPermissions.ListAssignments => ListAssignment,
            PricingPermissions.PolicyAssignments => PolicyAssignment,
            _ => null
        };
        var projected = row.EnumerateObject().Where(p => itemAudit || p.Name != "details")
            .ToDictionary(p => p.Name, p => (object?)p.Value);
        // Il contratto storico degli articoli non espone i nuovi snapshot interni grezzi.
        if (itemRoot && details is { ValueKind: JsonValueKind.Object } itemDetails)
            projected["details"] = itemDetails.EnumerateObject().Where(p => action == "create" ? p.Name != "after" : p.Name != "versions")
                .ToDictionary(p => p.Name, p => p.Value);
        projected["changes"] = fields is null ? null : Changes(details, action, fields, itemRoot);
        return projected;
    }

    private static List<Change>? Changes(JsonElement? details, string? action, string[] fields, bool itemRoot)
    {
        var creation = action is "create" or "create_version" or "clone";
        var deletion = action == "delete";
        var before = creation ? null : Select(Get(details, "before"), fields);
        var after = deletion ? null : Select(Get(details, itemRoot ? "item" : "after"), fields);
        if ((!creation && before is null) || (!deletion && after is null)) return null;

        if (fields == ItemVersion && !AddItemClassification(before, after, details, creation)) return null;
        if (creation && (fields == Condition || fields == Item))
        {
            var initial = Get(details, itemRoot ? "version" : "initial_version");
            if (initial is JsonElement version && version.ValueKind != JsonValueKind.Null)
            {
                var snapshot = Version(version, itemRoot);
                if (snapshot is null) return null;
                after!["initial_version"] = JsonSerializer.SerializeToElement(snapshot);
            }
        }
        if (deletion && (fields == Condition || fields == Item))
        {
            // Old deletes did not capture the removed version collection. Empty cannot be inferred.
            if (Get(details, "versions") is not JsonElement versions || versions.ValueKind != JsonValueKind.Array) return null;
            var snapshots = versions.EnumerateArray().Select(v => Version(v, itemRoot)).ToArray();
            if (snapshots.Any(v => v is null)) return null;
            if (snapshots.Length != 0) before!["versions"] = JsonSerializer.SerializeToElement(snapshots);
        }
        if (after is not null && action == "publish" && fields == ConditionVersion &&
            Get(details, "group_first_published_at") is { ValueKind: JsonValueKind.String } firstPublished)
            after["group_first_published_at"] = firstPublished;

        var changes = new List<Change>();
        foreach (var field in (before?.Keys.AsEnumerable() ?? []).Union(after?.Keys.AsEnumerable() ?? []))
        {
            var oldValue = NonNull(before?.GetValueOrDefault(field));
            var newValue = NonNull(after?.GetValueOrDefault(field));
            if (oldValue is null && newValue is null) continue;
            if (oldValue is JsonElement old && newValue is JsonElement next && JsonElement.DeepEquals(old, next)) continue;
            changes.Add(new(field, oldValue, newValue));
        }
        return changes;
    }

    private static bool AddItemClassification(Dictionary<string, JsonElement>? before, Dictionary<string, JsonElement>? after,
        JsonElement? details, bool creation)
    {
        foreach (var (snapshot, key) in new[] { (before, "before"), (after, "after") })
        {
            if (snapshot is null) continue;
            var raw = Get(details, key);
            // Draft classification on old events was a live Catalog preview, not persisted Pricing state.
            if (IsDraft(snapshot["status"])) continue;
            foreach (var field in ItemClassification)
            {
                if (Get(raw, field) is JsonElement value) snapshot[field] = value;
                else if (!creation) return false;
            }
        }
        return true;
    }

    private static Dictionary<string, JsonElement>? Version(JsonElement row, bool item) =>
        Select(row, !item ? ConditionVersion : IsDraft(Get(row, "status")) ? ItemVersion : [.. ItemVersion, .. ItemClassification]);

    private static bool IsDraft(JsonElement? status) =>
        status is { ValueKind: JsonValueKind.String } value && value.ValueEquals("DRAFT");

    private static Dictionary<string, JsonElement>? Select(JsonElement? row, string[] fields)
    {
        if (row?.ValueKind != JsonValueKind.Object) return null;
        var values = new Dictionary<string, JsonElement>();
        foreach (var field in fields)
        {
            if (Get(row, field) is not JsonElement value) return null;
            if (field is "criteria" or "tiers")
            {
                if (value.ValueKind != JsonValueKind.Array) return null;
                var display = Get(row, "criteria_display") is { ValueKind: JsonValueKind.Array } labels
                    ? labels.EnumerateArray().ToArray() : [];
                var rows = value.EnumerateArray().Select((x, i) => field == "criteria"
                    ? SelectCriterion(x, i < display.Length ? display[i] : null) : Select(x, Tier)).ToArray();
                if (rows.Any(x => x is null)) return null;
                // Criteria are a set. Recreating the same rows can change their DB-generated IDs and order.
                var canonical = rows.Select(x => JsonSerializer.SerializeToElement(x));
                value = JsonSerializer.SerializeToElement(field == "criteria"
                    ? canonical.OrderBy(x => x.GetRawText(), StringComparer.Ordinal) : canonical);
            }
            else if (value.ValueKind is JsonValueKind.Object or JsonValueKind.Array or JsonValueKind.Undefined) return null;
            values.Add(field, value);
        }
        return values;
    }

    private static Dictionary<string, JsonElement>? SelectCriterion(JsonElement row, JsonElement? display)
    {
        var criterion = Select(row, Criterion);
        if (criterion is null) return null;
        foreach (var field in CriterionReferences)
        {
            if (NonNull(Get(row, field + "_id")) is null) continue;
            var label = Select(Get(display, field), Reference);
            if (label is null) return null;
            criterion[field] = JsonSerializer.SerializeToElement(label);
        }
        return criterion;
    }

    private static JsonElement? NonNull(JsonElement? value) => value?.ValueKind is null or JsonValueKind.Null or JsonValueKind.Undefined ? null : value;
    private static JsonElement? Get(JsonElement? value, string key) =>
        value is { ValueKind: JsonValueKind.Object } obj && obj.TryGetProperty(key, out var property) ? property : null;
}
