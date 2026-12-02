using System.Globalization;
using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.AccessControl;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using static Enginia360.Modules.PricingManagement.PricingPermissions;
using static Enginia360.Modules.PricingManagement.PricingConditionStore;

namespace Enginia360.Modules.PricingManagement;

internal static partial class PricingPolicyEndpoints
{
    private static readonly string[] GroupFields = ["code","name","sequence","selection_strategy","calculation_base"];
    private static readonly string[] OptionPermissions = [ConditionRead,ConditionCreate,ConditionUpdate];
    private const string PolicyResource = "pricing.policies", GroupResource = "pricing.condition_groups";
    private static readonly string[] PolicyShellRead = [PolicyRead,ConditionRead];
    private static readonly string[] PolicyLookupFields = ["id","tenant_id","company_id","code","name","direction","status"];
    private static DateOnly Today => DateOnly.FromDateTime(DateTime.UtcNow);
    private static Guid Actor(HttpContext ctx) => Security.State(ctx).User.Id;
    private static string Location(HttpContext ctx, Guid id) => $"{ctx.Request.Path}/{id:D}{ctx.Request.QueryString}";

    public static void Map(RouteGroupBuilder api)
    {
        var policies = api.MapGroup("/policies");
        policies.MapGet("", SearchPolicies);
        policies.MapPost("", CreatePolicy);
        var policy = policies.MapGroup("/{policyId:guid}");
        policy.MapGet("", GetPolicy);
        policy.MapPut("", UpdatePolicy);
        foreach (var (action, permission, status) in new[] { ("activate",PolicyActivate,"ACTIVE"), ("deactivate",PolicyDeactivate,"INACTIVE"), ("archive",PolicyArchive,"ARCHIVED") })
            policy.MapPost($"/{action}", (HttpContext ctx, AppDb db, Guid policyId, JsonElement body) => Transition(ctx,db,policyId,body,action,permission,status));
        policy.MapGet("/groups", GroupPage);
        policy.MapPost("/groups", (HttpContext ctx, AppDb db, Guid policyId, JsonElement body) => SaveGroup(ctx,db,policyId,null,body));
        policy.MapPut("/groups/{groupId:guid}", (HttpContext ctx, AppDb db, Guid policyId, Guid groupId, JsonElement body) => SaveGroup(ctx,db,policyId,groupId,body));
        policy.MapDelete("/groups/{groupId:guid}", RemoveGroup);
        policy.MapGet("/options", Options);
        policy.MapGet("/audit", AuditPage);
        MapConditions(policy);

    }

    private static async Task<(PricingConditionStore Store,JsonElement Row)> Policy(HttpContext ctx, AppDb db, Guid id,
        string[] permissions, string rowLock = "", bool writable = false, bool allowAny = false)
    {
        if (allowAny) Check.Require(permissions.Any(code => PermissionCatalog.Grants(Security.State(ctx),code)),403,"forbidden");
        else await Security.Authorize(ctx,permissions.Single());
        var access = await PricingAccess.Load(ctx,db);
        var store = new PricingConditionStore(db,access.TenantId);
        var row = await store.Find(Policies,id,"r.company_id=ANY(@companies::uuid[])",rowLock,("companies",access.CompaniesFor(permissions)))
            ?? throw (Security.State(ctx).User.TenantId is null ? new ApiException(404,"not_found") : new ApiException(403,"forbidden"));
        if (writable) Check.Require(Value(row,"status") != "ARCHIVED",409,"pricing_archived");
        return (store,row);
    }

    private static PricingItemQuery Query(HttpContext ctx, params string[] fields) => PricingItemInput.Query(ctx.Request.Query,Today,fields);
    private static Guid? OptionalQueryId(HttpContext ctx, string field) => ctx.Request.Query.TryGetValue(field,out var v) ? PricingInput.Id(v[0],field) : null;
    private static long DeleteRevision(HttpContext ctx)
    {
        Query(ctx,PricingConditionInput.ExpectedVersion);
        var input = ctx.Request.Query[PricingConditionInput.ExpectedVersion].ToString();
        return long.TryParse(input,NumberStyles.None,CultureInfo.InvariantCulture,out var v) && v is >= 1 and <= PricingInput.MaxVersion
            ? v : throw PricingConditionInput.Invalid(PricingConditionInput.ExpectedVersion);
    }
    private static void RequireRevision(JsonElement row, Dictionary<string,JsonElement> input) =>
        PricingInput.RequireCurrent(PricingConditionInput.Expected(input),Revision(row));

    private static async Task<IResult> SearchPolicies(HttpContext ctx, AppDb db)
    {
        Check.Require(PolicyShellRead.Any(code => PermissionCatalog.Grants(Security.State(ctx),code)),403,"forbidden");
        var query = Query(ctx,"companyId","search","status","page","pageSize");
        var status = ctx.Request.Query.TryGetValue("status",out var requested)
            ? PricingInput.Choice<PriceListStatus>(requested.ToString(),"status").ToString() : null;
        var access = await PricingAccess.Load(ctx,db);
        var companies = access.CompaniesFor(PolicyShellRead);
        if (OptionalQueryId(ctx,"companyId") is Guid company)
        {
            access.Require(company,PolicyShellRead);
            companies = [company];
        }
        return Results.Ok(await new PricingConditionStore(db,access.TenantId).Page(Policies,$"r.company_id=ANY(@companies::uuid[]) AND (@status::text IS NULL OR r.status=@status) AND {Match}",
            "lower(r.name),r.id",query,
            "CASE WHEN r.company_id=ANY(@full::uuid[]) THEN to_jsonb(r) ELSE jsonb_build_object('id',r.id,'tenant_id',r.tenant_id,'company_id',r.company_id,'code',r.code,'name',r.name,'direction',r.direction,'status',r.status) END",
            ("companies",companies),("full",access.CompaniesFor(PolicyRead)),("search",query.Search),("status",status)));
    }

    private static async Task<IResult> GetPolicy(HttpContext ctx, AppDb db, Guid policyId)
    {
        var (_,row) = await Policy(ctx,db,policyId,PolicyShellRead,allowAny:true);
        var full = (await PricingAccess.Load(ctx,db)).CompaniesFor(PolicyRead).Contains(Key(row,"company_id"));
        return full ? Results.Ok(row) : Results.Ok(PolicyLookupFields.ToDictionary(field => field, field => row.GetProperty(field)));
    }

    private static async Task<IResult> CreatePolicy(HttpContext ctx, AppDb db, JsonElement body)
    {
        await Security.Authorize(ctx,PolicyCreate);
        var fields = PricingInput.Object(body,[.. PricingConditionInput.IdentityFields,"direction","company_id"]);
        var company = PricingInput.Reference(fields,"company_id")!.Value;
        var access = await PricingAccess.Load(ctx,db);
        access.Require(company,PolicyCreate);
        var store = new PricingConditionStore(db,access.TenantId);
        var id = await store.Insert($"INSERT INTO {Policies}(tenant_id,company_id,code,name,description,direction) VALUES(@t,@company,@code,@name,@description::text,@direction)",
            [.. PricingConditionInput.Identity(fields),("company",company),("direction",PricingConditionInput.Choice<PriceListDirection>(fields,"direction"))]);
        var after = await store.Require(Policies,id);
        await store.Audit(Actor(ctx),id,"create",PolicyResource,id,new { after });
        return Results.Created(Location(ctx,id),after);
    }

    private static async Task<IResult> UpdatePolicy(HttpContext ctx, AppDb db, Guid policyId, JsonElement body)
    {
        var (store,before) = await Policy(ctx,db,policyId,[PolicyUpdate],"FOR UPDATE",true);
        var fields = PricingInput.Object(body,[.. PricingConditionInput.IdentityFields,"direction",PricingConditionInput.ExpectedVersion]);
        RequireRevision(before,fields);
        var direction = PricingConditionInput.Choice<PriceListDirection>(fields,"direction");
        Check.Require(IsNull(before,"first_activated_at") || Value(before,"direction") == direction,409,"pricing_policy_direction_frozen");
        await store.Execute($"UPDATE {Policies} SET code=@code,name=@name,description=@description::text,direction=@direction,version=version+1 WHERE tenant_id=@t AND id=@id",
            [.. PricingConditionInput.Identity(fields),("direction",direction),("id",policyId)]);
        var after = await store.Require(Policies,policyId);
        await store.Audit(Actor(ctx),policyId,"update",PolicyResource,policyId,new { before,after });
        return Results.Ok(after);
    }

    private static async Task<IResult> Transition(HttpContext ctx, AppDb db, Guid policyId, JsonElement body, string action, string permission, string status)
    {
        var (store,before) = await Policy(ctx,db,policyId,[permission],"FOR UPDATE",true);
        RequireRevision(before,PricingInput.Object(body,PricingConditionInput.ExpectedVersion));
        var current = Value(before,"status");
        Check.Require(action switch { "activate" => current is "DRAFT" or "INACTIVE", "deactivate" => current == "ACTIVE", "archive" => true, _ => false },
            409,"pricing_invalid_transition");
        await store.Execute($"UPDATE {Policies} SET status=@status,version=version+1 WHERE tenant_id=@t AND id=@id",("status",status),("id",policyId));
        var after = await store.Require(Policies,policyId);
        await store.Audit(Actor(ctx),policyId,action,PolicyResource,policyId,new { before,after });
        return Results.Ok(after);
    }

    private static async Task<IResult> GroupPage(HttpContext ctx, AppDb db, Guid policyId)
    {
        var (store,_) = await Policy(ctx,db,policyId,[PolicyRead,ConditionRead,ConditionCreate,ConditionUpdate,PolicyUpdate],allowAny:true);
        var query = Query(ctx,"search","page","pageSize");
        return Results.Ok(await store.Page(Groups,$"r.pricing_policy_id=@policy AND {Match}","r.sequence,r.id",query,args:[("policy",policyId),("search",query.Search)]));
    }

    private static Task<JsonElement> Group(PricingConditionStore store, Guid policy, Guid group, string rowLock = "") =>
        store.Require(Groups,group,"r.pricing_policy_id=@policy",rowLock,("policy",policy));

    private static async Task<IResult> SaveGroup(HttpContext ctx, AppDb db, Guid policyId, Guid? groupId, JsonElement body)
    {
        var (store,_) = await Policy(ctx,db,policyId,[PolicyUpdate],"FOR SHARE",true);
        var fields = PricingInput.Object(body,groupId.HasValue ? [.. GroupFields,PricingConditionInput.ExpectedVersion] : GroupFields);
        var sequence = PricingConditionInput.Integer(fields,"sequence");
        var strategy = PricingConditionInput.Choice<ConditionSelectionStrategy>(fields,"selection_strategy");
        var calculation = PricingConditionInput.Choice<ConditionCalculationBase>(fields,"calculation_base");
        (string,object?)[] args = [("code",PricingInput.Text(fields,"code",50)),("name",PricingInput.Text(fields,"name",150)),("sequence",sequence),
            ("strategy",strategy),("calculation",calculation),("policy",policyId)];
        JsonElement? before = null;
        Guid id;
        if (groupId is Guid existing)
        {
            id = existing;
            var row = await Group(store,policyId,id,"FOR UPDATE");
            before = row;
            RequireRevision(row,fields);
            Check.Require(IsNull(row,"first_published_at") || (row.GetProperty("sequence").GetInt32() == sequence
                && Value(row,"selection_strategy") == strategy && Value(row,"calculation_base") == calculation),409,"pricing_group_structure_frozen");
            await store.Execute($"UPDATE {Groups} SET code=@code,name=@name,sequence=@sequence,selection_strategy=@strategy,calculation_base=@calculation,version=version+1 WHERE tenant_id=@t AND id=@id",[.. args,("id",id)]);
        }
        else id = await store.Insert($"INSERT INTO {Groups}(tenant_id,pricing_policy_id,code,name,sequence,selection_strategy,calculation_base) VALUES(@t,@policy,@code,@name,@sequence,@strategy,@calculation)",args);
        var after = await Group(store,policyId,id);
        await store.Audit(Actor(ctx),policyId,groupId.HasValue ? "update" : "create",GroupResource,id,new { before,after });
        return groupId.HasValue ? Results.Ok(after) : Results.Created(Location(ctx,id),after);
    }

    private static async Task<IResult> RemoveGroup(HttpContext ctx, AppDb db, Guid policyId, Guid groupId)
    {
        var (store,_) = await Policy(ctx,db,policyId,[PolicyUpdate],"FOR SHARE",true);
        var before = await Group(store,policyId,groupId,"FOR UPDATE");
        var expected = ctx.Request.Query.ContainsKey(PricingConditionInput.ExpectedVersion) ? DeleteRevision(ctx)
            : PricingConditionInput.Expected(PricingInput.Object(await ctx.Request.ReadFromJsonAsync<JsonElement>(),PricingConditionInput.ExpectedVersion));
        Check.Require(expected == Revision(before),409,"stale_version");
        Check.Require(IsNull(before,"first_published_at"),409,"pricing_group_structure_frozen");
        await store.Execute($"DELETE FROM {Groups} WHERE tenant_id=@t AND id=@id",("id",groupId));
        await store.Audit(Actor(ctx),policyId,"delete",GroupResource,groupId,new { before });
        return Results.NoContent();
    }

    private static async Task<IResult> Options(HttpContext ctx, AppDb db, Guid policyId)
    {
        var kind = ctx.Request.Query["kind"].ToString();
        var commercialField = kind switch {
            "commercial-categories" => CommercialCode.Category,
            "commercial-families" => CommercialCode.Family,
            _ => null
        };
        if (commercialField != null)
        {
            var (commercialStore,_) = await Policy(ctx,db,policyId,[ConditionCreate,ConditionUpdate],allowAny:true);
            var commercialQuery = Query(ctx,"kind","brandId","search","page","pageSize");
            var brand = OptionalQueryId(ctx,"brandId") ?? throw PricingConditionInput.Invalid("brandId");
            return Results.Ok(await commercialStore.CommercialCodes(commercialField,brand,commercialQuery));
        }
        var (store,policy) = await Policy(ctx,db,policyId,OptionPermissions,allowAny:true);
        var query = Query(ctx,"kind","search","page","pageSize");
        var (table,filter) = kind switch
        {
            "brands" => ("masterdata.catalog_brand","r.is_active"),
            "categories" => ("masterdata.catalog_category","r.is_active"),
            "items" => ("masterdata.catalog_item","r.status='ACTIVE'"),
            "lists" => ("pricing.price_lists","r.company_id=@company AND r.direction=@direction AND r.status<>'ARCHIVED'"),
            "units" => ("masterdata.catalog_unit_of_measure","r.is_active"),

            _ => throw PricingConditionInput.Invalid("kind")
        };
        return Results.Ok(await store.Page(table,$"{filter} AND {Match}","lower(r.name),r.id",query,
            "jsonb_build_object('id',r.id,'code',r.code,'name',r.name)",("company",Key(policy,"company_id")),("direction",Value(policy,"direction")),("search",query.Search)));
    }

    private static async Task<IResult> AuditPage(HttpContext ctx, AppDb db, Guid policyId)
    {
        var (store,policy) = await Policy(ctx,db,policyId,[PolicyRead]);
        // Gli eventi delle condizioni richiedono anche la lettura condizioni nella stessa azienda.
        var access = await PricingAccess.Load(ctx,db);
        var conditions = access.CompaniesFor(ConditionRead).Contains(Key(policy,"company_id"));
        return Results.Ok(await store.AuditPage(policyId,conditions,Query(ctx,"page","pageSize")));
    }
}
