using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Domain;

public sealed record DocumentIdentity(Guid DocumentId, Guid DocumentTypeId, string? DocumentNumber,
    Guid? NumberAllocationId, string? ExternalDocumentNumber, Guid? RegistrationAllocationId);

public sealed record DocumentHeader(DocumentIdentity Identity, DocumentContext Context, string? CurrencyCode,
    string? LanguageCode, string? ExternalReference, string? PublicNotes, string? InternalNotes,
    int Version, Guid CreatedBy, Guid? UpdatedBy, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt)
{
    // Il dominio proprietario confronta la stessa versione anche nella scrittura atomica.
    public DocumentHeader NextRevision(int expectedVersion, Guid actor, DateTimeOffset now)
    {
        if (expectedVersion <= 0 || expectedVersion != Version) throw new ApiException(409, "stale_version", "expectedVersion");
        if (Version == int.MaxValue) throw new ApiException(409, "document_version_exhausted", "version");
        Check.Require(actor != Guid.Empty && now >= UpdatedAt, 400, "document_header_invalid");
        return this with { Version = Version + 1, UpdatedBy = actor, UpdatedAt = now };
    }

    [System.Text.Json.Serialization.JsonIgnore]
    public DocumentReference Reference => new(Context.OrganizationId, Context.CompanyId, Identity.DocumentTypeId, Identity.DocumentId);
}

public sealed record DocumentReference(Guid OrganizationId, Guid CompanyId, Guid DocumentTypeId, Guid DocumentId);
public sealed record DocumentLineReference(DocumentReference Document, Guid LineId);

public enum DocumentPartyRole { ISSUER, RECIPIENT, SOLD_TO, SHIP_TO, BILL_TO, PAYER, SUPPLIER, PAYEE, CARRIER }
public enum DocumentPartySourceType { COMPANY, BUSINESS_PARTNER }
public enum DocumentLineType { ITEM, TEXT }
public enum DocumentTextVisibility { PUBLIC, INTERNAL }
public enum DocumentItemNature { GOOD, SERVICE, INTANGIBLE, CHARGE }

public sealed record DocumentAddressSnapshot(string? Name, string AddressLine1, string? AddressLine2,
    string? PostalCode, string City, string? Province, string CountryCode);

public sealed record DocumentPartySnapshot(string? Code, string LegalName, string? TradeName, string? VatNumber,
    string? TaxCode, string? TaxCountryCode, DocumentAddressSnapshot? Address, string? Email, string? Phone,
    DateTimeOffset CapturedAt, int SchemaVersion);

public sealed record DocumentItemSnapshot(string ItemCode, string Description, DocumentItemNature Nature,
    string? BrandCode, string? BrandName, string? CommercialCategoryCode, string? CommercialFamilyCode,
    DateTimeOffset CapturedAt, int SchemaVersion);

public sealed record DocumentParty(Guid Id, DocumentPartyRole Role, DocumentPartySourceType SourceType,
    Guid? CompanyId, Guid? BusinessPartnerId, Guid? SourceAddressId, DocumentPartySnapshot Snapshot);

public sealed record DocumentLine(Guid Id, Guid DocumentId, int LineNumber, DocumentLineType LineType,
    DocumentTextVisibility? TextVisibility, Guid? ItemId, DocumentItemSnapshot? ItemSnapshot, string? DisplayItemCode,
    string Description, DocumentQuantity? Quantity, string? PublicNotes, string? InternalNotes,
    DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt);

// Componente composto, non è la radice persistita dei domini che lo usano.
public sealed class DocumentStructure
{
    internal DocumentStructure(DocumentHeader header, DocumentParty[] parties, DocumentLine[] lines)
    {
        Header = header;
        Parties = Array.AsReadOnly(parties);
        Lines = Array.AsReadOnly(lines);
    }

    public DocumentHeader Header { get; }
    public IReadOnlyList<DocumentParty> Parties { get; }
    public IReadOnlyList<DocumentLine> Lines { get; }
}
