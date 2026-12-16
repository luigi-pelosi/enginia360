using System.Text.Json;
using System.Text.Json.Serialization;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

public static class DocumentStructureJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        NumberHandling = JsonNumberHandling.Strict,
        MaxDepth = 16,
        AllowDuplicateProperties = false,
        RespectRequiredConstructorParameters = true,
        Converters = { new JsonStringEnumConverter(namingPolicy: null, allowIntegerValues: false) }
    };

    public static string WriteItem(DocumentItemSnapshot snapshot)
    {
        DocumentStructureValidator.ItemSnapshot(snapshot);
        return JsonSerializer.Serialize(snapshot, Options);
    }

    public static string WriteParty(DocumentPartySnapshot snapshot)
    {
        DocumentStructureValidator.PartySnapshot(snapshot);
        return JsonSerializer.Serialize(snapshot, Options);
    }

    public static DocumentItemSnapshot ReadItem(string json) => Read<DocumentItemSnapshot>(json, DocumentStructureValidator.ItemSnapshot, "itemSnapshot");
    public static DocumentPartySnapshot ReadParty(string json) => Read<DocumentPartySnapshot>(json, DocumentStructureValidator.PartySnapshot, "partySnapshot");

    private static T Read<T>(string json, Action<T?> validate, string field) where T : class
    {
        T? snapshot;
        try { snapshot = JsonSerializer.Deserialize<T>(json, Options); }
        catch (JsonException) { throw new ApiException(400, "document_snapshot_invalid", field); }
        validate(snapshot);
        return snapshot!;
    }
}

public static class DocumentStructureMapper
{
    public static object Operational(DocumentStructure structure) => new
    {
        structure.Header,
        structure.Parties,
        Lines = structure.Lines.Select(line => new
        {
            line.Id, line.DocumentId, line.LineNumber, line.LineType, line.TextVisibility, line.ItemId, line.ItemSnapshot,
            line.DisplayItemCode, line.Description, Quantity = MapQuantity(line.Quantity), line.PublicNotes, line.InternalNotes,
            line.CreatedAt, line.UpdatedAt
        }).ToArray()
    };

    private static object? MapQuantity(DocumentQuantity? quantity) => quantity == null ? null : new
    {
        Quantity = DocumentNumbers.Format(quantity.Quantity), quantity.UomId, quantity.UomCode,
        BaseQuantity = DocumentNumbers.Format(quantity.BaseQuantity), quantity.BaseUomId, quantity.BaseUomCode,
        ConversionFactor = DocumentNumbers.Format(quantity.ConversionFactor)
    };

    // Non serializzare la struttura operativa e poi sottrarre proprietà: la lista pubblica è esplicita.
    public static object Public(DocumentStructure structure) => new
    {
        Header = new
        {
            structure.Header.Identity.DocumentNumber, structure.Header.Identity.ExternalDocumentNumber, structure.Header.Context.DocumentDate,
            structure.Header.CurrencyCode, structure.Header.LanguageCode, structure.Header.ExternalReference,
            structure.Header.PublicNotes
        },
        Parties = structure.Parties.Select(party => new { party.Role, party.Snapshot.LegalName, party.Snapshot.Address }).ToArray(),
        Lines = structure.Lines.Where(line => line.TextVisibility != DocumentTextVisibility.INTERNAL).Select(line => new
        {
            line.LineType, line.DisplayItemCode, line.Description,
            Quantity = line.Quantity == null ? null : DocumentNumbers.Format(line.Quantity.Quantity),
            line.Quantity?.UomCode, line.PublicNotes
        }).ToArray()
    };
}
