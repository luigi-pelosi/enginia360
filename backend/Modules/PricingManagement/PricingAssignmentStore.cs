using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.BusinessPartners;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using Npgsql;

namespace Enginia360.Modules.PricingManagement;

internal sealed class PricingAssignmentStore(AppDb db, PricingAccess access, PricingAssignmentFamily family)
{
    private readonly PricingConditionStore sql = new(db, access.TenantId);
    internal static readonly string PartnerLabel = "coalesce(b.legal_name,concat_ws(' ',b.first_name,b.last_name))";
    private const string AuditTable = "pricing.pricing_assignment_audit_events";
    private string Source => $"""
        (SELECT a.*, c.name AS company_name, d.code AS target_code,d.name AS target_name,
            b.code AS business_partner_code,CASE WHEN b.id IS NOT NULL THEN {PartnerLabel} END AS business_partner_name,
            CASE WHEN a.business_partner_id IS NULL THEN 'COMPANY' ELSE 'DIRECT' END AS context_kind,
            CASE WHEN a.status<>'PUBLISHED' THEN NULL
                 WHEN a.valid_from>(statement_timestamp() AT TIME ZONE 'UTC')::date THEN 'FUTURE'
                 WHEN a.valid_to<=(statement_timestamp() AT TIME ZONE 'UTC')::date THEN 'EXPIRED'
                 ELSE 'CURRENT' END AS validity
            {(family.IsList ? ", br.code AS brand_code, br.name AS brand_name, cat.code AS item_category_code, cat.name AS item_category_name,i.code AS item_code,i.name AS item_name" : "")}
         FROM {family.Table} a
         JOIN foundation.company c ON (c.tenant_id,c.id)=(a.tenant_id,a.company_id)
         LEFT JOIN {family.TargetTable} d ON (d.tenant_id,d.id)=(a.tenant_id,a.{family.TargetField})
         LEFT JOIN masterdata.business_partner b ON (b.tenant_id,b.id)=(a.tenant_id,a.business_partner_id)
         {(family.IsList ? """
          LEFT JOIN masterdata.catalog_brand br ON (br.tenant_id,br.id)=(a.tenant_id,a.brand_id)
          LEFT JOIN masterdata.catalog_category cat ON (cat.tenant_id,cat.id)=(a.tenant_id,a.item_category_id)
          LEFT JOIN masterdata.catalog_item i ON (i.tenant_id,i.id)=(a.tenant_id,a.item_id)
          """ : "")})
        """;

    public static string PartnerSource => $"""
        (SELECT cbp.tenant_id, cbp.company_id, b.id, b.code, b.legal_name, b.first_name, b.last_name, {PartnerLabel} AS name,
            CASE cr.role_code WHEN 'CUSTOMER' THEN 'SALE' ELSE 'PURCHASE' END AS direction
         {BusinessPartnerEligibility.Joins}
         JOIN masterdata.company_business_partner_role cr ON (cr.tenant_id,cr.company_business_partner_id)=(cbp.tenant_id,cbp.id)
         WHERE {BusinessPartnerEligibility.ActiveStates})
        """;

    public Task<object> Search(Guid[] companies, PricingItemQuery query, string? direction, string? status, Guid? partner, Guid? target) =>
        sql.Page(Source,$"""
            r.company_id=ANY(@companies::uuid[]) AND (@direction::text IS NULL OR r.direction=@direction)
            AND (@status::text IS NULL OR r.status=@status) AND (@target::uuid IS NULL OR r.{family.TargetField}=@target)
            AND (@partner::uuid IS NULL OR ((r.business_partner_id IS NULL OR r.business_partner_id=@partner) AND EXISTS(
                SELECT 1 FROM {PartnerSource} p WHERE (p.tenant_id,p.company_id,p.direction)=(r.tenant_id,r.company_id,r.direction) AND p.id=@partner)))
            AND ({PricingConditionStore.Match} OR (@search::text IS NOT NULL AND
                (strpos(lower(coalesce(r.target_name,'')),lower(@search))>0 OR strpos(lower(coalesce(r.target_code,'')),lower(@search))>0 OR
                 EXISTS(SELECT 1 FROM masterdata.business_partner b WHERE b.tenant_id=r.tenant_id AND b.id=r.business_partner_id
                     AND {BusinessPartnerSearch.Match("b")}))))
            """, "lower(r.name),r.id", query, args:[("companies",companies),("direction",direction),("status",status),
                 ("partner",partner),("target",target),("search",query.Search),..BusinessPartnerSearch.Parameters(access.TenantId,query.Search)]);

    public async Task<JsonElement> Find(HttpContext ctx, Guid id, string action, bool locked = false)
    {
        var row = await sql.Find(locked ? family.Table : Source,id,"r.company_id=ANY(@companies::uuid[])",locked ? "FOR UPDATE" : "",
            ("companies",access.CompaniesFor(family.Permission(action))));
        return row ?? throw new ApiException(Security.State(ctx).User.TenantId is null ? 404 : 403,
            Security.State(ctx).User.TenantId is null ? "not_found" : "forbidden");
    }

    public Task<JsonElement> Snapshot(Guid id) => sql.Require(Source,id);
    public Guid? Target(JsonElement row) => row.GetProperty(family.TargetField) is { ValueKind: JsonValueKind.String } target ? target.GetGuid() : null;

    // Lo stesso ordine dei vincoli SQL: destinazioni prima delle radici, UUID ordinati per una sostituzione.
    public async Task LockTargets(Guid company, params Guid?[] targets)
    {
        var ids = targets.OfType<Guid>().Distinct().ToArray();
        if (ids.Length == 0) return;
        var rows = await sql.Rows($"SELECT to_jsonb(p.id)::text FROM {family.TargetTable} p WHERE p.tenant_id=@t AND p.company_id=@company AND p.id=ANY(@ids::uuid[]) ORDER BY p.id FOR SHARE",
            ("company",company),("ids",ids));
        if (rows.Length != ids.Length) throw new ApiException(409,"pricing_assignment_target_scope",family.TargetField);
    }

    public Task<Guid> Insert(Guid company, PricingAssignmentDraft draft) => Guard(() => sql.Insert($"""
        INSERT INTO {family.Table}(tenant_id,company_id,code,name,priority,valid_from,valid_to,business_partner_id,
            {(family.IsList ? "price_list_id,fallback_allowed,brand_id,item_category_id,item_id,item_nature" : "pricing_policy_id,direction,assignment_mode")})
        VALUES(@t,@company,@code,@name,@priority,@start::date,@end::date,@partner::uuid,@target::uuid,
            {(family.IsList ? "@fallback,@brand::uuid,@category::uuid,@item::uuid,@nature::text" : "@direction::text,@mode::text")})
        """, [("company",company), .. Parameters(draft)]));

    public Task<int> Update(Guid id, PricingAssignmentDraft draft) => Guard(() => sql.Execute($"""
        UPDATE {family.Table} SET code=@code,name=@name,priority=@priority,valid_from=@start::date,valid_to=@end::date,business_partner_id=@partner::uuid,
            {(family.IsList ? "price_list_id=@target::uuid,fallback_allowed=@fallback,brand_id=@brand::uuid,item_category_id=@category::uuid,item_id=@item::uuid,item_nature=@nature::text"
                            : "pricing_policy_id=@target::uuid,direction=@direction::text,assignment_mode=@mode::text")},version=version+1
        WHERE tenant_id=@t AND id=@id
        """, [("id",id), .. Parameters(draft)]));

    private (string,object?)[] Parameters(PricingAssignmentDraft draft) => [ ("code",draft.Code),("name",draft.Name),
        ("priority",draft.Priority),("start",draft.Period.From),("end",draft.Period.To),("partner",draft.Partner),("target",draft.Target),
        .. (family.IsList ? new (string,object?)[] { ("fallback",draft.Fallback),("brand",draft.Brand),("category",draft.Category),("item",draft.Item),("nature",draft.Nature) }
            : [("direction",draft.Direction),("mode",draft.Mode?.ToString())]) ];

    public Task<Guid> Clone(Guid id, string code, string name)
    {
        var fields = family.IsList ? "price_list_id,fallback_allowed,brand_id,item_category_id,item_id,item_nature" : "pricing_policy_id,direction,assignment_mode";
        return Guard(() => sql.Insert($"""
            INSERT INTO {family.Table}(tenant_id,company_id,code,name,priority,valid_from,valid_to,business_partner_id,{fields})
            SELECT tenant_id,company_id,@code,@name,priority,valid_from,valid_to,business_partner_id,{fields} FROM {family.Table}
            WHERE tenant_id=@t AND id=@id
            """, ("id",id),("code",code),("name",name)));
    }

    public Task<int> Transition(Guid id, string action, Guid actor, DateOnly? end = null)
    {
        var set = action switch
        {
            "publish" => "status='PUBLISHED',published_by=@actor", "close" => "valid_to=@end::date", "cancel" => "status='CANCELLED'",
            _ => throw new ArgumentOutOfRangeException(nameof(action))
        };
        return Guard(() => sql.Execute($"UPDATE {family.Table} SET {set},version=version+1 WHERE tenant_id=@t AND id=@id",
            ("id",id),("actor",actor),("end",end)));
    }

    public Task<int> Delete(Guid id) => Guard(() => sql.Execute($"DELETE FROM {family.Table} WHERE tenant_id=@t AND id=@id",("id",id)));

    public Task<object> Options(string kind, Guid company, string direction, PricingItemQuery query, BusinessPartnerSearch.Advanced advanced)
    {
        var (source, filter) = kind switch
        {
            "target" => (family.TargetTable,"r.company_id=@company AND r.direction=@direction AND r.status='ACTIVE'"),
            "partners" => (PartnerSource,"r.company_id=@company AND r.direction=@direction"),
            "brands" when family.IsList => ("masterdata.catalog_brand","r.is_active"),
            "categories" when family.IsList => ("masterdata.catalog_category","r.is_active"),
            "items" when family.IsList => ("masterdata.catalog_item","r.status='ACTIVE'"),
            _ => throw PricingConditionInput.Invalid("kind")
        };
        var match = kind == "partners" ? $"{BusinessPartnerSearch.Match("r")} AND {advanced.Match("r")}" : PricingConditionStore.Match;
        return sql.Page(source,$"{filter} AND {match}","lower(r.name),r.id",query,
            "jsonb_build_object('id',r.id,'code',r.code,'name',r.name)",[("company",company),("direction",direction),("search",query.Search),
                ..BusinessPartnerSearch.Parameters(access.TenantId,query.Search),..advanced.Parameters]);
    }

    public async Task Audit(Guid actor, string actorName, string action, JsonElement? before, JsonElement? after)
    {
        var row = after ?? before!.Value;
        var company = row.GetProperty("company_id").GetGuid();
        var id = row.GetProperty("id").GetGuid();
        var details = new { before, after, actor_name = actorName };
        await db.Audit(actor,access.TenantId,action,family.Resource,id,details);
        await sql.Execute($"""
            INSERT INTO {AuditTable}(tenant_id,company_id,assignment_id,actor_id,resource,action,details)
            VALUES (@t,@company,@id,@actor,@resource,@action,@details::jsonb)
            """, ("company",company),("id",id),("actor",actor),("resource",family.Resource),("action",action),("details",JsonSerializer.Serialize(details)));
    }

    public async Task<object> AuditPage(Guid id, Guid[] companies, PricingItemQuery query)
    {
        var predicate = $"FROM {AuditTable} r WHERE tenant_id=@t AND company_id=ANY(@companies::uuid[]) AND assignment_id=@id AND resource=@resource";
        (string,object?)[] args = [("id",id),("companies",companies),("resource",family.Resource)];
        var total = (long)(await sql.Scalar($"SELECT count(*) {predicate}",args))!;
        var rows = await sql.Rows($$"""
            SELECT (to_jsonb(r) || jsonb_build_object('actor_name',details->>'actor_name',
                'object_code',coalesce(details#>>'{after,code}',details#>>'{before,code}'),
                'object_name',coalesce(details#>>'{after,name}',details#>>'{before,name}')))::text
            {{predicate}} ORDER BY created_at DESC,r.id DESC LIMIT @limit OFFSET @offset
            """, [.. args,("limit",query.PageSize),("offset",((long)query.Page-1)*query.PageSize)]);
        return new { items = rows.Select(row => PricingAuditProjection.Row(row,false)).ToArray(), total, page=query.Page, pageSize=query.PageSize };
    }

    private async Task<T> Guard<T>(Func<Task<T>> write)
    {
        try { return await write(); }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ExclusionViolation)
        { throw new ApiException(409,"pricing_assignment_overlap"); }
        catch (PostgresException ex)
        {
            throw ex.ConstraintName switch
            {
                "price_list_assignments_company_code_unique" or "pricing_policy_assignments_company_code_unique" => new ApiException(409,"pricing_assignment_code_conflict","code"),
                "price_list_assignments_target_fk" or "pricing_policy_assignments_target_fk" => new ApiException(409,"pricing_assignment_target_scope",family.TargetField),
                "pricing_assignment_target_active" => new ApiException(409,"pricing_assignment_target_active",family.TargetField),
                "pricing_assignment_partner_eligibility" => new ApiException(409,"pricing_assignment_partner_eligibility","business_partner_id"),
                "price_list_assignments_item_scope" => new ApiException(409,"pricing_assignment_item_scope","item_id"),
                "price_list_assignments_tenant_id_brand_id_fkey" => new ApiException(409,"pricing_invalid_reference","brand_id"),
                "price_list_assignments_tenant_id_item_category_id_fkey" => new ApiException(409,"pricing_invalid_reference","item_category_id"),
                _ => ex
            };
        }
    }
}
