using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using Npgsql;
using static Enginia360.Modules.PricingManagement.PricingPermissions;
using static Enginia360.Modules.PricingManagement.PricingConditionStore;

namespace Enginia360.Modules.PricingManagement;

internal static partial class PricingPolicyEndpoints
{
    private const string ConditionResource = "pricing.conditions", VersionResource = "pricing.condition_versions";
    private const string InPolicy = "EXISTS (SELECT 1 FROM pricing.pricing_condition_groups g WHERE g.tenant_id=r.tenant_id AND g.id=r.pricing_condition_group_id AND g.pricing_policy_id=@policy)";
    private const string InCondition = "r.pricing_condition_id=@condition";

    private static void MapConditions(RouteGroupBuilder policy)
    {
        var conditions = policy.MapGroup("/conditions");
        conditions.MapGet("", SearchConditions);
        conditions.MapPost("", CreateCondition);
        var condition = conditions.MapGroup("/{conditionId:guid}");
        condition.MapGet("", GetCondition);
        condition.MapPut("", UpdateCondition);
        condition.MapDelete("", RemoveCondition);
        var versions = condition.MapGroup("/versions");
        versions.MapGet("", VersionPage);
        versions.MapGet("/at-date", AtDateVersion);
        versions.MapGet("/{versionId:guid}", GetVersion);
        versions.MapPost("", CreateConditionVersion);
        versions.MapPut("/{versionId:guid}", (HttpContext ctx,AppDb db,Guid policyId,Guid conditionId,Guid versionId,JsonElement body) =>
            ChangeVersion(ctx,db,policyId,conditionId,versionId,body,"update",ConditionUpdate));
        versions.MapPut("/{versionId:guid}/criteria", (HttpContext ctx,AppDb db,Guid policyId,Guid conditionId,Guid versionId,JsonElement body) =>
            ChangeVersion(ctx,db,policyId,conditionId,versionId,body,"replace_criteria",ConditionUpdate));
        foreach (var (action,permission) in new[] { ("publish",ConditionPublish),("close",ConditionClose),("cancel",ConditionCancel),("clone",ConditionUpdate) })
            versions.MapPost($"/{{versionId:guid}}/{action}", (HttpContext ctx,AppDb db,Guid policyId,Guid conditionId,Guid versionId,JsonElement body) =>
                ChangeVersion(ctx,db,policyId,conditionId,versionId,body,action,permission));
    }

    private static async Task<(PricingConditionStore Store,JsonElement Row)> Condition(HttpContext ctx,AppDb db,Guid policy,Guid condition,string permission,
        bool write=false,bool publish=false)
    {
        var (store,_) = await Policy(ctx,db,policy,[permission],write ? "FOR SHARE" : "",write);
        var row = await store.Require(Conditions,condition,InPolicy,args:[("policy",policy)]);
        if (!write) return (store,row);
        var group = await Group(store,policy,Key(row,"pricing_condition_group_id"),publish ? "FOR UPDATE" : "FOR SHARE");
        if (publish && IsNull(group,"first_published_at")) Check.Require(Revision(group)<PricingInput.MaxVersion,409,"version_exhausted");
        row = await store.Require(Conditions,condition,InPolicy,"FOR UPDATE",("policy",policy));
        return (store,row);
    }

    private static async Task<IResult> SearchConditions(HttpContext ctx,AppDb db,Guid policyId)
    {
        var (store,_) = await Policy(ctx,db,policyId,[ConditionRead]);
        var query = Query(ctx,"groupId","search","page","pageSize","date");
        var group = OptionalQueryId(ctx,"groupId");
        return Results.Ok(await store.ConditionsPage(policyId,group,InPolicy,query));
    }

    private static async Task<IResult> GetCondition(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId) =>
        Results.Ok((await Condition(ctx,db,policyId,conditionId,ConditionRead)).Row);

    private static async Task<IResult> CreateCondition(HttpContext ctx,AppDb db,Guid policyId,JsonElement body)
    {
        var (store,_) = await Policy(ctx,db,policyId,[ConditionCreate],"FOR SHARE",true);
        var input = PricingInput.Object(body,[.. PricingConditionInput.IdentityFields,"pricing_condition_group_id","initial_version"]);
        var group = PricingInput.Reference(input,"pricing_condition_group_id")!.Value;
        await Group(store,policyId,group,"FOR SHARE");
        var id = await store.Insert($"INSERT INTO {Conditions}(tenant_id,pricing_condition_group_id,code,name,description) VALUES(@t,@group,@code,@name,@description::text)",
            [.. PricingConditionInput.Identity(input),("group",group)]);
        JsonElement? version = null;
        if (input.TryGetValue("initial_version",out var raw))
        {
            var fields = PricingInput.Object(raw,PricingConditionInput.DraftFields);
            var vid = await CreateDraft(store,id,fields);
            version = await store.VersionSnapshot(id,vid);
        }
        var after = await store.Require(Conditions,id);
        await store.Audit(Actor(ctx),policyId,"create",ConditionResource,id,new { after, initial_version=version });
        return Results.Created(Location(ctx,id),after);
    }

    private static async Task<IResult> UpdateCondition(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId,JsonElement body)
    {
        var (store,before) = await Condition(ctx,db,policyId,conditionId,ConditionUpdate,true);
        var input = PricingInput.Object(body,[.. PricingConditionInput.IdentityFields,PricingConditionInput.ExpectedVersion,"draft_version"]);
        RequireRevision(before,input);
        (Guid Id, Dictionary<string,JsonElement> Fields, JsonElement Before)? draft = null;
        if (input.TryGetValue("draft_version",out var raw))
        {
            var fields = PricingInput.Object(raw,["id",.. PricingConditionInput.DraftFields]);
            var id = PricingInput.Reference(fields,"id")!.Value;
            var version = await store.Require(Versions,id,InCondition,"FOR UPDATE",("condition",conditionId));
            Enum.Parse<PriceListItemVersionStatus>(Value(version,"status")).RequireDraft();
            draft = (id, fields, await store.VersionSnapshot(conditionId,id));
        }
        await store.Execute($"UPDATE {Conditions} SET code=@code,name=@name,description=@description::text,version=version+1 WHERE tenant_id=@t AND id=@id",
            [.. PricingConditionInput.Identity(input),("id",conditionId)]);
        if (draft is { } edit) await UpdateDraft(store,edit.Id,edit.Fields);
        var after = await store.Require(Conditions,conditionId);
        await store.Audit(Actor(ctx),policyId,"update",ConditionResource,conditionId,new { before,after });
        if (draft is { } updated) await AuditVersion(ctx,store,policyId,after,updated.Id,updated.Before,"update");
        return Results.Ok(after);
    }

    private static async Task<IResult> RemoveCondition(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId)
    {
        var (store,before) = await Condition(ctx,db,policyId,conditionId,ConditionDelete,true);
        Check.Require(DeleteRevision(ctx)==Revision(before),409,"stale_version");
        Check.Require(await store.Scalar($"SELECT EXISTS(SELECT 1 FROM {Versions} WHERE tenant_id=@t AND pricing_condition_id=@id AND published_at IS NOT NULL)",("id",conditionId)) is false,
            409,"pricing_condition_has_published_versions");
        var versions = await store.VersionSnapshots(conditionId);
        await store.Execute($"""
            DELETE FROM {Criteria} c USING {Versions} v WHERE c.tenant_id=@t AND v.tenant_id=c.tenant_id
                AND c.pricing_condition_version_id=v.id AND v.pricing_condition_id=@id;
            DELETE FROM {Versions} WHERE tenant_id=@t AND pricing_condition_id=@id;
            DELETE FROM {Conditions} WHERE tenant_id=@t AND id=@id;
            """,("id",conditionId));
        await store.Audit(Actor(ctx),policyId,"delete",ConditionResource,conditionId,new { before, versions });
        return Results.NoContent();
    }

    private static async Task<IResult> VersionPage(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId)
    {
        var (store,_) = await Condition(ctx,db,policyId,conditionId,ConditionRead);
        return Results.Ok(await store.VersionsPage(conditionId,Query(ctx,"page","pageSize")));
    }
    private static async Task<IResult> AtDateVersion(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId)
    {
        var (store,_) = await Condition(ctx,db,policyId,conditionId,ConditionRead);
        return Results.Ok(new { version=await store.AtDate(conditionId,Query(ctx,"date").Date) });
    }
    private static async Task<IResult> GetVersion(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId,Guid versionId)
    {
        var (store,_) = await Condition(ctx,db,policyId,conditionId,ConditionRead);
        return Results.Ok(await store.Require(Versions,versionId,InCondition,args:[("condition",conditionId)]));
    }

    private static async Task<Guid> CreateDraft(PricingConditionStore store,Guid condition,Dictionary<string,JsonElement> input)
    {
        var criteria = input.TryGetValue("criteria",out var raw) ? PricingConditionInput.Criteria(raw) : [];
        var id = await store.CreateVersion(condition,PricingConditionInput.Draft(input));
        await store.ReplaceCriteria(id,criteria);
        return id;
    }

    private static async Task UpdateDraft(PricingConditionStore store,Guid version,Dictionary<string,JsonElement> input)
    {
        await store.UpdateDraft(version,PricingConditionInput.Draft(input));
        if (input.TryGetValue("criteria",out var raw)) await store.ReplaceCriteria(version,PricingConditionInput.Criteria(raw));
    }

    private static async Task<IResult> CreateConditionVersion(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId,JsonElement body)
    {
        var (store,root) = await Condition(ctx,db,policyId,conditionId,ConditionUpdate,true);
        var input = PricingInput.Object(body,[.. PricingConditionInput.DraftFields,PricingConditionInput.ExpectedVersion]);
        RequireRevision(root,input);
        var version = await CreateDraft(store,conditionId,input);
        return await FinishVersion(ctx,store,policyId,conditionId,version,null,"create",true);
    }

    private static async Task<IResult> ChangeVersion(HttpContext ctx,AppDb db,Guid policyId,Guid conditionId,Guid versionId,JsonElement body,string action,string permission)
    {
        var (store,root) = await Condition(ctx,db,policyId,conditionId,permission,true,action=="publish");
        string[] fields = action switch { "update" => PricingConditionInput.DraftFields,"replace_criteria" => ["criteria"],"close" => ["valid_to"],"clone" => ["valid_from","valid_to"],_ => [] };
        var input = PricingInput.Object(body,[.. fields,PricingConditionInput.ExpectedVersion]);
        RequireRevision(root,input);
        var before = await store.Require(Versions,versionId,InCondition,"FOR UPDATE",("condition",conditionId));
        var auditedBefore = action == "clone" ? (JsonElement?)null : await store.VersionSnapshot(conditionId,versionId);
        var groupId = Key(root,"pricing_condition_group_id");
        var firstPublication = action == "publish" && IsNull(await Group(store,policyId,groupId),"first_published_at");
        var status = Enum.Parse<PriceListItemVersionStatus>(Value(before,"status"));
        var period = Period(before);
        switch (action)
        {
            case "update":
                status.RequireDraft();
                await UpdateDraft(store,versionId,input);
                break;
            case "replace_criteria":
                status.RequireDraft();
                if (!input.TryGetValue("criteria",out var rows)) throw PricingConditionInput.Invalid("criteria");
                await store.ReplaceCriteria(versionId,PricingConditionInput.Criteria(rows));
                break;
            case "publish":
                status.RequireDraft();
                await store.Publish(versionId,Actor(ctx));
                break;
            case "close":
                var end = status.Close(period,PricingItemInput.Date(input,"valid_to")!.Value,Today).To;
                await store.Execute($"UPDATE {Versions} SET valid_to=@end::date WHERE tenant_id=@t AND id=@id",("end",end),("id",versionId));
                break;
            case "cancel":
                status.RequireCancellable(period,Today);
                await store.Execute($"UPDATE {Versions} SET status='CANCELLED' WHERE tenant_id=@t AND id=@id",("id",versionId));
                break;
            case "clone":
                versionId = await store.Clone(conditionId,versionId,PricingItemInput.Period(input));
                break;
        }
        JsonElement? groupPublication = firstPublication ? (await Group(store,policyId,groupId)).GetProperty("first_published_at") : null;
        return await FinishVersion(ctx,store,policyId,conditionId,versionId,auditedBefore,action,action=="clone",groupPublication);
    }

    private static async Task<IResult> FinishVersion(HttpContext ctx,PricingConditionStore store,Guid policy,Guid condition,Guid versionId,JsonElement? before,string action,bool created,JsonElement? groupPublication = null)
    {
        await store.Execute($"UPDATE {Conditions} SET version=version+1 WHERE tenant_id=@t AND id=@id",("id",condition));
        var root = await store.Require(Conditions,condition);
        var after = await store.Require(Versions,versionId);
        await AuditVersion(ctx,store,policy,root,versionId,before,action,groupPublication);
        var result = new { condition=root,version=after };
        var uri = $"/api/pricing/policies/{policy:D}/conditions/{condition:D}/versions/{versionId:D}{ctx.Request.QueryString}";
        return created ? Results.Created(uri,result) : Results.Ok(result);
    }

    private static async Task AuditVersion(HttpContext ctx,PricingConditionStore store,Guid policy,JsonElement root,Guid versionId,JsonElement? before,string action,JsonElement? groupPublication = null)
    {
        var reference = new { code=Value(root,"code"),name=Value(root,"name") };
        var after = await store.VersionSnapshot(Key(root),versionId);
        await store.Audit(Actor(ctx),policy,action,VersionResource,versionId,new { before,after,condition_version=Revision(root),@object=reference,group_first_published_at=groupPublication });
    }
}
