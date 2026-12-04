using System.Text.Json;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

internal static class DocumentAudit
{
    private static readonly string[] TechnicalFields = ["id", "companyId", "version", "createdAt", "updatedAt"];
    private static readonly string[] ReferenceFields = ["companyId", "code", "name", "documentTypeCode", "documentTypeName", "organizationName"];

    public static object Details(JsonElement? before, JsonElement? after)
    {
        var previous = Snapshot(before);
        var current = Snapshot(after);
        var reference = (after ?? before)!.Value.EnumerateObject()
            .Where(item => ReferenceFields.Contains(item.Name, StringComparer.Ordinal))
            .ToDictionary(item => item.Name, item => item.Value, StringComparer.Ordinal);
        // Le opzioni delle relazioni sono ordinate per UUID e conservano le etichette al momento del salvataggio.
        var changes = (current ?? previous)!.Keys.Where(field => previous == null || current == null ||
            !JsonElement.DeepEquals(previous[field], current[field])).ToArray();
        return new { record = reference, before = previous, after = current, changedFields = changes };
    }

    private static Dictionary<string, JsonElement>? Snapshot(JsonElement? row) => row is JsonElement value
        ? value.EnumerateObject().Where(item => !TechnicalFields.Contains(item.Name, StringComparer.Ordinal))
            .ToDictionary(item => item.Name, item => item.Value, StringComparer.Ordinal)
        : null;
}
