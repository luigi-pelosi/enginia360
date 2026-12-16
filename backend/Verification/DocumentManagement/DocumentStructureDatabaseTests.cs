using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.AccessControl;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Modules.DocumentManagement.Presentation;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using Microsoft.EntityFrameworkCore;

namespace Enginia360.Verification.DocumentManagement;

public static partial class DocumentStructureSelfTests
{
    public static async Task RunDatabase(IServiceProvider services)
    {
        if (Environment.GetEnvironmentVariable("DOCUMENT_DB_TESTS") != "true")
            throw new InvalidOperationException("DOCUMENT_DB_TESTS=true requires an isolated disposable database.");
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AppDb>();
        await using var tx = await db.Database.BeginTransactionAsync();
        var tenant = Guid.NewGuid(); var foreign = Guid.NewGuid(); var company = Guid.NewGuid(); var other = Guid.NewGuid(); var foreignCompany = Guid.NewGuid();
        var sales = Guid.NewGuid(); var actor = Guid.NewGuid(); var role = Guid.NewGuid(); var wrongRole = Guid.NewGuid();
        var item = Guid.NewGuid(); var package = Guid.NewGuid(); var firstPartner = Guid.NewGuid(); var secondPartner = Guid.NewGuid();
        var foreignPartner = Guid.NewGuid(); var billing = Guid.NewGuid(); var shipping = Guid.NewGuid(); var foreignAddress = Guid.NewGuid();
        var type = (Guid)(await db.Scalar("SELECT id FROM document.document_types WHERE code='SALES_QUOTATION'"))!;
        await db.Execute("""
            INSERT INTO foundation.tenant(id,code,name) VALUES (@t,@tenantCode,'Documento prova'),(@foreign,@foreignCode,'Terzo');
            INSERT INTO foundation.company(id,tenant_id,name) VALUES (@company,@t,'Emittente'),(@other,@t,'Non concessa'),(@foreignCompany,@foreign,'Terza');
            INSERT INTO foundation.sales_organization(id,tenant_id,company_id,name,code) VALUES (@sales,@t,@company,'Vendita','IT');
            INSERT INTO foundation."user"(id,tenant_id,username,email,first_name,last_name,password_hash,must_change_password)
                VALUES (@actor,@t,'structure-fixture','structure@example.invalid','C#','Fixture','not-a-login-hash',false);
            INSERT INTO foundation.role(id,tenant_id,name) VALUES (@role,@t,'Anteprima'),(@wrongRole,@t,'Altro ruolo');
            INSERT INTO foundation.user_role(tenant_id,user_id,role_id) VALUES (@t,@actor,@role),(@t,@actor,@wrongRole);
            INSERT INTO foundation.role_company(tenant_id,role_id,company_id) VALUES (@t,@role,@company),(@t,@wrongRole,@other);
            INSERT INTO document.company_document_settings(tenant_id,company_id,document_type_id,numbering_trigger)
                VALUES (@t,@company,@type,'ON_ISSUE');
            INSERT INTO masterdata.business_partner(id,tenant_id,kind,status,code,legal_name) VALUES
                (@bp,@t,'ORGANIZATION','ACTIVE','CLIENTE','Cliente storico'),
                (@otherBp,@t,'ORGANIZATION','ACTIVE','ALTRO','Altro soggetto'),
                (@foreignBp,@foreign,'ORGANIZATION','ACTIVE','SEGRETO','Terzo soggetto');
            INSERT INTO masterdata.business_partner_address(id,tenant_id,business_partner_id,label,street,street_number,postal_code,city,country_code)
                VALUES (@billing,@t,@bp,'Fatturazione','Via Roma','1','20100','Milano','IT'),
                (@shipping,@t,@bp,'Consegna','Via Torino','2','10100','Torino','IT'),
                (@foreignAddress,@foreign,@foreignBp,'Terza','Via Verdi','3','00100','Roma','IT');
            INSERT INTO masterdata.business_partner_contact_channel(tenant_id,business_partner_id,channel_type,value,is_primary)
                VALUES (@t,@bp,'EMAIL','private@example.invalid',true);
            SELECT masterdata.seed_catalog(@t);
            INSERT INTO masterdata.catalog_unit_of_measure(id,tenant_id,code,name,dimension,conversion_scope,decimal_places)
                VALUES (@package,@t,'BOX','Fusto','VOLUME','ITEM',3);
            INSERT INTO masterdata.catalog_category(tenant_id,name) VALUES (@t,'Categoria');
            INSERT INTO masterdata.catalog_brand(tenant_id,code,name) VALUES (@t,'BR','Marchio');
            INSERT INTO masterdata.catalog_item(id,tenant_id,code,name,item_type_id,base_uom_id,category_id,brand_id,commercial_category_code,commercial_family_code)
                SELECT @item,@t,'OLIO','Olio storico',it.id,u.id,c.id,b.id,'007','A' FROM masterdata.catalog_item_type it
                JOIN masterdata.catalog_unit_of_measure u ON u.tenant_id=it.tenant_id AND u.code='L'
                JOIN masterdata.catalog_category c ON c.tenant_id=it.tenant_id
                JOIN masterdata.catalog_brand b ON b.tenant_id=it.tenant_id
                WHERE it.tenant_id=@t AND it.kind='GOOD';
            INSERT INTO masterdata.catalog_item_unit(tenant_id,item_id,uom_id,conversion_numerator,conversion_denominator)
                VALUES (@t,@item,@package,208,1);
            """, ("t", tenant), ("foreign", foreign), ("tenantCode", tenant.ToString("N")), ("foreignCode", foreign.ToString("N")),
            ("company", company), ("other", other), ("foreignCompany", foreignCompany), ("sales", sales), ("actor", actor), ("role", role),
            ("wrongRole", wrongRole), ("type", type), ("bp", firstPartner), ("otherBp", secondPartner), ("foreignBp", foreignPartner),
            ("billing", billing), ("shipping", shipping), ("foreignAddress", foreignAddress), ("package", package), ("item", item));
        await PermissionCatalog.Seed(db, tenant);
        await db.Execute("""
            INSERT INTO foundation.role_permission(tenant_id,role_id,permission_id)
                SELECT @t,@role,id FROM foundation.permission WHERE tenant_id=@t AND code='document-structure.preview'
                UNION ALL SELECT @t,@other,id FROM foundation.permission WHERE tenant_id=@t AND code='document-simulation.simulate';
            """, ("t", tenant), ("role", role), ("other", wrongRole));
        var context = new DocumentContext(tenant, company, type, sales, null, null, new(2026, 12, 4));
        var values = new DocumentHeaderInput("EUR", "it", null, null, "Nota cliente", "Nota riservata");
        DocumentPartyInput[] parties = [new(DocumentPartyRole.ISSUER, DocumentPartySourceType.COMPANY, null, null),
            new(DocumentPartyRole.BILL_TO, DocumentPartySourceType.BUSINESS_PARTNER, firstPartner, billing),
            new(DocumentPartyRole.SHIP_TO, DocumentPartySourceType.BUSINESS_PARTNER, firstPartner, shipping),
            new(DocumentPartyRole.SOLD_TO, DocumentPartySourceType.BUSINESS_PARTNER, firstPartner, null),
            new(DocumentPartyRole.PAYER, DocumentPartySourceType.BUSINESS_PARTNER, firstPartner, null)];
        DocumentLineInput[] lines = [new(DocumentLineType.ITEM, null, item, package, "3", "OE-0001", null, "Nota pubblica", "Nota interna"),
            new(DocumentLineType.TEXT, DocumentTextVisibility.INTERNAL, null, null, null, null, "Testo interno", null, null),
            new(DocumentLineType.TEXT, DocumentTextVisibility.PUBLIC, null, null, null, null, "Testo cliente", null, null)];

        var identity = (await Security.Load(db, actor))!;
        var request = new DefaultHttpContext { RequestServices = scope.ServiceProvider };
        request.Items["identity"] = identity;
        var companyList = Value(await DocumentStructureEndpoints.Companies(request, db));
        Equal(1L, companyList.GetProperty("total").GetInt64());
        Equal(company, companyList.GetProperty("items")[0].GetProperty("id").GetGuid());
        foreach (var query in new[] { $"?kind=items&companyId={other}", $"?kind=items&companyId={foreignCompany}", $"?kind=items&companyId={company}&tenantId={foreign}" })
        {
            request.Request.QueryString = new(query);
            await RejectAsync("forbidden", () => DocumentStructureEndpoints.Options(request, db));
        }
        request.Request.QueryString = new($"?kind=items&companyId={company}&q=olio&page=2&pageSize=1");
        var emptyPage = Value(await DocumentStructureEndpoints.Options(request, db));
        Equal(1L, emptyPage.GetProperty("total").GetInt64());
        Equal(0, emptyPage.GetProperty("items").GetArrayLength());
        request.Request.QueryString = new($"?kind=item-uoms&companyId={company}&itemId={item}");
        Equal(2, Value(await DocumentStructureEndpoints.Options(request, db)).GetProperty("items").GetArrayLength());
        request.Request.QueryString = new($"?kind=partner-addresses&companyId={company}&businessPartnerId={foreignPartner}");
        Equal(0L, Value(await DocumentStructureEndpoints.Options(request, db)).GetProperty("total").GetInt64());
        request.Request.QueryString = new($"?kind=currencies&companyId={company}&q=EUR");
        Equal(true, Value(await DocumentStructureEndpoints.Options(request, db)).GetProperty("items").EnumerateArray()
            .Any(option => option.GetProperty("id").GetString() == "EUR"));
        request.Request.QueryString = new($"?kind=sites&companyId={company}");
        Equal(0L, Value(await DocumentStructureEndpoints.Options(request, db)).GetProperty("total").GetInt64());
        request.Request.QueryString = new($"?kind=sales-organizations&companyId={company}");
        Equal(sales, Value(await DocumentStructureEndpoints.Options(request, db)).GetProperty("items")[0].GetProperty("id").GetGuid());
        request.Request.QueryString = new($"?kind=types&companyId={company}&q=SALES_QUOTATION");
        Equal("SALES", Value(await DocumentStructureEndpoints.Options(request, db)).GetProperty("items")[0].GetProperty("commercialContextType").GetString());

        request.Request.QueryString = new($"?companyId={company}");
        var body = JsonSerializer.SerializeToElement(new
        {
            documentTypeId = type, documentDate = "2026-12-04", salesOrganizationId = sales, currencyCode = "EUR", view = "PUBLIC",
            internalNotes = "Nota testata segreta", parties = parties.Select(party => new
            {
                role = party.Role.ToString(), sourceType = party.SourceType.ToString(), businessPartnerId = party.PartnerId, sourceAddressId = party.AddressId
            }),
            lines = new object[] { new { lineType = "TEXT", textVisibility = "INTERNAL", description = "Riga segreta" },
                new { lineType = "ITEM", itemId = item, uomId = package, quantity = "3", displayItemCode = "OE-0001", internalNotes = "Nota riga segreta" } }
        });
        var preview = Value(await DocumentStructureEndpoints.Preview(request, db, body));
        Equal("OE-0001", preview.GetProperty("lines")[0].GetProperty("displayItemCode").GetString());
        Equal(false, preview.GetRawText().Contains("segreta", StringComparison.Ordinal));
        Equal(false, preview.GetRawText().Contains(item.ToString(), StringComparison.Ordinal));
        await RejectAsync("document_party_address_ineligible", () => DocumentStructurePreview.Build(db, context, actor, Now,
            values, [parties[0], parties[1] with { AddressId = foreignAddress }, ..parties[2..]], lines));
        await RejectAsync("document_party_address_ineligible", () => DocumentStructurePreview.Build(db, context, actor, Now,
            values, [parties[0], parties[1] with { PartnerId = secondPartner }, ..parties[2..]], lines));
        await RejectAsync("document_party_partner_ineligible", () => DocumentStructurePreview.Build(db, context, actor, Now,
            values, [parties[0], parties[1] with { PartnerId = foreignPartner }, ..parties[2..]], lines));

        await RequirePartnerRoles(db, context, actor, values, parties);

        var structure = await DocumentStructurePreview.Build(db, context, actor, Now, values, parties, lines);
        var quote = new SalesQuotation(structure, context.DocumentDate.AddDays(15));
        Equal("Emittente", structure.Parties[0].Snapshot.LegalName);
        Equal("Via Roma 1", structure.Parties[1].Snapshot.Address!.AddressLine1);
        Equal("Via Torino 2", structure.Parties[2].Snapshot.Address!.AddressLine1);
        Equal("007", structure.Lines[0].ItemSnapshot!.CommercialCategoryCode);
        Equal(624m, structure.Lines[0].Quantity!.BaseQuantity);
        Equal("Olio storico", structure.Lines[0].Description);
        Equal(0L, (long)(await db.Scalar("SELECT count(*) FROM document.document_number_sequences WHERE tenant_id=@t", ("t", tenant)))!);
        Equal(0L, (long)(await db.Scalar("SELECT count(*) FROM document.document_number_allocations WHERE tenant_id=@t", ("t", tenant)))!);

        // Modello persistito solo nella fixture: identità/validità, revisione e componenti JSON riusabili.
        await db.Execute("""
            CREATE TEMP TABLE quote_demo(id uuid PRIMARY KEY, version integer, valid_until date, item jsonb, party jsonb) ON COMMIT DROP;
            INSERT INTO quote_demo VALUES (@id,1,@validUntil,@item::jsonb,@party::jsonb);
            UPDATE masterdata.catalog_item SET name='Olio aggiornato' WHERE id=@itemId AND tenant_id=@t;
            UPDATE masterdata.catalog_item_unit SET conversion_numerator=209 WHERE item_id=@itemId AND uom_id=@package AND tenant_id=@t;
            UPDATE masterdata.business_partner SET legal_name='Cliente aggiornato' WHERE id=@bp AND tenant_id=@t;
            """, ("id", quote.Structure.Header.Identity.DocumentId), ("validUntil", quote.ValidUntil), ("t", tenant),
            ("item", DocumentStructureJson.WriteItem(quote.Structure.Lines[0].ItemSnapshot!)),
            ("party", DocumentStructureJson.WriteParty(quote.Structure.Parties[1].Snapshot)), ("itemId", item), ("package", package), ("bp", firstPartner));
        var fresh = await DocumentStructurePreview.Build(db, context, actor, Now.AddMinutes(1), values, parties, lines);
        Equal("Olio aggiornato", fresh.Lines[0].ItemSnapshot!.Description);
        Equal("Cliente aggiornato", fresh.Parties[1].Snapshot.LegalName);
        Equal(627m, fresh.Lines[0].Quantity!.BaseQuantity);
        Equal(624m, quote.Structure.Lines[0].Quantity!.BaseQuantity);
        Equal("Olio storico", DocumentStructureJson.ReadItem((string)(await db.Scalar("SELECT item::text FROM quote_demo"))!).Description);
        Equal("Cliente storico", DocumentStructureJson.ReadParty((string)(await db.Scalar("SELECT party::text FROM quote_demo"))!).LegalName);
        var next = quote.Structure.Header.NextRevision(1, actor, Now.AddSeconds(1));
        Equal(1, await db.Execute("UPDATE quote_demo SET version=@next WHERE id=@id AND version=@previous",
            ("next", next.Version), ("id", next.Identity.DocumentId), ("previous", 1)));
        Equal(0, await db.Execute("UPDATE quote_demo SET version=3 WHERE id=@id AND version=1", ("id", next.Identity.DocumentId)));
        Equal(2, (int)(await db.Scalar("SELECT version FROM quote_demo"))!);

        await db.Execute("DELETE FROM foundation.role_permission WHERE tenant_id=@t AND role_id=@role", ("t", tenant), ("role", role));
        request.Items["identity"] = await Security.Load(db, actor);
        await RejectAsync("forbidden", () => DocumentStructureEndpoints.Preview(request, db, body));
        await tx.RollbackAsync();
        Console.WriteLine("Document Structure C# PostgreSQL tests passed.");
    }

    private static async Task RequirePartnerRoles(AppDb db, DocumentContext sales, Guid actor, DocumentHeaderInput header,
        DocumentPartyInput[] parties)
    {
        async Task<Guid> TypeId(string code) => (Guid)(await db.Scalar(
            "SELECT id FROM document.document_types WHERE code=@code", ("code", code)))!;
        var workshop = sales with { DocumentTypeId = await TypeId("WORKSHOP_ORDER") };
        var purchase = sales with { DocumentTypeId = await TypeId("PURCHASE_ORDER"), SalesOrganizationId = null, PurchasingOrganizationId = Guid.NewGuid() };
        var stock = sales with { DocumentTypeId = await TypeId("STOCK_TRANSFER"), SalesOrganizationId = null };
        await db.Execute("""
            INSERT INTO foundation.purchasing_organization(id,tenant_id,name) VALUES (@org,@t,'Acquisti');
            INSERT INTO foundation.purchasing_organization_company(tenant_id,purchasing_organization_id,company_id,site_scope)
                VALUES (@t,@org,@c,'all_sites');
            INSERT INTO document.company_document_settings(tenant_id,company_id,document_type_id,numbering_trigger,customization)
                VALUES (@t,@c,@workshop,'ON_ISSUE','{"requiredPartyRoles":[]}'),
                       (@t,@c,@purchase,'ON_ISSUE','{}'),(@t,@c,@stock,'ON_ISSUE','{}');
            """, ("org", purchase.PurchasingOrganizationId), ("t", sales.OrganizationId), ("c", sales.CompanyId),
            ("workshop", workshop.DocumentTypeId), ("purchase", purchase.DocumentTypeId), ("stock", stock.DocumentTypeId));

        var missed = new List<string>();
        Task<DocumentStructure> Preview(DocumentContext context, DocumentPartyInput[] input, DocumentDomain? domain) =>
            DocumentStructurePreview.Build(db, context, actor, Now, header, input, [], domain);
        async Task ExpectMissing(DocumentContext context, DocumentPartyInput[] input, DocumentDomain? domain, string field)
        {
            try { await Preview(context, input, domain); }
            catch (ApiException ex) when (ex.Status == 400 && ex.Code == "document_customization_required" && ex.Field == field) { return; }
            missed.Add($"{domain?.ToString() ?? "generic"}/{context.DocumentTypeId}: preview accepted without {field}.");
        }
        Task RequireFixed(DocumentContext context, DocumentPartyInput[] input, DocumentDomain? domain, DocumentPartyRole role) =>
            ExpectMissing(context, input.Where(party => party.Role != role).ToArray(), domain, $"requiredPartyRoles.{role}");

        Equal(5, (await Preview(sales, parties, DocumentDomain.SALES)).Parties.Count);
        foreach (var role in new[] { DocumentPartyRole.ISSUER, DocumentPartyRole.SOLD_TO, DocumentPartyRole.SHIP_TO, DocumentPartyRole.BILL_TO, DocumentPartyRole.PAYER })
            await RequireFixed(sales, parties, DocumentDomain.SALES, role);
        await RequireFixed(sales, parties, null, DocumentPartyRole.SOLD_TO);
        Equal(5, (await Preview(workshop, parties, DocumentDomain.SALES)).Parties.Count);
        await RequireFixed(workshop, parties, DocumentDomain.SALES, DocumentPartyRole.PAYER);

        var supplier = parties[1] with { Role = DocumentPartyRole.SUPPLIER };
        DocumentPartyInput[] purchaseRoles = [parties[0], supplier];
        Equal(2, (await Preview(purchase, purchaseRoles, DocumentDomain.PURCHASE)).Parties.Count);
        await RequireFixed(purchase, purchaseRoles, DocumentDomain.PURCHASE, DocumentPartyRole.ISSUER);
        await RequireFixed(purchase, purchaseRoles, DocumentDomain.PURCHASE, DocumentPartyRole.SUPPLIER);
        Equal(0, (await Preview(stock, [], null)).Parties.Count);

        await db.Execute("""
            UPDATE document.company_document_settings SET customization='{"requiredPartyRoles":["ISSUER","SOLD_TO"]}'
            WHERE tenant_id=@t AND company_id=@c AND document_type_id=@sales;
            UPDATE document.company_document_settings SET customization='{"requiredPartyRoles":["ISSUER"]}'
            WHERE tenant_id=@t AND company_id=@c AND document_type_id=@stock;
            """, ("t", sales.OrganizationId), ("c", sales.CompanyId), ("sales", sales.DocumentTypeId), ("stock", stock.DocumentTypeId));
        await ExpectMissing(sales, parties[1..], null, "parties"); // Compatibilità con un vecchio flag incluso nel profilo.
        await ExpectMissing(sales, parties.Where(party => party.Role != DocumentPartyRole.SOLD_TO).ToArray(), null, "parties");
        await RequireFixed(sales, parties, null, DocumentPartyRole.PAYER); // La configurazione non sostituisce le regole fisse.
        Equal(5, (await Preview(sales, parties, null)).Parties.Count);
        await ExpectMissing(stock, [], null, "parties");
        Equal(DocumentPartyRole.ISSUER, (await Preview(stock, [parties[0]], null)).Parties.Single().Role);

        if (missed.Count != 0) throw new Exception(string.Join(Environment.NewLine, missed));
        Console.WriteLine("Document partner role invariants passed (sales, workshop, purchase, none, configured roles).");
    }

    private static JsonElement Value(IResult result) => JsonSerializer.SerializeToElement(((IValueHttpResult)result).Value, DocumentStructureJson.Options);

    private static async Task RejectAsync(string code, Func<Task> command)
    {
        try { await command(); }
        catch (ApiException ex) when (ex.Code == code) { return; }
        throw new Exception($"Expected {code}.");
    }
}
