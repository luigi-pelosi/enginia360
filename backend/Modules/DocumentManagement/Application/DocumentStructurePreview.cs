using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Application;

internal sealed record DocumentPartyInput(DocumentPartyRole Role, DocumentPartySourceType SourceType, Guid? PartnerId, Guid? AddressId);
internal sealed record DocumentLineInput(DocumentLineType Type, DocumentTextVisibility? Visibility, Guid? ItemId, Guid? UomId,
    string? Quantity, string? DisplayItemCode, string? Description, string? PublicNotes, string? InternalNotes);

internal static class DocumentStructurePreview
{
    // Il chiamante verifica l'azione e l'azienda prima della risoluzione. Non viene invocato il numeratore.
    public static async Task<DocumentStructure> Build(AppDb db, DocumentContext context, Guid actor, DateTimeOffset now,
        DocumentHeaderInput values, IReadOnlyList<DocumentPartyInput> parties, IReadOnlyList<DocumentLineInput> lines, DocumentDomain? domain = null)
    {
        var type = await DocumentContextValidator.Validate(db, context, domain);
        var settings = await DocumentSettingsResolver.Resolve(db, context, includeCustomization: true);
        DocumentCustomization.Decode(settings.Company.Customization!).RequirePreview(context, type.CommercialContextType, values, parties);
        var directory = new DocumentStructureDirectory(db, context.OrganizationId, context.CompanyId);
        if (values.CurrencyCode is { } currency) await directory.EnsureCurrency(currency);
        var header = DocumentStructureFactory.Header(context, values, actor, now);
        var partyRows = new List<DocumentParty>(parties.Count);
        for (var index = 0; index < parties.Count; index++)
        {
            var party = parties[index];
            try
            {
                partyRows.Add(party.SourceType == DocumentPartySourceType.COMPANY
                    ? await directory.CompanyParty(party.Role, context, now)
                    : await directory.PartnerParty(party.Role, party.PartnerId!.Value, party.AddressId, now));
            }
            catch (ApiException ex) { throw At(ex, "parties", index); }
        }
        var lineRows = new List<DocumentLine>(lines.Count);
        for (var index = 0; index < lines.Count; index++)
        {
            var line = lines[index];
            var lineNumber = (index + 1) * 10;
            try
            {
                if (line.Type == DocumentLineType.TEXT)
                    lineRows.Add(DocumentLineFactory.Text(header.Identity.DocumentId, lineNumber, line.Visibility!.Value, line.Description!, now));
                else
                {
                    var (snapshot, quantity) = await directory.Item(line.ItemId!.Value, line.UomId, line.Quantity!, now);
                    lineRows.Add(DocumentLineFactory.Item(header.Identity.DocumentId, lineNumber, line.ItemId.Value, snapshot, quantity,
                        line.DisplayItemCode, line.Description, line.PublicNotes, line.InternalNotes, now));
                }
            }
            catch (ApiException ex) { throw At(ex, "lines", index); }
        }
        return DocumentStructureFactory.Compose(header, partyRows, lineRows);
    }

    internal static ApiException At(ApiException ex, string collection, int index) =>
        new(ex.Status, ex.Code, ex.Field == null ? $"{collection}[{index}]" : $"{collection}[{index}].{ex.Field}");
}
