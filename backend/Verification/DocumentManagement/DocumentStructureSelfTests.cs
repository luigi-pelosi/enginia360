using System.Text.Json;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Shared.Validation;

namespace Enginia360.Verification.DocumentManagement;

public static partial class DocumentStructureSelfTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 4, 12, 0, 0, TimeSpan.Zero);

    public static void Run()
    {
        var context = new DocumentContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), null, null, new(2026, 12, 4));
        var actor = Guid.NewGuid();
        var item = Guid.NewGuid(); var baseUom = Guid.NewGuid(); var package = Guid.NewGuid();
        var header = DocumentStructureFactory.Header(context, new("EUR", "it", null, null, "Nota cliente", "Segreto testata"), actor, Now);
        var snapshot = DocumentSnapshotFactory.Item("BOS-F001", "Filtro Bosch", DocumentItemNature.GOOD, "BOS", "Bosch", "01", "02", Now);
        var quantity = DocumentQuantityResolver.Resolve("3", package, "BOX", baseUom, "L", "208", "1");
        Equal(624m, quantity.BaseQuantity);
        Equal(208m, quantity.ConversionFactor);
        Equal(-0.15m, DocumentQuantityResolver.Resolve("-0.3", package, "BOX", baseUom, "L", "1", "2").BaseQuantity);
        Equal(1m, DocumentQuantityResolver.Resolve("1", package, "BOX", baseUom, "L", "9999999999999999.000000000001", "9999999999999999.000000000001").BaseQuantity);
        Reject("document_quantity_precision", () => DocumentQuantityResolver.Resolve("0.00000001", package, "BOX", baseUom, "L", "1", "2"));
        Reject("document_quantity_precision", () => DocumentQuantityResolver.Resolve("1", package, "BOX", baseUom, "L", "1", "3"));
        Reject("document_quantity_precision", () => DocumentQuantityResolver.Resolve("999999999999.99999999", package, "BOX", baseUom, "L", "2", "1"));
        Reject("document_invalid_field", () => DocumentQuantityResolver.Resolve("1e2", package, "BOX", baseUom, "L", "1", "1"));
        Equal(15m, new UnitPrice(15m, "EUR", 100m, baseUom).Amount);
        Equal(-1.000001m, new Money(-1.000001m, "EUR").Amount);
        Reject("document_invalid_field", () => new Money(1.0000001m, "EUR"));
        Reject("document_invalid_field", () => new UnitPrice(1m, "EUR", 0m, baseUom));
        var line = DocumentLineFactory.Item(header.Identity.DocumentId, 20, item, snapshot, quantity, "5801234567", "Filtro equivalente", "Guarnizione inclusa", "Segreto riga", Now);
        var publicText = DocumentLineFactory.Text(header.Identity.DocumentId, 30, DocumentTextVisibility.PUBLIC, "Testo pubblico", Now);
        var internalText = DocumentLineFactory.Text(header.Identity.DocumentId, 10, DocumentTextVisibility.INTERNAL, "Segreto autonomo", Now);
        var partySnapshot = DocumentSnapshotFactory.Party("C01", "Azienda", null, null, null, null, null, "private@example.invalid", null, Now);
        var party = new DocumentParty(Guid.NewGuid(), DocumentPartyRole.ISSUER, DocumentPartySourceType.COMPANY, context.CompanyId, null, null, partySnapshot);
        var quote = new SalesQuotation(DocumentStructureFactory.Compose(header, [party], [line, internalText, publicText]), new DateOnly(2026, 12, 30));
        var stored = quote.Structure;
        Equal(10, stored.Lines[0].LineNumber);
        Equal(item, stored.Lines[1].ItemId);
        Equal("BOS-F001", stored.Lines[1].ItemSnapshot!.ItemCode);
        Equal("5801234567", stored.Lines[1].DisplayItemCode);
        Equal(Guid.Empty != header.Identity.DocumentId, true);
        Equal<Guid?>(null, header.Identity.NumberAllocationId);
        Equal<Guid?>(null, header.Identity.RegistrationAllocationId);
        Equal(1, header.Version);
        Equal(new DocumentLineReference(header.Reference, line.Id).Document.DocumentId, header.Identity.DocumentId);
        var publicJson = JsonSerializer.SerializeToElement(DocumentStructureMapper.Public(stored), DocumentStructureJson.Options);
        Equal(2, publicJson.GetProperty("lines").GetArrayLength());
        Equal("624", JsonSerializer.SerializeToElement(DocumentStructureMapper.Operational(stored), DocumentStructureJson.Options)
            .GetProperty("lines")[1].GetProperty("quantity").GetProperty("baseQuantity").GetString());
        Equal(false, publicJson.GetRawText().Contains("Segreto", StringComparison.Ordinal));
        Equal(false, publicJson.GetRawText().Contains("private@example", StringComparison.Ordinal));
        Equal(false, publicJson.GetProperty("lines")[0].TryGetProperty("lineNumber", out _));
        Equal(false, publicJson.GetProperty("lines")[0].TryGetProperty("itemSnapshot", out _));
        Equal(snapshot, DocumentStructureJson.ReadItem(DocumentStructureJson.WriteItem(snapshot)));
        Reject("document_snapshot_invalid", () => DocumentStructureJson.ReadItem(DocumentStructureJson.WriteItem(snapshot).Replace("\"schemaVersion\":1", "\"schemaVersion\":2")));
        Equal(partySnapshot, DocumentStructureJson.ReadParty(DocumentStructureJson.WriteParty(partySnapshot)));
        Reject("document_line_duplicate", () => DocumentStructureFactory.Compose(header, [party], [line, line with { Id = Guid.NewGuid() }]));
        Reject("document_line_invalid", () => DocumentStructureFactory.Compose(header, [], [internalText with { Quantity = quantity }]));
        Reject("document_party_source_invalid", () => DocumentStructureFactory.Compose(header, [party with { BusinessPartnerId = Guid.NewGuid() }], []));
        Reject("document_party_source_invalid", () => DocumentStructureFactory.Compose(header, [party with { CompanyId = Guid.NewGuid() }], []));
        Equal(2, header.NextRevision(1, actor, Now.AddSeconds(1)).Version);
        Reject("stale_version", () => header.NextRevision(2, actor, Now));
        Reject("document_version_exhausted", () => (header with { Version = int.MaxValue }).NextRevision(int.MaxValue, actor, Now));
        Console.WriteLine("Document Structure C# tests passed.");
    }

    private sealed record SalesQuotation(DocumentStructure Structure, DateOnly ValidUntil);

    private static void Equal<T>(T expected, T actual)
    {
        if (!EqualityComparer<T>.Default.Equals(expected, actual)) throw new Exception($"Expected {expected}; got {actual}.");
    }

    private static void Reject(string code, Action action)
    {
        try { action(); }
        catch (ApiException ex) when (ex.Code == code) { return; }
        throw new Exception($"Expected {code}.");
    }
}
