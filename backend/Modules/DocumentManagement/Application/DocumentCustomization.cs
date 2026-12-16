using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Application;

internal enum DocumentFieldMode { OPTIONAL, REQUIRED, HIDDEN }

internal sealed record DocumentFieldRule(DocumentFieldMode Mode, string? DefaultValue);

internal sealed record DocumentCustomization(Dictionary<string, DocumentFieldRule>? Fields, DocumentPartyRole[]? RequiredPartyRoles)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Converters = { new JsonStringEnumConverter(namingPolicy: null, allowIntegerValues: false) }
    };

    internal static readonly string[] HeaderFields = ["siteId", "currencyCode", "languageCode", "externalReference",
        "externalDocumentNumber", "publicNotes", "internalNotes"];

    internal static int TextLimit(string field) => field switch
    {
        "currencyCode" => 3,
        "languageCode" => 20,
        "externalReference" => 255,
        "externalDocumentNumber" => 100,
        "publicNotes" or "internalNotes" => 16_000,
        _ => throw new ArgumentOutOfRangeException(nameof(field))
    };

    internal string? Initial(string field) => Fields?.GetValueOrDefault(field)?.DefaultValue;
    internal string Encode() => JsonSerializer.Serialize(this, Json);

    internal static DocumentCustomization Decode(string json)
    {
        using var document = JsonDocument.Parse(json);
        return Decode(document.RootElement, persisted: true);
    }

    internal static DocumentCustomization Decode(JsonElement body, bool persisted = false)
    {
        var root = Object(body, "customization", ["fields", "requiredPartyRoles"]);
        Dictionary<string, DocumentFieldRule>? fields = null;
        if (root.TryGetValue("fields", out var rawFields))
        {
            fields = new(StringComparer.Ordinal);
            foreach (var (name, value) in Object(rawFields, "customization.fields", HeaderFields))
            {
                var path = $"customization.fields.{name}";
                var rule = Object(value, path, ["mode", "defaultValue"]);
                var mode = rule.TryGetValue("mode", out var rawMode) ? Choice<DocumentFieldMode>(rawMode, path + ".mode")
                    : throw Invalid(path + ".mode");
                string? initial = null;
                if (rule.TryGetValue("defaultValue", out var rawDefault))
                {
                    var defaultPath = path + ".defaultValue";
                    if (mode == DocumentFieldMode.HIDDEN || name == "externalDocumentNumber") throw Invalid(defaultPath);
                    initial = ReadString(rawDefault, defaultPath);
                    if (name == "siteId")
                    {
                        if (initial.Length != 36 || !Guid.TryParseExact(initial, "D", out var site) || site == Guid.Empty)
                            throw Invalid(defaultPath);
                        initial = site.ToString("D");
                    }
                    else
                    {
                        initial = initial.Trim();
                        if (initial.Length == 0 || initial.Contains('\0') || initial.EnumerateRunes().Count() > TextLimit(name) ||
                            name == "currencyCode" && (initial.Length != 3 || !initial.All(char.IsAsciiLetterUpper)))
                            throw Invalid(defaultPath);
                        if (name == "languageCode" && !DocumentStructureValidator.IsSupportedLanguage(initial))
                        {
                            // Un vecchio valore di testo libero non blocca un profilo già salvato.
                            if (!persisted) throw Invalid(defaultPath);
                            initial = null;
                        }
                    }
                }
                fields.Add(name, new(mode, initial));
            }
        }

        DocumentPartyRole[]? roles = null;
        if (root.TryGetValue("requiredPartyRoles", out var rawRoles))
        {
            const string path = "customization.requiredPartyRoles";
            if (rawRoles.ValueKind != JsonValueKind.Array || rawRoles.GetArrayLength() > Enum.GetValues<DocumentPartyRole>().Length)
                throw Invalid(path);
            var unique = new HashSet<DocumentPartyRole>();
            roles = new DocumentPartyRole[rawRoles.GetArrayLength()];
            var index = 0;
            foreach (var rawRole in rawRoles.EnumerateArray())
            {
                var role = Choice<DocumentPartyRole>(rawRole, $"{path}[{index}]");
                if (!unique.Add(role)) throw Invalid($"{path}[{index}]");
                roles[index++] = role;
            }
        }
        return new(fields, roles);
    }

    // I valori iniziali sono proposte del form, non una riscrittura dell'anteprima.
    internal void RequirePreview(DocumentContext context, CommercialContextType commercialContextType,
        DocumentHeaderInput header, IReadOnlyList<DocumentPartyInput> parties)
    {
        foreach (var (field, rule) in Fields ?? [])
        {
            var present = field switch
            {
                "siteId" => context.SiteId.HasValue,
                "currencyCode" => !string.IsNullOrWhiteSpace(header.CurrencyCode),
                "languageCode" => !string.IsNullOrWhiteSpace(header.LanguageCode),
                "externalReference" => !string.IsNullOrWhiteSpace(header.ExternalReference),
                "externalDocumentNumber" => !string.IsNullOrWhiteSpace(header.ExternalDocumentNumber),
                "publicNotes" => !string.IsNullOrWhiteSpace(header.PublicNotes),
                "internalNotes" => !string.IsNullOrWhiteSpace(header.InternalNotes),
                _ => throw new InvalidOperationException("Campo di configurazione documentale sconosciuto.")
            };
            if (rule.Mode == DocumentFieldMode.REQUIRED && !present) throw new ApiException(400, "document_customization_required", field);
            if (rule.Mode == DocumentFieldMode.HIDDEN && present) throw new ApiException(400, "document_customization_hidden", field);
        }
        if (RequiredPartyRoles?.Any(role => !parties.Any(party => party.Role == role)) == true)
            throw new ApiException(400, "document_customization_required", "parties");

        DocumentPartyRole[] fixedRoles = commercialContextType switch
        {
            CommercialContextType.SALES => [DocumentPartyRole.ISSUER, DocumentPartyRole.SOLD_TO, DocumentPartyRole.SHIP_TO, DocumentPartyRole.BILL_TO, DocumentPartyRole.PAYER],
            CommercialContextType.PURCHASE => [DocumentPartyRole.ISSUER, DocumentPartyRole.SUPPLIER],
            _ => []
        };
        foreach (var role in fixedRoles)
            if (!parties.Any(party => party.Role == role))
                throw new ApiException(400, "document_customization_required", $"requiredPartyRoles.{role}");
    }

    private static Dictionary<string, JsonElement> Object(JsonElement value, string field, string[] allowed)
    {
        if (value.ValueKind != JsonValueKind.Object) throw Invalid(field);
        var properties = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        foreach (var property in value.EnumerateObject())
        {
            string name;
            try { name = property.Name; }
            catch (InvalidOperationException) { throw Invalid(field); }
            if (!allowed.Contains(name, StringComparer.Ordinal)) throw Invalid(field);
            if (!properties.TryAdd(name, property.Value)) throw Invalid($"{field}.{name}");
        }
        return properties;
    }

    private static T Choice<T>(JsonElement value, string field) where T : struct, Enum
    {
        var text = ReadString(value, field);
        return Enum.GetNames<T>().Contains(text, StringComparer.Ordinal) ? Enum.Parse<T>(text) : throw Invalid(field);
    }

    private static string ReadString(JsonElement value, string field)
    {
        if (value.ValueKind != JsonValueKind.String) throw Invalid(field);
        try { return value.GetString()!; }
        catch (InvalidOperationException) { throw Invalid(field); }
    }

    private static ApiException Invalid(string field) => new(400, "document_invalid_field", field);
}
