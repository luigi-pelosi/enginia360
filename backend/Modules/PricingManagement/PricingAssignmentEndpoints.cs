using System.Globalization;
using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.BusinessPartners;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement;

internal static class PricingAssignmentEndpoints
{
    private static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow);

    public static void Map(RouteGroupBuilder api)
    {
        MapFamily(api, PricingAssignmentFamily.Lists);
        MapFamily(api, PricingAssignmentFamily.Policies);
    }

    private static void MapFamily(RouteGroupBuilder api, PricingAssignmentFamily family)
    {
        var root = api.MapGroup($"/{family.Route}");
        root.MapGet("", (HttpContext ctx, AppDb db) => Search(ctx, db, family));
        root.MapGet("/companies", (HttpContext ctx, AppDb db) => Companies(ctx, db, family));
        root.MapGet("/options", (HttpContext ctx, AppDb db) => Options(ctx, db, family));
        root.MapPost("", (HttpContext ctx, AppDb db, JsonElement body) => Save(ctx, db, family, null, body));
        var item = root.MapGroup("/{id:guid}");
        item.MapGet("", (HttpContext ctx, AppDb db, Guid id) => Get(ctx, db, family, id));
        item.MapGet("/audit", (HttpContext ctx, AppDb db, Guid id) => Audit(ctx, db, family, id));
        item.MapPut("", (HttpContext ctx, AppDb db, Guid id, JsonElement body) => Save(ctx, db, family, id, body));
        item.MapDelete("", (HttpContext ctx, AppDb db, Guid id) => Delete(ctx, db, family, id));
        foreach (var action in new[] { "publish", "close", "cancel" })
            item.MapPost($"/{action}", (HttpContext ctx, AppDb db, Guid id, JsonElement body) => Transition(ctx, db, family, id, body, action));
        item.MapPost("/clone", (HttpContext ctx, AppDb db, Guid id, JsonElement body) => Clone(ctx, db, family, id, body));
        item.MapPost("/replace", (HttpContext ctx, AppDb db, Guid id, JsonElement body) => Replace(ctx, db, family, id, body));
    }

    private static async Task<PricingAccess> Access(HttpContext ctx, AppDb db, PricingAssignmentFamily family, string action)
    {
        await Security.Authorize(ctx, family.Permission(action));
        return await PricingAccess.Load(ctx, db);
    }

    private static PricingItemQuery Query(HttpContext ctx, params string[] fields) => PricingItemInput.Query(ctx.Request.Query, Today, fields);
    private static string? Value(HttpContext ctx, string key) => ctx.Request.Query.TryGetValue(key,out var value) ? value[0] : null;
    private static Guid? QueryId(HttpContext ctx, string key) => Value(ctx,key) is string value ? PricingInput.Id(value,key) : null;
    private static Guid Company(JsonElement row) => PricingConditionStore.Key(row,"company_id");
    private static void Current(JsonElement row, long expected) => PricingInput.RequireCurrent(expected,PricingConditionStore.Revision(row));

    private static async Task<IResult> Search(HttpContext ctx, AppDb db, PricingAssignmentFamily family)
    {
        var access = await Access(ctx, db, family, "read");
        var query = Query(ctx,"companyId","direction","status","search","page","pageSize","businessPartnerId",family.TargetFilter);
        var companies = access.CompaniesFor(family.Permission("read"));
        if (QueryId(ctx,"companyId") is Guid company)
        {
            access.Require(company,family.Permission("read"));
            companies = [company];
        }
        var direction = Value(ctx,"direction") is string d ? PricingInput.Choice<PriceListDirection>(d,"direction").ToString() : null;
        var status = Value(ctx,"status") is string s ? PricingInput.Choice<PricingAssignmentStatus>(s,"status").ToString() : null;
        return Results.Ok(await new PricingAssignmentStore(db,access,family).Search(companies,query,direction,status,
            QueryId(ctx,"businessPartnerId"),QueryId(ctx,family.TargetFilter)));
    }

    private static async Task<IResult> Companies(HttpContext ctx, AppDb db, PricingAssignmentFamily family)
    {
        Query(ctx,"action");
        var action = Value(ctx,"action");
        if (action is not ("read" or "create" or "update")) throw PricingConditionInput.Invalid("action");
        var access = await Access(ctx,db,family,action);
        var permission = family.Permission(action);
        var prefix = family.Resource + ".";
        return Results.Ok(access.Companies.Where(c => c.permissions.Contains(permission)).Select(c =>
            new PricingCompany(c.id,c.name,c.permissions.Where(p => p.StartsWith(prefix,StringComparison.Ordinal)).ToArray())));
    }

    private static async Task<IResult> Options(HttpContext ctx, AppDb db, PricingAssignmentFamily family)
    {
        var kind = Value(ctx,"kind") ?? "";
        var scope = kind == "partners" ? BusinessPartnerSearch.Scope.Identity : BusinessPartnerSearch.Scope.None;
        var query = Query(ctx,["companyId","direction","kind","action","search","page","pageSize",..BusinessPartnerSearch.Fields(scope)]);
        var action = Value(ctx,"action");
        if (action is not ("create" or "update")) throw PricingConditionInput.Invalid("action");
        var access = await Access(ctx,db,family,action);
        var company = QueryId(ctx,"companyId") ?? throw PricingConditionInput.Invalid("companyId");
        access.Require(company,family.Permission(action));
        var direction = PricingInput.Choice<PriceListDirection>(Value(ctx,"direction") ?? "", "direction").ToString();
        var advanced = BusinessPartnerSearch.Parse(ctx.Request.Query,scope,"pricing_invalid_field");
        return Results.Ok(await new PricingAssignmentStore(db,access,family).Options(kind,company,direction,query,advanced));
    }

    private static async Task<IResult> Get(HttpContext ctx, AppDb db, PricingAssignmentFamily family, Guid id)
    {
        var access = await Access(ctx,db,family,"read");
        Query(ctx);
        return Results.Ok(await new PricingAssignmentStore(db,access,family).Find(ctx,id,"read"));
    }

    private static async Task<IResult> Audit(HttpContext ctx, AppDb db, PricingAssignmentFamily family, Guid id)
    {
        var access = await Access(ctx,db,family,"read");
        var query = Query(ctx,"page","pageSize");
        var store = new PricingAssignmentStore(db,access,family);
        // Lo storico resta disponibile quando la bozza non esiste più.
        return Results.Ok(await store.AuditPage(id,access.CompaniesFor(family.Permission("read")),query));
    }

    private static Task WriteAudit(HttpContext ctx, PricingAssignmentStore store, string action, JsonElement? before, JsonElement? after)
    {
        var actor = Security.State(ctx);
        return store.Audit(actor.User.Id,actor.DisplayName,action,before,after);
    }

    private static IResult Created(HttpContext ctx, PricingAssignmentFamily family, JsonElement row) =>
        Results.Created($"/api/pricing/{family.Route}/{PricingConditionStore.Key(row):D}{ctx.Request.QueryString}",row);

    private static async Task<IResult> Save(HttpContext ctx, AppDb db, PricingAssignmentFamily family, Guid? id, JsonElement body)
    {
        var action = id.HasValue ? "update" : "create";
        var access = await Access(ctx,db,family,action);
        Query(ctx);
        var keys = family.IsList ? PricingAssignmentDraft.List : PricingAssignmentDraft.Policy;
        var fields = PricingInput.Object(body,id.HasValue ? [.. PricingAssignmentDraft.Common,.. keys,"company_id","expectedVersion"] :
            [.. PricingAssignmentDraft.Common,.. keys,"company_id"]);
        var draft = PricingAssignmentDraft.Parse(fields,family);
        var store = new PricingAssignmentStore(db,access,family);
        if (id is not Guid existing)
        {
            var company = PricingInput.Reference(fields,"company_id")!.Value;
            access.Require(company,family.Permission(action));
            await store.LockTargets(company,draft.Target);
            var after = await store.Snapshot(await store.Insert(company,draft));
            await WriteAudit(ctx,store,action,null,after);
            return Created(ctx,family,after);
        }
        var initial = await store.Find(ctx,existing,action);
        var scopedCompany = Company(initial);
        if (fields.ContainsKey("company_id") && scopedCompany != PricingInput.Reference(fields,"company_id"))
            throw new ApiException(409,"pricing_assignment_company_immutable","company_id");
        await store.LockTargets(scopedCompany,store.Target(initial),draft.Target);
        var locked = await store.Find(ctx,existing,action,true);
        Current(locked,PricingInput.Version(fields));
        RequireSameTarget(store,initial,locked);
        PricingAssignmentLifecycle.Draft(locked);
        var before = await store.Snapshot(existing);
        await store.Update(existing,draft);
        var saved = await store.Snapshot(existing);
        await WriteAudit(ctx,store,action,before,saved);
        return Results.Ok(saved);
    }

    private static async Task<JsonElement> Lock(HttpContext ctx, PricingAssignmentStore store, Guid id, string action, long expected)
    {
        var initial = await store.Find(ctx,id,action);
        await store.LockTargets(Company(initial),store.Target(initial));
        var locked = await store.Find(ctx,id,action,true);
        Current(locked,expected);
        RequireSameTarget(store,initial,locked);
        return locked;
    }

    private static void RequireSameTarget(PricingAssignmentStore store, JsonElement initial, JsonElement locked) =>
        Check.Require(store.Target(initial) == store.Target(locked),409,"stale_version");

    private static async Task<IResult> Transition(HttpContext ctx, AppDb db, PricingAssignmentFamily family, Guid id, JsonElement body, string action)
    {
        var access = await Access(ctx,db,family,action);
        Query(ctx);
        var input = PricingInput.Object(body,action == "close" ? ["expectedVersion","valid_to"] : ["expectedVersion"]);
        var store = new PricingAssignmentStore(db,access,family);
        var locked = await Lock(ctx,store,id,action,PricingInput.Version(input));
        DateOnly? end = null;
        switch (action)
        {
            case "publish": PricingAssignmentLifecycle.Draft(locked); break;
            case "cancel": PricingAssignmentLifecycle.Cancel(locked,Today); break;
            case "close":
                end = PricingItemInput.Date(input,"valid_to")!.Value;
                PricingAssignmentLifecycle.Close(locked,end.Value,Today);
                break;
        }
        var before = await store.Snapshot(id);
        await store.Transition(id,action,Security.State(ctx).User.Id,end);
        var after = await store.Snapshot(id);
        await WriteAudit(ctx,store,action,before,after);
        return Results.Ok(after);
    }

    private static async Task<IResult> Clone(HttpContext ctx, AppDb db, PricingAssignmentFamily family, Guid id, JsonElement body)
    {
        var access = await Access(ctx,db,family,"create");
        await Security.Authorize(ctx,family.Permission("read"));
        Query(ctx);
        var input = PricingInput.Object(body,"code","name","expectedVersion");
        var identity = PricingAssignmentDraft.Identity(input);
        var store = new PricingAssignmentStore(db,access,family);
        var source = await store.Find(ctx,id,"read");
        access.Require(Company(source),family.Permission("create"));
        await Lock(ctx,store,id,"create",PricingInput.Version(input));
        var after = await store.Snapshot(await store.Clone(id,identity.Code,identity.Name));
        await WriteAudit(ctx,store,"clone",null,after);
        return Created(ctx,family,after);
    }

    private static async Task<IResult> Delete(HttpContext ctx, AppDb db, PricingAssignmentFamily family, Guid id)
    {
        var access = await Access(ctx,db,family,"delete");
        Query(ctx,"version");
        var version = Value(ctx,"version");
        if (!long.TryParse(version,NumberStyles.None,CultureInfo.InvariantCulture,out var expected) || expected is < 1 or > PricingInput.MaxVersion)
            throw PricingConditionInput.Invalid("version");
        var store = new PricingAssignmentStore(db,access,family);
        PricingAssignmentLifecycle.Draft(await Lock(ctx,store,id,"delete",expected));
        var before = await store.Snapshot(id);
        await store.Delete(id);
        await WriteAudit(ctx,store,"delete",before,null);
        return Results.NoContent();
    }

    private static async Task<IResult> Replace(HttpContext ctx, AppDb db, PricingAssignmentFamily family, Guid id, JsonElement body)
    {
        var access = await Access(ctx,db,family,"close");
        await Security.Authorize(ctx,family.Permission("publish"));
        Query(ctx);
        var input = PricingInput.Object(body,"expectedVersion","replacement_id","replacement_version");
        var expected = PricingInput.Version(input);
        var replacement = PricingInput.Reference(input,"replacement_id")!.Value;
        var replacementVersion = PricingInput.Version(new() { ["expectedVersion"] = input.TryGetValue("replacement_version",out var v) ? v : default });
        if (id == replacement) throw PricingConditionInput.Invalid("replacement_id");
        var store = new PricingAssignmentStore(db,access,family);
        var prior = await store.Find(ctx,id,"close");
        var successor = await store.Find(ctx,replacement,"publish");
        var company = Company(prior);
        if (company != Company(successor)) throw new ApiException(409,"pricing_assignment_replacement_company","replacement_id");
        await store.LockTargets(company,store.Target(prior),store.Target(successor));
        var locked = new Dictionary<Guid, JsonElement>();
        foreach (var key in new[] { id,replacement }.Order())
            locked[key] = await store.Find(ctx,key,key == id ? "close" : "publish",true);
        Current(locked[id],expected);
        Current(locked[replacement],replacementVersion);
        RequireSameTarget(store,prior,locked[id]);
        RequireSameTarget(store,successor,locked[replacement]);
        PricingAssignmentLifecycle.Draft(locked[replacement]);
        if (PricingConditionStore.Value(locked[id],"direction") != PricingConditionStore.Value(locked[replacement],"direction"))
            throw new ApiException(409,"pricing_assignment_replacement_direction","replacement_id");
        var end = PricingAssignmentLifecycle.Period(locked[replacement]).From;
        PricingAssignmentLifecycle.Close(locked[id],end,Today);
        prior = await store.Snapshot(id);
        successor = await store.Snapshot(replacement);
        var actor = Security.State(ctx).User.Id;
        await store.Transition(id,"close",actor,end);
        await store.Transition(replacement,"publish",actor);
        var previous = await store.Snapshot(id);
        var published = await store.Snapshot(replacement);
        await WriteAudit(ctx,store,"close",prior,previous);
        await WriteAudit(ctx,store,"publish",successor,published);
        return Results.Ok(new { previous, replacement = published });
    }
}
