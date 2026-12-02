using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using static Enginia360.Modules.PricingManagement.PricingPermissions;

namespace Enginia360.Modules.PricingManagement;

internal static class PricingItemEndpoints
{
    public static void Map(RouteGroupBuilder api)
    {
        var routes = api.MapGroup("/price-lists/{listId:guid}/items");
        routes.MapGet("", Search);
        routes.MapGet("/options", Options);
        routes.MapGet("/audit", Audit);
        routes.MapGet("/{id:guid}", Get);
        routes.MapGet("/{id:guid}/at-date", AtDate);
        routes.MapGet("/{id:guid}/versions", Versions);
        routes.MapGet("/{id:guid}/versions/{vid:guid}", Version);
        routes.MapPost("", CreateItem);
        routes.MapDelete("/{id:guid}", RemoveItem);
        routes.MapPost("/{id:guid}/versions", CreateVersion);
        routes.MapPut("/{id:guid}/versions/{vid:guid}", (HttpContext ctx, AppDb db, Guid listId, Guid id, Guid vid, JsonElement body) =>
            Mutate(ctx, db, listId, id, vid, "update", ItemUpdate, body));
        routes.MapPut("/{id:guid}/versions/{vid:guid}/tiers", (HttpContext ctx, AppDb db, Guid listId, Guid id, Guid vid, JsonElement body) =>
            Mutate(ctx, db, listId, id, vid, "replace_tiers", ItemUpdate, body));
        foreach (var (action, permission) in new[] { ("publish", VersionPublish), ("close", VersionClose), ("cancel", VersionCancel), ("clone", ItemUpdate) })
            routes.MapPost($"/{{id:guid}}/versions/{{vid:guid}}/{action}", (HttpContext ctx, AppDb db, Guid listId, Guid id, Guid vid, JsonElement body) =>
                Mutate(ctx, db, listId, id, vid, action, permission, body));
    }

    private static async Task<(PriceList List, PricingItemStore Store, DateOnly Today)> Context(HttpContext ctx, AppDb db,
        Guid listId, string permission, bool write = false)
    {
        await Security.Authorize(ctx, permission);
        var access = await PricingAccess.Load(ctx, db);
        var list = await PricingEndpoints.Find(ctx, new(db, access.TenantId), listId, access.CompaniesFor(permission), share: write);
        if (write) Check.Require(list.status != nameof(PriceListStatus.ARCHIVED), 409, "pricing_archived");
        return (list, new(db, access.TenantId, listId), DateOnly.FromDateTime(DateTime.UtcNow));
    }

    private static async Task<IResult> Search(HttpContext ctx, AppDb db, Guid listId)
    {
        var (_, store, today) = await Context(ctx, db, listId, ItemRead);
        return Results.Ok(await store.Search(PricingItemInput.Query(ctx.Request.Query, today, "date", "search", "page", "pageSize")));
    }

    private static async Task<IResult> Options(HttpContext ctx, AppDb db, Guid listId, ItemPricingEligibilityReader catalog)
    {
        var (list, _, today) = await Context(ctx, db, listId, ItemCreate);
        var query = PricingItemInput.Query(ctx.Request.Query, today, "search", "page", "pageSize");
        return Results.Ok(await catalog.Search(list.tenant_id, list.company_id, Enum.Parse<PriceListDirection>(list.direction), query));
    }

    private static async Task<IResult> Audit(HttpContext ctx, AppDb db, Guid listId)
    {
        var (_, store, today) = await Context(ctx, db, listId, ItemRead);
        return Results.Ok(await store.AuditPage(PricingItemInput.Query(ctx.Request.Query, today, "page", "pageSize")));
    }

    private static async Task<IResult> Get(HttpContext ctx, AppDb db, Guid listId, Guid id)
    {
        var (_, store, today) = await Context(ctx, db, listId, ItemRead);
        return Results.Ok(await store.Item(id, PricingItemInput.Query(ctx.Request.Query, today, "date").Date));
    }

    private static async Task<IResult> AtDate(HttpContext ctx, AppDb db, Guid listId, Guid id)
    {
        var (_, store, today) = await Context(ctx, db, listId, ItemRead);
        await store.Find(id);
        return Results.Ok(new { version = await store.ApplicableVersion(id, PricingItemInput.Query(ctx.Request.Query, today, "date").Date) });
    }

    private static async Task<IResult> Versions(HttpContext ctx, AppDb db, Guid listId, Guid id)
    {
        var (_, store, today) = await Context(ctx, db, listId, ItemRead);
        await store.Find(id);
        return Results.Ok(new { items = await store.Versions(id, PricingItemInput.Query(ctx.Request.Query, today, "date").Date) });
    }

    private static async Task<IResult> Version(HttpContext ctx, AppDb db, Guid listId, Guid id, Guid vid)
    {
        var (_, store, today) = await Context(ctx, db, listId, ItemRead);
        await store.Find(id);
        return Results.Ok(await store.Version(id, vid, PricingItemInput.Query(ctx.Request.Query, today, "date").Date));
    }

    private static Guid Actor(HttpContext ctx) => Security.State(ctx).User.Id;
    private static string Location(HttpContext ctx, Guid listId, Guid id, Guid? versionId = null) =>
        $"/api/pricing/price-lists/{listId:D}/items/{id:D}" + (versionId is Guid vid ? $"/versions/{vid:D}" : "") + ctx.Request.QueryString;

    private static async Task<IResult> CreateItem(HttpContext ctx, AppDb db, Guid listId, JsonElement body, ItemPricingEligibilityReader catalog)
    {
        var (list, store, today) = await Context(ctx, db, listId, ItemCreate, true);
        var fields = PricingInput.Object(body, "item_id", "unit_of_measure_id", "initial_version");
        var article = PricingInput.Reference(fields, "item_id")!.Value;
        var unit = PricingInput.Reference(fields, "unit_of_measure_id")!.Value;
        var draft = fields.TryGetValue("initial_version", out var raw) ? PricingInput.Object(raw, PricingItemInput.DraftFields) : null;
        var period = draft is null ? (ValidityPeriod?)null : PricingItemInput.Period(draft);
        var tiers = draft is null ? [] : PricingItemInput.Tiers(draft);
        await RequireEligible(catalog, list, article, unit);
        var id = await store.Create(article, unit);
        Guid? versionId = null;
        if (period is ValidityPeriod initial)
        {
            versionId = await store.CreateVersion(id, initial);
            await store.ReplaceTiers(versionId.Value, tiers);
        }
        var item = await store.Item(id, today);
        var version = versionId is Guid vid ? await store.Version(id, vid, today) : (JsonElement?)null;
        var auditedVersion = versionId is Guid initialId ? await store.Version(id, initialId, today, audit: true) : (JsonElement?)null;
        await store.Audit(Security.State(ctx).User, id, item, "create", new { item, version = auditedVersion, after = item });
        return Results.Created(Location(ctx, listId, id), new { item, version });
    }

    private static async Task<IResult> RemoveItem(HttpContext ctx, AppDb db, Guid listId, Guid id)
    {
        var (_, store, today) = await Context(ctx, db, listId, ItemDelete, true);
        var expected = PricingItemInput.Query(ctx.Request.Query, today, "expectedVersion").ExpectedVersion!.Value;
        var root = await store.Find(id, true);
        Check.Require(expected == root.Version, 409, "stale_version");
        var before = await store.Item(id, today);
        var versions = await store.VersionSnapshots(id, today);
        await store.Remove(id);
        await store.Audit(Security.State(ctx).User, id, before, "delete", new { before, versions });
        return Results.NoContent();
    }

    private static async Task<IResult> CreateVersion(HttpContext ctx, AppDb db, Guid listId, Guid id, JsonElement body, ItemPricingEligibilityReader catalog)
    {
        var (list, store, today) = await Context(ctx, db, listId, ItemUpdate, true);
        var fields = PricingInput.Object(body, ["expectedVersion", .. PricingItemInput.DraftFields]);
        var period = PricingItemInput.Period(fields);
        var tiers = PricingItemInput.Tiers(fields);
        var root = await store.Find(id, true);
        PricingInput.RequireCurrent(PricingInput.Version(fields), root.Version);
        await RequireEligible(catalog, list, root.ItemId, root.UnitOfMeasureId);
        var vid = await store.CreateVersion(id, period);
        await store.ReplaceTiers(vid, tiers);
        return await Finish(ctx, store, listId, id, vid, today, "create_version", null, true);
    }

    private static Task RequireEligible(ItemPricingEligibilityReader catalog, PriceList list, Guid article, Guid unit) =>
        catalog.Require(list.tenant_id, list.company_id, Enum.Parse<PriceListDirection>(list.direction), article, unit);

    private static async Task<IResult> Mutate(HttpContext ctx, AppDb db, Guid listId, Guid id, Guid vid, string action, string permission, JsonElement body)
    {
        var (list, store, today) = await Context(ctx, db, listId, permission, true);
        string[] fieldsForAction = action switch
        {
            "update" => PricingItemInput.DraftFields, "replace_tiers" => ["tiers"], "close" => ["valid_to"],
            "clone" => ["valid_from", "valid_to"], _ => []
        };
        var fields = PricingInput.Object(body, ["expectedVersion", .. fieldsForAction]);
        var root = await store.Find(id, true);
        PricingInput.RequireCurrent(PricingInput.Version(fields), root.Version);
        var source = await store.LoadVersion(id, vid);
        var before = action == "clone" ? (JsonElement?)null : await store.Version(id, vid, today, audit: true);
        if (action is "publish" or "clone")
            await RequireEligible(ctx.RequestServices.GetRequiredService<ItemPricingEligibilityReader>(), list, root.ItemId, root.UnitOfMeasureId);
        switch (action)
        {
            case "update":
            case "replace_tiers":
                source.Status.RequireDraft();
                var tiers = PricingItemInput.Tiers(fields);
                if (action == "update") await store.UpdatePeriod(id, vid, PricingItemInput.Period(fields));
                await store.ReplaceTiers(vid, tiers);
                break;
            case "publish":
                source.Status.RequireDraft();
                await store.Publish(id, source, Actor(ctx));
                break;
            case "close":
                await store.UpdatePeriod(id, vid, source.Status.Close(source.Period, PricingItemInput.Date(fields, "valid_to")!.Value, today));
                break;
            case "cancel":
                source.Status.RequireCancellable(source.Period, today);
                await store.Cancel(id, vid);
                break;
            case "clone":
                vid = await store.Clone(id, vid, PricingItemInput.Period(fields));
                break;
            default: throw new InvalidOperationException("Azione Pricing non mappata.");
        }
        return await Finish(ctx, store, listId, id, vid, today, action, before, action == "clone");
    }

    private static async Task<IResult> Finish(HttpContext ctx, PricingItemStore store, Guid listId, Guid id, Guid vid,
        DateOnly today, string action, JsonElement? before, bool created)
    {
        await store.Touch(id);
        var item = await store.Item(id, today);
        var version = await store.Version(id, vid, today);
        var after = await store.Version(id, vid, today, audit: true);
        await store.Audit(Security.State(ctx).User, id, item, action, new { before, after, item_version = item.GetProperty("version") });
        var response = new { item, version };
        return created ? Results.Created(Location(ctx, listId, id, vid), response) : Results.Ok(response);
    }
}
