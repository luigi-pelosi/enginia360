using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using Microsoft.AspNetCore.Authorization;
using static Enginia360.Modules.PricingManagement.PricingPermissions;

namespace Enginia360.Modules.PricingManagement;

internal static class PricingEndpoints
{
    private static readonly string[] DetailKeys = ["code", "name", "description", "direction", "currency_code", "price_basis"];

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/pricing");
        api.MapGet("/lookups", Lookups);
        api.MapGet("/price-lists", Search);
        api.MapGet("/price-lists/{id:guid}", Get);
        api.MapPost("/price-lists", CreateList);
        api.MapPut("/price-lists/{id:guid}", UpdateList);
        foreach (var (action, permission) in new[] { ("activate", Activate), ("deactivate", Deactivate), ("archive", Archive) })
            api.MapPost($"/price-lists/{{id:guid}}/{action}", (HttpContext ctx, AppDb db, Guid id, JsonElement body) =>
                ChangeStatus(ctx, db, id, action, permission, body));
        api.MapGet("/companies/{companyId:guid}/settings", GetSettings);
        api.MapPut("/companies/{companyId:guid}/settings", UpdateSettings);
        api.MapGet("/companies/{companyId:guid}/default-options", DefaultOptions);
        PricingItemEndpoints.Map(api);
        PricingPolicyEndpoints.Map(api);
        PricingAssignmentEndpoints.Map(api);
        Determination.PricingDeterminationEndpoints.Map(api);
        Calculation.PricingCalculationEndpoints.Map(api);
    }

    private static async Task<IResult> Lookups(HttpContext ctx, AppDb db)
    {
        var access = await PricingAccess.Load(ctx, db);
        Check.Require(access.Companies.Count > 0 || All.Any(code => AccessControl.PermissionCatalog.Grants(Security.State(ctx), code)), 403, "forbidden");
        var store = new PricingStore(db, access.TenantId);
        return Results.Ok(new { companies = access.Companies, currencies = access.Companies.Count == 0 ? [] : await store.Currencies() });
    }

    private static async Task<IResult> Search(HttpContext ctx, AppDb db)
    {
        await AuthorizeListIdentity(ctx);
        var query = PricingInput.Query(ctx.Request.Query, false);
        var access = await PricingAccess.Load(ctx, db);
        var companies = access.CompaniesFor(Read, ItemRead);
        if (query.CompanyId is Guid company)
        {
            access.Require(company, Read, ItemRead);
            companies = [company];
        }
        return Results.Ok(await new PricingStore(db, access.TenantId).Search(companies, query));
    }

    private static async Task AuthorizeListIdentity(HttpContext ctx)
    {
        var authorization = ctx.RequestServices.GetRequiredService<IAuthorizationService>();
        if (!(await authorization.AuthorizeAsync(ctx.User, ctx, Read)).Succeeded)
            await Security.Authorize(ctx, ItemRead);
    }

    internal static async Task<PriceList> Find(HttpContext ctx, PricingStore store, Guid id, Guid[] companies, bool locked = false, bool share = false)
    {
        if (await store.Find(id, companies, locked, share) is { } row) return row;
        // Per un utente tenant, rifiutare allo stesso modo UUID inesistenti e fuori ambito.
        throw Security.State(ctx).User.TenantId is null ? new ApiException(404, "not_found") : new ApiException(403, "forbidden");
    }

    private static async Task<IResult> Get(HttpContext ctx, AppDb db, Guid id)
    {
        await AuthorizeListIdentity(ctx);
        var access = await PricingAccess.Load(ctx, db);
        return Results.Ok(await Find(ctx, new(db, access.TenantId), id, access.CompaniesFor(Read, ItemRead)));
    }

    private static async Task<IResult> CreateList(HttpContext ctx, AppDb db, JsonElement body)
    {
        await Security.Authorize(ctx, Create);
        var input = PricingInput.Object(body, [.. DetailKeys, "company_id"]);
        var company = PricingInput.Reference(input, "company_id")!.Value;
        var access = await PricingAccess.Load(ctx, db);
        access.Require(company, Create);
        var store = new PricingStore(db, access.TenantId);
        var values = PricingInput.Details(input, true);
        await store.ValidateCurrency(values.CurrencyCode);
        var after = await store.Save(company, values, null);
        await Audit(ctx, db, access.TenantId, "create", "pricing.price_lists", after.id, new { after });
        return Results.Created($"/api/pricing/price-lists/{after.id:D}{ctx.Request.QueryString}", after);
    }

    private static async Task<IResult> UpdateList(HttpContext ctx, AppDb db, Guid id, JsonElement body)
    {
        await Security.Authorize(ctx, Update);
        var access = await PricingAccess.Load(ctx, db);
        var store = new PricingStore(db, access.TenantId);
        var before = await Find(ctx, store, id, access.CompaniesFor(Update), true);
        var input = PricingInput.Object(body, [.. DetailKeys, "expectedVersion"]);
        PricingInput.RequireCurrent(PricingInput.Version(input), before.version);
        var values = PricingInput.Details(input, false);
        before.ValidateEdit(values);
        if (before.currency_code != values.CurrencyCode) await store.ValidateCurrency(values.CurrencyCode);
        var after = await store.Save(before.company_id, values, id);
        await Audit(ctx, db, access.TenantId, "update", "pricing.price_lists", id, new { before, after });
        return Results.Ok(after);
    }

    private static async Task<IResult> ChangeStatus(HttpContext ctx, AppDb db, Guid id, string action, string permission, JsonElement body)
    {
        await Security.Authorize(ctx, permission);
        var access = await PricingAccess.Load(ctx, db);
        var store = new PricingStore(db, access.TenantId);
        var before = await Find(ctx, store, id, access.CompaniesFor(permission), true);
        PricingInput.RequireCurrent(PricingInput.Version(PricingInput.Object(body, "expectedVersion")), before.version);
        var status = before.Transition(action, await store.Settings(before.company_id));
        var after = await store.SetStatus(before, status);
        await Audit(ctx, db, access.TenantId, action, "pricing.price_lists", id, new { before, after });
        return Results.Ok(after);
    }

    private static async Task<IResult> GetSettings(HttpContext ctx, AppDb db, Guid companyId)
    {
        await Security.Authorize(ctx, SettingsRead);
        var access = await PricingAccess.Load(ctx, db);
        access.Require(companyId, SettingsRead);
        return Results.Ok(await new PricingStore(db, access.TenantId).Settings(companyId));
    }

    private static async Task<IResult> UpdateSettings(HttpContext ctx, AppDb db, Guid companyId, JsonElement body)
    {
        await Security.Authorize(ctx, SettingsUpdate);
        var access = await PricingAccess.Load(ctx, db);
        access.Require(companyId, SettingsUpdate);
        const string saleField = "default_sale_price_list_id", purchaseField = "default_purchase_price_list_id";
        var input = PricingInput.Object(body, "expectedVersion", saleField, purchaseField);
        var sale = PricingInput.Reference(input, saleField, true);
        var purchase = PricingInput.Reference(input, purchaseField, true);
        var store = new PricingStore(db, access.TenantId);
        var before = await store.Settings(companyId);
        PricingInput.RequireCurrent(PricingInput.Version(input, 0), before.version);
        if (sale.HasValue) before.ValidateDefault(await store.Find(sale.Value, [companyId], true), PriceListDirection.SALE, saleField);
        if (purchase.HasValue) before.ValidateDefault(await store.Find(purchase.Value, [companyId], true), PriceListDirection.PURCHASE, purchaseField);
        var after = await store.SetSettings(companyId, sale, purchase, before.version);
        // Revision zero is an API read default, not an actual prior row.
        await Audit(ctx, db, access.TenantId, "update", "pricing.settings", companyId,
            new { before = before.version == 0 ? null : before, after });
        return Results.Ok(after);
    }

    private static async Task<IResult> DefaultOptions(HttpContext ctx, AppDb db, Guid companyId)
    {
        var access = await PricingAccess.Load(ctx, db);
        access.Require(companyId, SettingsRead, SettingsUpdate);
        var query = PricingInput.Query(ctx.Request.Query, true);
        return Results.Ok(await new PricingStore(db, access.TenantId).Search([companyId], query, true));
    }

    private static Task<int> Audit(HttpContext ctx, AppDb db, Guid tenant, string action, string resource, Guid id, object details) =>
        db.Audit(Security.State(ctx).User.Id, tenant, action, resource, id, details);
}
