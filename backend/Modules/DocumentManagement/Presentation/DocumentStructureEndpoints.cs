using System.Globalization;
using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.BusinessPartners;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Modules.Organizations;
using Enginia360.Shared.Validation;
using static Enginia360.Modules.DocumentManagement.Presentation.DocumentPermissions;

namespace Enginia360.Modules.DocumentManagement.Presentation;

internal static class DocumentStructureEndpoints
{
    public static void Map(RouteGroupBuilder api)
    {
        var structure = api.MapGroup("/structure");
        structure.MapGet("/companies", Companies);
        MapArea(structure, null);
        MapArea(structure.MapGroup("/sales"), DocumentDomain.SALES);
        MapArea(structure.MapGroup("/purchases"), DocumentDomain.PURCHASE);
    }

    private static void MapArea(RouteGroupBuilder area, DocumentDomain? domain)
    {
        area.MapGet("/options", (HttpContext ctx, AppDb db) => Options(ctx, db, domain));
        area.MapPost("/preview", (HttpContext ctx, AppDb db, JsonElement body) => Preview(ctx, db, body, domain));
        if (domain is DocumentDomain scope)
        {
            area.MapGet("/profile", (HttpContext ctx, AppDb db) => Profile(ctx, db, scope));
            area.MapGet("/party-summary", (HttpContext ctx, AppDb db) => PartySummary(ctx, db, scope));
        }
    }

    private static async Task<IResult> Profile(HttpContext ctx, AppDb db, DocumentDomain domain)
    {
        var access = await DocumentAccess.Load(ctx, db, StructurePreview);
        var query = new DocumentQuery(ctx, "companyId", "documentTypeId");
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        Check.Require(await DocumentOrganizationDirectory.IsCompanyEligible(db, access.Tenant, company), 403, "forbidden");
        var type = query.Id("documentTypeId", required: true)!.Value;
        if (await DocumentResolverStore.FindType(db, type, domain) is not { IsActive: true })
            throw new ApiException(400, "document_type_ineligible", "documentTypeId");
        return Results.Ok(await DocumentCustomizationStore.Profile(db, access.Tenant, company, type));
    }

    private static async Task<IResult> PartySummary(HttpContext ctx, AppDb db, DocumentDomain domain)
    {
        var access = await DocumentAccess.Load(ctx, db, StructurePreview);
        var query = new DocumentQuery(ctx, "companyId", "documentTypeId", "documentDate", "siteId", "businessPartnerId", "sourceAddressId");
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        Check.Require(await DocumentOrganizationDirectory.IsCompanyEligible(db, access.Tenant, company), 403, "forbidden");
        var type = query.Id("documentTypeId", required: true)!.Value;
        if (await DocumentResolverStore.FindType(db, type, domain) is not { IsActive: true })
            throw new ApiException(400, "document_type_ineligible", "documentTypeId");
        if (!DateOnly.TryParseExact(query.Get("documentDate"), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date))
            throw DocumentInput.Invalid("documentDate");
        var site = query.Id("siteId");
        if (site is Guid siteId && !await DocumentOrganizationDirectory.IsEligible(db, access.Tenant, company, "sites", siteId))
            throw new ApiException(400, "document_site_ineligible", "siteId");
        var partner = query.Id("businessPartnerId");
        var address = query.Id("sourceAddressId");
        if (partner == null && address != null) throw DocumentInput.Invalid("sourceAddressId");

        var directory = new DocumentStructureDirectory(db, access.Tenant, company);
        var now = DateTimeOffset.UtcNow;
        var snapshot = partner is Guid partnerId
            ? await directory.PartnerSnapshot(partnerId, address, now)
            : await directory.CompanySnapshot(site, date, now);
        return Results.Ok(new { snapshot.LegalName, snapshot.Code, snapshot.VatNumber, snapshot.TaxCode, snapshot.Address, snapshot.Email, snapshot.Phone });
    }

    internal static async Task<IResult> Companies(HttpContext ctx, AppDb db)
    {
        var access = await DocumentAccess.Load(ctx, db, StructurePreview);
        var query = new DocumentQuery(ctx, "q", "page", "pageSize");
        return Results.Ok(await access.Companies(query.Search, active: true, query.Page, query.PageSize));
    }

    internal static async Task<IResult> Options(HttpContext ctx, AppDb db, DocumentDomain? domain = null)
    {
        var access = await DocumentAccess.Load(ctx, db, StructurePreview);
        var scope = domain != null && ctx.Request.Query["kind"] == "business-partners"
            ? BusinessPartnerSearch.Scope.Address : BusinessPartnerSearch.Scope.None;
        var query = new DocumentQuery(ctx, ["kind", "companyId", "q", "page", "pageSize", "siteId", "documentTypeId",
            "itemId", "businessPartnerId", ..BusinessPartnerSearch.Fields(scope)]);
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        Check.Require(await DocumentOrganizationDirectory.IsCompanyEligible(db, access.Tenant, company), 403, "forbidden");
        var kind = query.Get("kind");
        var item = query.Id("itemId", required: kind == "item-uoms");
        var partner = query.Id("businessPartnerId", required: kind == "partner-addresses");
        var site = query.Id("siteId");
        var type = query.Id("documentTypeId", required: kind == "party-choices");
        if (kind == "party-choices")
        {
            if (domain is null) throw DocumentInput.Invalid("kind");
            if (await DocumentResolverStore.FindType(db, type!.Value, domain) is not { IsActive: true })
                throw new ApiException(400, "document_type_ineligible", "documentTypeId");
        }
        if ((domain == DocumentDomain.SALES && kind == "purchasing-organizations") ||
            (domain == DocumentDomain.PURCHASE && kind == "sales-organizations"))
            throw DocumentInput.Invalid("kind");
        if (kind is "sites" or "sales-organizations" or "purchasing-organizations")
            return Results.Ok(await DocumentOrganizationDirectory.Search(db, access.Tenant, company, kind, query.Search ?? "", query.Page,
                query.PageSize, kind == "purchasing-organizations" ? site : null));
        if (kind is not ("types" or "items" or "item-uoms" or "business-partners" or "partner-addresses" or "party-choices" or "currencies"))
            throw DocumentInput.Invalid("kind");
        var directory = new DocumentStructureDirectory(db, access.Tenant, company);
        var advanced = BusinessPartnerSearch.Parse(ctx.Request.Query, scope, "document_invalid_field");
        return Results.Ok(await directory.Options(kind, item, partner, query.Search, query.Page, query.PageSize, domain, advanced));
    }

    internal static async Task<IResult> Preview(HttpContext ctx, AppDb db, JsonElement body, DocumentDomain? domain = null)
    {
        var access = await DocumentAccess.Load(ctx, db, StructurePreview);
        var query = new DocumentQuery(ctx, "companyId");
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        var input = new DocumentInput(body, "documentTypeId", "documentDate", "salesOrganizationId", "purchasingOrganizationId", "siteId",
            "currencyCode", "languageCode", "externalReference", "externalDocumentNumber", "publicNotes", "internalNotes", "parties", "lines", "view");
        var context = new DocumentContext(access.Tenant, company, input.Id("documentTypeId")!.Value,
            input.Id("salesOrganizationId", true), input.Id("purchasingOrganizationId", true), input.Id("siteId", true), input.Date("documentDate")!.Value);
        var view = input.Choice("view", false, "OPERATIONAL", "PUBLIC");
        string? HeaderText(string field) => input.Text(field, DocumentCustomization.TextLimit(field), optional: true);
        var header = new DocumentHeaderInput(HeaderText("currencyCode"), HeaderText("languageCode"),
            HeaderText("externalReference"), HeaderText("externalDocumentNumber"), HeaderText("publicNotes"), HeaderText("internalNotes"));
        var parties = ReadRows(input.Array("parties", 30), "parties", ReadParty);
        var lines = ReadRows(input.Array("lines", 100), "lines", ReadLine);
        var document = await DocumentStructurePreview.Build(db, context, access.Actor, DateTimeOffset.UtcNow, header, parties, lines, domain);
        return Results.Json(view == "PUBLIC" ? DocumentStructureMapper.Public(document) : DocumentStructureMapper.Operational(document),
            DocumentStructureJson.Options);
    }

    private static T[] ReadRows<T>(JsonElement array, string name, Func<JsonElement, T> read)
    {
        var result = new T[array.GetArrayLength()];
        var index = 0;
        foreach (var row in array.EnumerateArray())
        {
            try { result[index] = read(row); }
            catch (ApiException ex) { throw DocumentStructurePreview.At(ex, name, index); }
            index++;
        }
        return result;
    }

    private static DocumentPartyInput ReadParty(JsonElement raw)
    {
        var input = new DocumentInput(raw, "role", "sourceType", "businessPartnerId", "sourceAddressId");
        var role = Enum.Parse<DocumentPartyRole>(input.Choice("role", false, Enum.GetNames<DocumentPartyRole>())!);
        var source = Enum.Parse<DocumentPartySourceType>(input.Choice("sourceType", false, Enum.GetNames<DocumentPartySourceType>())!);
        var partner = input.Id("businessPartnerId", optional: source == DocumentPartySourceType.COMPANY);
        var address = input.Id("sourceAddressId", optional: true);
        if (source == DocumentPartySourceType.COMPANY && (partner != null || address != null))
            throw DocumentInput.Invalid(partner != null ? "businessPartnerId" : "sourceAddressId");
        return new(role, source, partner, address);
    }

    private static DocumentLineInput ReadLine(JsonElement raw)
    {
        var input = new DocumentInput(raw, "lineType", "textVisibility", "itemId", "uomId", "quantity", "displayItemCode", "description", "publicNotes", "internalNotes");
        var kind = input.Choice("lineType", false, "ITEM", "TEXT");
        if (kind == "TEXT")
        {
            foreach (var field in new[] { "itemId", "uomId", "quantity", "displayItemCode", "publicNotes", "internalNotes" })
                if (input.Has(field)) throw DocumentInput.Invalid(field);
            var visibility = Enum.Parse<DocumentTextVisibility>(input.Choice("textVisibility", false, "PUBLIC", "INTERNAL")!);
            return new(DocumentLineType.TEXT, visibility, null, null, null, null, input.Text("description", 16_000), null, null);
        }
        if (input.Choice("textVisibility", true, "PUBLIC", "INTERNAL") != null) throw DocumentInput.Invalid("textVisibility");
        var quantity = input.RawString("quantity", 22);
        return new(DocumentLineType.ITEM, null, input.Id("itemId"), input.Id("uomId", true), quantity,
            input.OptionalText("displayItemCode", 100), input.OptionalText("description", 16_000), input.Text("publicNotes", 16_000, true),
            input.Text("internalNotes", 16_000, true));
    }
}
