using System.Globalization;
using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Modules.Organizations;
using Enginia360.Shared.Validation;
using static Enginia360.Modules.DocumentManagement.Presentation.DocumentPermissions;

namespace Enginia360.Modules.DocumentManagement.Presentation;

internal static class DocumentEndpoints
{
    private static readonly string[] ReadSections = [Types, Company, Sales, Purchasing, Series, Sequences, Allocations];
    private static readonly string[] WriteSections = [Company, Sales, Purchasing, Series];
    private static readonly string[] OptionKinds = ["types", "sites", "sales-organizations", "purchasing-organizations", "series", "company-settings", "currencies"];

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/document");
        DocumentStructureEndpoints.Map(api);
        api.MapGet("/companies", Companies);
        api.MapGet("/options", Options);
        api.MapPost("/simulate", Preview);
        api.MapPost("/format-preview", FormatPreview);
        foreach (var section in ReadSections)
            api.MapGet("/" + section, (HttpContext ctx, AppDb db) => Search(ctx, db, section));
        foreach (var section in WriteSections)
        {
            var path = "/" + section;
            api.MapGet(path + "/{id:guid}", (HttpContext ctx, AppDb db, Guid id) => Get(ctx, db, section, id));
            api.MapPost(path, (HttpContext ctx, AppDb db, JsonElement body) => Save(ctx, db, section, null, body));
            api.MapPut(path + "/{id:guid}", (HttpContext ctx, AppDb db, Guid id, JsonElement body) => Save(ctx, db, section, id, body));
            if (section != Company)
                api.MapDelete(path + "/{id:guid}", (HttpContext ctx, AppDb db, Guid id) => Delete(ctx, db, id, section));
        }
        api.MapPut("/document-series/{id:guid}/organizations", SetOrganizations);
    }

    private static async Task<IResult> Search(HttpContext ctx, AppDb db, string section)
    {
        string[] fields = section switch
        {
            Types => ["q", "status", "page", "pageSize"],
            Sequences or Allocations => ["q", "status", "page", "pageSize", "companyId", "seriesId"],
            _ => ["q", "status", "page", "pageSize", "companyId"]
        };
        var query = new DocumentQuery(ctx, fields);
        var access = await DocumentAccess.Load(ctx, db, section + ".read");
        var company = query.Id("companyId", required: section != Types);
        if (company is Guid selected) await access.RequireCompany(selected);
        return Results.Ok(await new DocumentAdminStore(db, access.Tenant).Search(section, company, query.Search, query.Active,
            query.Id("seriesId"), query.Page, query.PageSize));
    }

    private static async Task<IResult> Get(HttpContext ctx, AppDb db, string section, Guid id)
    {
        var query = new DocumentQuery(ctx, "companyId");
        var access = await DocumentAccess.Load(ctx, db, section + ".read");
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        return Results.Ok(await new DocumentAdminStore(db, access.Tenant).Get(section, company, id));
    }

    private static async Task<IResult> Companies(HttpContext ctx, AppDb db)
    {
        var query = new DocumentQuery(ctx, "section", "q", "status", "page", "pageSize");
        var section = Section(query);
        var access = await DocumentAccess.Load(ctx, db, For(section));
        return Results.Ok(await access.Companies(query.Search, query.Active, query.Page, query.PageSize));
    }

    private static async Task<IResult> Options(HttpContext ctx, AppDb db)
    {
        var query = new DocumentQuery(ctx, "section", "kind", "companyId", "q", "page", "pageSize", "documentTypeId", "siteId");
        var section = Section(query);
        var kind = query.Get("kind");
        if (kind == null || !OptionKinds.Contains(kind, StringComparer.Ordinal) || !AllowsOption(section, kind))
            throw DocumentInput.Invalid("kind");
        var access = await DocumentAccess.Load(ctx, db, For(section).Where(code => !code.EndsWith(".delete", StringComparison.Ordinal)).ToArray());
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        var type = query.Id("documentTypeId");
        var site = query.Id("siteId");
        if (kind is "sites" or "sales-organizations" or "purchasing-organizations")
        {
            var result = await DocumentOrganizationDirectory.Search(db, access.Tenant, company, kind, query.Search ?? "", query.Page, query.PageSize, site);
            return Results.Ok(result);
        }
        if (kind == "currencies")
            return Results.Ok(await new DocumentStructureDirectory(db, access.Tenant, company)
                .Options(kind, null, null, query.Search, query.Page, query.PageSize));
        return Results.Ok(await new DocumentAdminStore(db, access.Tenant).Options(section, kind, company, type, site, query.Search, query.Page, query.PageSize));
    }

    private static bool AllowsOption(string section, string kind) => section switch
    {
        Company => kind is "types" or "series" or "sites" or "currencies",
        Sales => kind is "company-settings" or "sales-organizations" or "series",
        Purchasing => kind is "company-settings" or "purchasing-organizations" or "series",
        Series or Simulation => kind is "types" or "sites" or "sales-organizations" or "purchasing-organizations" or "series",
        Sequences or Allocations => kind is "series",
        _ => false
    };

    private static string Section(DocumentQuery query) => query.Get("section") switch
    {
        Company => Company, Sales => Sales, Purchasing => Purchasing, Series => Series,
        Sequences => Sequences, Allocations => Allocations, Simulation => Simulation,
        _ => throw DocumentInput.Invalid("section")
    };

    private static async Task<IResult> Save(HttpContext ctx, AppDb db, string section, Guid? id, JsonElement body)
    {
        var create = id == null;
        var action = create ? "create" : "update";
        var access = await DocumentAccess.Load(ctx, db, section + "." + action);
        var query = new DocumentQuery(ctx, create ? [] : ["companyId"]);
        var fields = Fields(section);
        var input = new DocumentInput(body, create ? ["companyId", .. fields] : ["companyId", "expectedVersion", .. fields]);
        var company = create ? input.Id("companyId")!.Value : query.Id("companyId", required: true)!.Value;
        if (!create && input.Has("companyId")) RequireIdentity(input, "companyId", company);
        await access.RequireCompany(company);
        var store = new DocumentAdminStore(db, access.Tenant);
        JsonElement? before = create ? null : await store.Get(section, company, id!.Value, locked: true);
        var version = create ? 0 : RequireVersion(before!.Value, input.ExpectedVersion());
        var changes = await Prepare(db, access.Tenant, company, store, section, input, before);
        Guid saved;
        if (create)
            saved = await store.Insert(section, company, changes.Fields);
        else
        {
            saved = id!.Value;
            await store.Update(section, company, saved, version, changes.Fields);
        }
        if (changes.Organizations is { } organizations)
            await store.ReplaceOrganizations(company, changes.Type, saved, changes.Context, organizations);
        var after = await store.Get(section, company, saved);
        await Audit(db, access, section, action, saved, before, after);
        if (!create) return Results.Ok(after);
        var location = $"/api/document/{section}/{saved:D}?companyId={company:D}&tenantId={access.Tenant:D}";
        return Results.Created(location, after);
    }

    private static string[] Fields(string section) => section switch
    {
        Company => ["documentTypeId", "defaultSeriesId", "numberingTrigger", "allowManualNumbering", "internalRegistrationEnabled", "isActive", "customization"],
        Sales => ["companyDocumentSettingId", "salesOrganizationId", "defaultSeriesId", "isActive"],
        Purchasing => ["companyDocumentSettingId", "purchasingOrganizationId", "defaultSeriesId", "isActive"],
        Series => ["documentTypeId", "siteId", "code", "name", "numberFormat", "numberPadding", "resetPolicy", "startingNumber", "incrementBy", "validFrom", "validTo", "isActive", "organizationIds"],
        _ => throw new ArgumentOutOfRangeException(nameof(section))
    };

    private sealed record WriteFields(Guid Type, string Context, (string Name, object? Value)[] Fields, Guid[]? Organizations = null);

    private static async Task<WriteFields> Prepare(AppDb db, Guid tenant, Guid company, DocumentAdminStore store, string section, DocumentInput input, JsonElement? before)
    {
        var fields = new List<(string, object?)> { ("is_active", input.Boolean("isActive")) };
        var commercial = section is Sales or Purchasing;
        Guid type;
        Guid? organization = null;
        if (commercial)
        {
            var setting = Identity(input, before, "companyDocumentSettingId");
            var ownerField = section == Sales ? "salesOrganizationId" : "purchasingOrganizationId";
            organization = Identity(input, before, ownerField);
            type = await store.ParentType(company, setting);
            if (before == null)
            {
                var kind = section == Sales ? "sales-organizations" : "purchasing-organizations";
                if (!await DocumentOrganizationDirectory.IsEligible(db, tenant, company, kind, organization.Value))
                    throw DocumentInput.Invalid(ownerField);
                fields.Add(("company_document_setting_id", setting));
                fields.Add((section == Sales ? "sales_organization_id" : "purchasing_organization_id", organization.Value));
            }
        }
        else type = Identity(input, before, "documentTypeId");
        if (before == null) fields.Add(("document_type_id", type));
        var (context, mode) = await store.Type(type);
        if (commercial) Check.Require(context == (section == Sales ? "SALES" : "PURCHASE"), 400, "document_invalid_commercial_context");
        if (section != Series)
        {
            var defaultSeries = input.Id("defaultSeriesId", optional: true);
            if (defaultSeries is Guid candidate)
            {
                var defaultSite = await store.ValidateDefault(company, type, candidate, context, organization);
                if (section == Purchasing && defaultSite is Guid fixedSite && (before == null || NullableId(before.Value, "defaultSeriesId") != candidate))
                    Check.Require(await DocumentOrganizationDirectory.IsEligible(db, tenant, company, "purchasing-organizations", organization!.Value, fixedSite),
                        400, "document_invalid_default_series");
            }
            fields.Add(("default_series_id", defaultSeries));
            if (section == Company)
            {
                fields.Add(("numbering_trigger", input.Choice("numberingTrigger", true, "ON_CREATION", "ON_CONFIRMATION", "ON_ISSUE")));
                fields.Add(("allow_manual_numbering", input.Boolean("allowManualNumbering")));
                fields.Add(("internal_registration_enabled", input.Boolean("internalRegistrationEnabled")));
                if (input.Has("customization"))
                {
                    var customization = DocumentCustomization.Decode(input.Value("customization"));
                    await DocumentCustomizationStore.ValidateReferences(db, tenant, company, customization);
                    fields.Add(("customization", customization.Encode()));
                }
            }
            return new(type, context, fields.ToArray());
        }

        Check.Require(mode != "NONE", 400, "document_numbering_mode_invalid");
        var site = input.Id("siteId", optional: true);
        var siteChanged = before == null || NullableId(before.Value, "siteId") != site;
        if (siteChanged && site is Guid siteId && !await DocumentOrganizationDirectory.IsEligible(db, tenant, company, "sites", siteId))
            throw DocumentInput.Invalid("siteId");
        var format = ParseFormat(input);
        var end = input.Date("validTo", optional: true);
        var start = input.Date("validFrom", optional: true);
        if (start.HasValue && end.HasValue && start.Value > end.Value) throw DocumentInput.Invalid("validTo");
        // L'ISO esplicito mantiene date finite anche agli estremi del tipo DateOnly.
        fields.AddRange([("site_id", site), ("code", format.Code), ("name", input.Text("name", 150)), ("number_format", format.Format),
            ("number_padding", format.Padding), ("reset_policy", format.Reset), ("starting_number", format.Start),
            ("increment_by", (int)input.Number("incrementBy", 1, int.MaxValue)),
            ("valid_from", start?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)),
            ("valid_to", end?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture))]);
        var existing = CurrentOrganizations(before);
        var organizations = input.Has("organizationIds") ? input.Ids("organizationIds") : null;
        if (siteChanged || organizations != null)
            await ValidateOrganizations(db, tenant, company, context, site, organizations ?? existing, siteChanged ? [] : existing);
        if (organizations != null && before is JsonElement row)
            await store.EnsureCompatibleDefaults(row.GetProperty("id").GetGuid(), context, organizations);
        if (context == "PURCHASE" && siteChanged && site is Guid newSite && before is JsonElement previous)
            foreach (var owner in await store.PurchasingDefaults(previous.GetProperty("id").GetGuid()))
                Check.Require(await DocumentOrganizationDirectory.IsEligible(db, tenant, company, "purchasing-organizations", owner, newSite),
                    409, "document_series_default_in_use");
        return new(type, context, fields.ToArray(), organizations);
    }

    private static async Task ValidateOrganizations(AppDb db, Guid tenant, Guid company, string context, Guid? site, Guid[] ids, Guid[] existing)
    {
        if (ids.Length == 0) return;
        var kind = context switch
        {
            "SALES" => "sales-organizations", "PURCHASE" => "purchasing-organizations", _ => throw DocumentInput.Invalid("organizationIds")
        };
        foreach (var id in ids.Except(existing))
            if (!await DocumentOrganizationDirectory.IsEligible(db, tenant, company, kind, id, site))
                throw DocumentInput.Invalid("organizationIds");
    }

    private static Guid[] CurrentOrganizations(JsonElement? row) => row is JsonElement before
        ? before.GetProperty("organizationIds").EnumerateArray().Select(value => value.GetGuid()).ToArray() : [];
    private static Guid? NullableId(JsonElement row, string key) => row.GetProperty(key) is { ValueKind: JsonValueKind.String } value ? value.GetGuid() : null;
    private static Guid Identity(DocumentInput input, JsonElement? row, string key) => row is JsonElement before
        ? RequireIdentity(input, key, before.GetProperty(key).GetGuid()) : input.Id(key)!.Value;
    private static Guid RequireIdentity(DocumentInput input, string key, Guid id)
    {
        if (input.Has(key) && input.Id(key) != id) throw DocumentInput.Invalid(key);
        return id;
    }

    private static long RequireVersion(JsonElement row, long expected, bool increments = true)
    {
        var current = row.GetProperty("version").GetInt64();
        Check.Require(current == expected, 409, "stale_version");
        Check.Require(!increments || current < DocumentInput.MaxSafeInteger, 409, "version_exhausted");
        return current;
    }

    private static async Task<IResult> Delete(HttpContext ctx, AppDb db, Guid id, string section)
    {
        var access = await DocumentAccess.Load(ctx, db, section + ".delete");
        var query = new DocumentQuery(ctx, "companyId", "expectedVersion");
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        var store = new DocumentAdminStore(db, access.Tenant);
        var before = await store.Get(section, company, id, locked: true);
        await store.Delete(section, company, id, RequireVersion(before, query.ExpectedVersion, increments: false));
        await Audit(db, access, section, "delete", id, before, null);
        return Results.NoContent();
    }

    private static async Task<IResult> SetOrganizations(HttpContext ctx, AppDb db, Guid id, JsonElement body)
    {
        var access = await DocumentAccess.Load(ctx, db, Series + ".update");
        var query = new DocumentQuery(ctx, "companyId");
        var company = query.Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        var input = new DocumentInput(body, "expectedVersion", "organizationIds");
        var store = new DocumentAdminStore(db, access.Tenant);
        var before = await store.Get(Series, company, id, locked: true);
        var version = RequireVersion(before, input.ExpectedVersion());
        var type = before.GetProperty("documentTypeId").GetGuid();
        var (context, _) = await store.Type(type);
        var organizations = input.Ids("organizationIds");
        await ValidateOrganizations(db, access.Tenant, company, context, NullableId(before, "siteId"), organizations, CurrentOrganizations(before));
        await store.EnsureCompatibleDefaults(id, context, organizations);
        await store.Update(Series, company, id, version);
        await store.ReplaceOrganizations(company, type, id, context, organizations);
        var after = await store.Get(Series, company, id);
        await Audit(db, access, Series, "replace_organizations", id, before, after);
        return Results.Ok(after);
    }

    private static async Task<IResult> Preview(HttpContext ctx, AppDb db, JsonElement body)
    {
        var access = await DocumentAccess.Load(ctx, db, Simulate);
        var company = new DocumentQuery(ctx, "companyId").Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        var input = new DocumentInput(body, "documentTypeId", "salesOrganizationId", "purchasingOrganizationId", "siteId", "documentDate", "requestedSeriesId", "numberRole");
        var role = input.Choice("numberRole", false, "DOCUMENT_NUMBER", "INTERNAL_REGISTRATION");
        var context = new DocumentContext(access.Tenant, company, input.Id("documentTypeId")!.Value, input.Id("salesOrganizationId", true),
            input.Id("purchasingOrganizationId", true), input.Id("siteId", true), input.Date("documentDate")!.Value);
        return Results.Ok(await DocumentNumberingService.Preview(db, context, input.Id("requestedSeriesId", true), Enum.Parse<DocumentNumberRole>(role!)));
    }

    private static async Task<IResult> FormatPreview(HttpContext ctx, AppDb db, JsonElement body)
    {
        var access = await DocumentAccess.Load(ctx, db, Series + ".read", Series + ".create", Series + ".update");
        var company = new DocumentQuery(ctx, "companyId").Id("companyId", required: true)!.Value;
        await access.RequireCompany(company);
        var input = new DocumentInput(body, "numberFormat", "code", "resetPolicy", "numberPadding", "startingNumber", "documentDate");
        var values = ParseFormat(input);
        var formattedNumber = NumberFormat.Render(values.Format, values.Code, input.Date("documentDate")!.Value, values.Start, values.Padding);
        return Results.Ok(new { formattedNumber });
    }

    private sealed record FormatValues(string Code, string Format, string Reset, int Padding, long Start);
    private static FormatValues ParseFormat(DocumentInput input)
    {
        var value = new FormatValues(input.Text("code", 50)!, input.Text("numberFormat", 255)!,
            input.Choice("resetPolicy", false, "NEVER", "YEARLY", "MONTHLY")!, (int)input.Number("numberPadding", 1, 18),
            input.Number("startingNumber", 1, DocumentInput.MaxSafeInteger));
        NumberFormat.Validate(value.Format, value.Reset);
        // Il formato deve restare rappresentabile anche al limite del contatore.
        _ = NumberFormat.Render(value.Format, value.Code, new DateOnly(2000, 12, 31), DocumentInput.MaxSafeInteger, value.Padding);
        return value;
    }

    private static Task<int> Audit(AppDb db, DocumentAccess access, string section, string action, Guid id, JsonElement? before, JsonElement? after) =>
        db.Audit(access.Actor, access.Tenant, action, section, id, DocumentAudit.Details(before, after));
}
