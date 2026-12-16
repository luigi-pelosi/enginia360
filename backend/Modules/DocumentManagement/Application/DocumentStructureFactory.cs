using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Application;

public sealed record DocumentHeaderInput(string? CurrencyCode, string? LanguageCode,
    string? ExternalReference, string? ExternalDocumentNumber, string? PublicNotes, string? InternalNotes);

public static class DocumentStructureFactory
{
    public static DocumentHeader Header(DocumentContext context, DocumentHeaderInput input, Guid actor, DateTimeOffset now)
    {
        var identity = new DocumentIdentity(Guid.NewGuid(), context.DocumentTypeId, null, null, input.ExternalDocumentNumber, null);
        var header = new DocumentHeader(identity, context, input.CurrencyCode, input.LanguageCode,
            input.ExternalReference, input.PublicNotes, input.InternalNotes, 1, actor, null, now, now);
        DocumentStructureValidator.Header(header);
        return header;
    }

    public static DocumentStructure Compose(DocumentHeader header, IEnumerable<DocumentParty> parties, IEnumerable<DocumentLine> lines)
    {
        var partyRows = parties.ToArray();
        var lineRows = lines.OrderBy(line => line.LineNumber).ToArray();
        DocumentStructureValidator.Validate(header, partyRows, lineRows);
        return new(header, partyRows, lineRows);
    }
}

public static class DocumentLineFactory
{
    public static DocumentLine Item(Guid documentId, int number, Guid itemId, DocumentItemSnapshot snapshot, DocumentQuantity quantity,
        string? displayItemCode, string? description, string? publicNotes, string? internalNotes, DateTimeOffset now) =>
        Validated(new(Guid.NewGuid(), documentId, number, DocumentLineType.ITEM, null, itemId, snapshot,
            displayItemCode ?? snapshot.ItemCode, description ?? snapshot.Description, quantity, publicNotes, internalNotes, now, now));

    public static DocumentLine Text(Guid documentId, int number, DocumentTextVisibility visibility, string description, DateTimeOffset now) =>
        Validated(new(Guid.NewGuid(), documentId, number, DocumentLineType.TEXT, visibility, null, null, null,
            description, null, null, null, now, now));

    private static DocumentLine Validated(DocumentLine line)
    {
        DocumentStructureValidator.Line(line, line.DocumentId);
        return line;
    }
}

public static class DocumentSnapshotFactory
{
    public static DocumentPartySnapshot Party(string? code, string legalName, string? tradeName, string? vatNumber,
        string? taxCode, string? taxCountryCode, DocumentAddressSnapshot? address, string? email, string? phone, DateTimeOffset now)
    {
        var snapshot = new DocumentPartySnapshot(code, legalName, tradeName, vatNumber, taxCode, taxCountryCode, address, email, phone, now, 1);
        DocumentStructureValidator.PartySnapshot(snapshot);
        return snapshot;
    }

    public static DocumentItemSnapshot Item(string itemCode, string description, DocumentItemNature nature, string? brandCode,
        string? brandName, string? commercialCategoryCode, string? commercialFamilyCode, DateTimeOffset now)
    {
        var snapshot = new DocumentItemSnapshot(itemCode, description, nature, brandCode, brandName, commercialCategoryCode,
            commercialFamilyCode, now, 1);
        DocumentStructureValidator.ItemSnapshot(snapshot);
        return snapshot;
    }
}

public static class DocumentStructureValidator
{
    internal static void Header(DocumentHeader header)
    {
        DocumentContextValidator.ValidateShape(header.Context);
        var identity = header.Identity;
        Check.Require(identity.DocumentTypeId == header.Context.DocumentTypeId && identity.DocumentId != Guid.Empty &&
            identity.NumberAllocationId != Guid.Empty && identity.RegistrationAllocationId != Guid.Empty &&
            (identity.NumberAllocationId.HasValue == (identity.DocumentNumber != null)) &&
            (identity.NumberAllocationId == null || identity.NumberAllocationId != identity.RegistrationAllocationId) &&
            header.Version > 0 && header.CreatedBy != Guid.Empty && header.UpdatedBy != Guid.Empty &&
            header.CreatedAt != default && header.UpdatedAt >= header.CreatedAt, 400, "document_header_invalid");
        Text(identity.DocumentNumber, 255, "documentNumber");
        Text(identity.ExternalDocumentNumber, 100, "externalDocumentNumber");
        if (header.CurrencyCode != null) DocumentNumbers.Currency(header.CurrencyCode);
        if (header.LanguageCode is not null && !IsSupportedLanguage(header.LanguageCode))
            throw new ApiException(400, "document_invalid_field", "languageCode");
        Text(header.ExternalReference, 255, "externalReference");
        Text(header.PublicNotes, null, "publicNotes");
        Text(header.InternalNotes, null, "internalNotes");
    }

    internal static bool IsSupportedLanguage(string value) => value is "it" or "en";

    public static void Validate(DocumentHeader header, IReadOnlyList<DocumentParty> parties, IReadOnlyList<DocumentLine> lines)
    {
        Header(header);
        var partyIds = new HashSet<Guid>();
        foreach (var party in parties)
        {
            if (!partyIds.Add(party.Id)) throw new ApiException(400, "document_party_duplicate", "parties");
            Party(party, header.Context.CompanyId);
        }
        var lineIds = new HashSet<Guid>();
        var numbers = new HashSet<int>();
        foreach (var line in lines)
        {
            if (!lineIds.Add(line.Id) || !numbers.Add(line.LineNumber)) throw new ApiException(400, "document_line_duplicate", "lines");
            Line(line, header.Identity.DocumentId);
        }
    }

    internal static void Party(DocumentParty party, Guid companyId)
    {
        var validSource = party.SourceType switch
        {
            DocumentPartySourceType.COMPANY => party.CompanyId == companyId && companyId != Guid.Empty && party.BusinessPartnerId == null,
            DocumentPartySourceType.BUSINESS_PARTNER => party.CompanyId == null && party.BusinessPartnerId is Guid partner && partner != Guid.Empty,
            _ => false
        };
        if (!validSource || party.SourceAddressId == Guid.Empty || party.SourceAddressId != null && party.Snapshot?.Address == null ||
            party.Id == Guid.Empty || !Enum.IsDefined(party.Role))
            throw new ApiException(400, "document_party_source_invalid", "parties");
        PartySnapshot(party.Snapshot);
    }

    internal static void Line(DocumentLine line, Guid documentId)
    {
        var validShape = line.LineType switch
        {
            DocumentLineType.ITEM => line.TextVisibility == null && line.ItemId is Guid itemId && itemId != Guid.Empty &&
                line.ItemSnapshot != null && line.Quantity != null && !string.IsNullOrWhiteSpace(line.DisplayItemCode),
            DocumentLineType.TEXT => line.TextVisibility is DocumentTextVisibility.PUBLIC or DocumentTextVisibility.INTERNAL &&
                line.ItemId == null && line.ItemSnapshot == null && line.Quantity == null && line.DisplayItemCode == null &&
                line.PublicNotes == null && line.InternalNotes == null,
            _ => false
        };
        if (!validShape || line.Id == Guid.Empty || documentId == Guid.Empty || line.DocumentId != documentId ||
            line.LineNumber <= 0 || line.CreatedAt == default || line.UpdatedAt < line.CreatedAt)
            throw new ApiException(400, "document_line_invalid", "lines");
        if (line.ItemSnapshot != null) ItemSnapshot(line.ItemSnapshot);
        Text(line.DisplayItemCode, 100, "displayItemCode");
        Text(line.Description, null, "description", required: true);
        Text(line.PublicNotes, null, "publicNotes");
        Text(line.InternalNotes, null, "internalNotes");
    }

    internal static void PartySnapshot(DocumentPartySnapshot? value)
    {
        if (value is not { SchemaVersion: 1 } || value.CapturedAt == default || !ValidText(value.LegalName) ||
            !Country(value.TaxCountryCode, optional: true) || !OptionalTexts(value.Code, value.TradeName, value.VatNumber, value.TaxCode, value.Email, value.Phone) ||
            value.Address is { } address && (!ValidText(address.AddressLine1) || !ValidText(address.City) || !Country(address.CountryCode) ||
                !OptionalTexts(address.Name, address.AddressLine2, address.PostalCode, address.Province)))
            throw new ApiException(400, "document_snapshot_invalid", "partySnapshot");
    }

    internal static void ItemSnapshot(DocumentItemSnapshot? value)
    {
        if (value is not { SchemaVersion: 1 } || value.CapturedAt == default || !ValidText(value.ItemCode) ||
            !ValidText(value.Description) || !Enum.IsDefined(value.Nature) ||
            !OptionalTexts(value.BrandCode, value.BrandName, value.CommercialCategoryCode, value.CommercialFamilyCode))
            throw new ApiException(400, "document_snapshot_invalid", "itemSnapshot");
    }

    private static bool Country(string? code, bool optional = false) => code == null ? optional : code.Length == 2 && code.All(char.IsAsciiLetterUpper);
    private static bool OptionalTexts(params string?[] values) => values.All(value => value == null || ValidText(value));
    private static bool ValidText(string? value) => !string.IsNullOrWhiteSpace(value) && !value.Contains('\0');

    private static void Text(string? value, int? limit, string field, bool required = false)
    {
        if (value == null ? required : !ValidText(value) || limit is int max && value.EnumerateRunes().Count() > max)
            throw new ApiException(400, "document_invalid_field", field);
    }
}
