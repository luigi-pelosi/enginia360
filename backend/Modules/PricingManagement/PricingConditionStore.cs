using System.Globalization;
using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Shared.Validation;
using Npgsql;

namespace Enginia360.Modules.PricingManagement;

internal sealed class PricingConditionStore(AppDb db, Guid tenant)
{
    public Guid Tenant => tenant;
    public const string Policies = "pricing.pricing_policies", Groups = "pricing.pricing_condition_groups",
        Conditions = "pricing.pricing_conditions", Versions = "pricing.pricing_condition_versions",
        Criteria = "pricing.pricing_condition_criteria", AuditEvents = "pricing.pricing_policy_audit_events";
    public const string Match = "(@search::text IS NULL OR strpos(lower(coalesce(r.code,'')),lower(@search::text))>0 OR strpos(lower(r.name),lower(@search::text))>0)";

    private const string VersionFieldsProjection = """
        to_jsonb(r) || jsonb_build_object('value',trim_scale(r.value)::text,'criteria',coalesce((
          SELECT jsonb_agg(to_jsonb(c) - 'id' - 'tenant_id' - 'pricing_condition_version_id'
            || jsonb_build_object('minimum_quantity',trim_scale(c.minimum_quantity)::text) ORDER BY c.id)
          FROM pricing.pricing_condition_criteria c WHERE c.tenant_id=r.tenant_id AND c.pricing_condition_version_id=r.id),'[]'::jsonb))
        """;

    private const string VersionProjection = VersionFieldsProjection + """
        || jsonb_build_object('criteria_display',coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'price_list', CASE WHEN l.id IS NOT NULL THEN jsonb_build_object('code',l.code,'name',l.name) END,
                'brand', CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('code',b.code,'name',b.name) END,
                'item_category', CASE WHEN k.id IS NOT NULL THEN jsonb_build_object('code',k.code,'name',k.name) END,
                'item', CASE WHEN i.id IS NOT NULL THEN jsonb_build_object('code',i.code,'name',i.name) END,
                'quantity_uom', CASE WHEN u.id IS NOT NULL THEN jsonb_build_object('code',u.code,'name',u.name) END
            ) ORDER BY c.id)
            FROM pricing.pricing_condition_criteria c
            LEFT JOIN pricing.price_lists l ON (l.tenant_id,l.id)=(c.tenant_id,c.price_list_id)
            LEFT JOIN masterdata.catalog_brand b ON (b.tenant_id,b.id)=(c.tenant_id,c.brand_id)
            LEFT JOIN masterdata.catalog_category k ON (k.tenant_id,k.id)=(c.tenant_id,c.item_category_id)
            LEFT JOIN masterdata.catalog_item i ON (i.tenant_id,i.id)=(c.tenant_id,c.item_id)
            LEFT JOIN masterdata.catalog_unit_of_measure u ON (u.tenant_id,u.id)=(c.tenant_id,c.quantity_uom_id)
            WHERE c.tenant_id=r.tenant_id AND c.pricing_condition_version_id=r.id),'[]'::jsonb))
        """;

    private (string, object?)[] Scope((string, object?)[] args) => [("t", tenant), .. args];
    public Task<int> Execute(string sql, params (string, object?)[] args) => db.Execute(sql, Scope(args));
    public Task<object?> Scalar(string sql, params (string, object?)[] args) => db.Scalar(sql, Scope(args));
    public async Task<Guid> Insert(string sql, params (string, object?)[] args) => (Guid)(await Scalar(sql + " RETURNING id", args))!;
    public async Task<JsonElement[]> Rows(string sql, params (string, object?)[] args)
    {
        await using var cmd = await db.Command(sql, Scope(args));
        await using var reader = await cmd.ExecuteReaderAsync();
        var result = new List<JsonElement>();
        while (await reader.ReadAsync()) result.Add(JsonSerializer.Deserialize<JsonElement>(reader.GetString(0)));
        return [.. result];
    }

    public async Task<JsonElement?> Find(string table, Guid id, string filter = "TRUE", string rowLock = "", params (string, object?)[] args) =>
        (await Rows($"SELECT ({(table == Versions ? VersionProjection : "to_jsonb(r)")})::text FROM {table} r WHERE r.tenant_id=@t AND r.id=@id AND ({filter}) {rowLock}",
            [("id", id), .. args])).Select(row => (JsonElement?)row).SingleOrDefault();

    public async Task<JsonElement> Require(string table, Guid id, string filter = "TRUE", string rowLock = "", params (string, object?)[] args) =>
        await Find(table, id, filter, rowLock, args) ?? throw new ApiException(404,"not_found");

    public async Task<object> Page(string source, string filter, string order, PricingItemQuery query, string projection = "to_jsonb(r)", params (string, object?)[] args)
    {
        var predicate = $"FROM {source} r WHERE r.tenant_id=@t AND ({filter})";
        var total = (long)(await Scalar($"SELECT count(*) {predicate}",args))!;
        var items = await Rows($"SELECT ({projection})::text {predicate} ORDER BY {order} LIMIT @limit OFFSET @offset",
            [.. args, ("limit",query.PageSize),("offset",((long)query.Page-1)*query.PageSize)]);
        return new { items, total, page=query.Page, pageSize=query.PageSize };
    }

    public Task<object> VersionsPage(Guid condition, PricingItemQuery query) =>
        Page(Versions,"r.pricing_condition_id=@condition","r.valid_from DESC,r.created_at DESC,r.id",query,VersionProjection,("condition",condition));

    public Task<JsonElement[]> VersionSnapshots(Guid condition) => Rows($"""
        SELECT ({VersionProjection})::text FROM {Versions} r
        WHERE r.tenant_id=@t AND r.pricing_condition_id=@condition ORDER BY r.valid_from,r.id
        """, ("condition",condition));

    public async Task<JsonElement> VersionSnapshot(Guid condition, Guid version) => (await Rows($"""
        SELECT ({VersionProjection})::text FROM {Versions} r
        WHERE r.tenant_id=@t AND r.pricing_condition_id=@condition AND r.id=@version
        """, ("condition",condition),("version",version))).Single();

    public async Task<object> AuditPage(Guid policy, bool conditions, PricingItemQuery query)
    {
        const string predicate = """
            FROM pricing.pricing_policy_audit_events r WHERE r.tenant_id=@t AND r.pricing_policy_id=@policy
                AND (@conditions OR r.resource IN ('pricing.policies','pricing.condition_groups'))
            """;
        (string,object?)[] args = [("policy",policy),("conditions",conditions)];
        var total = (long)(await Scalar($"SELECT count(*) {predicate}",args))!;
        var rows = await Rows($$"""
            SELECT (to_jsonb(r) || jsonb_build_object('actor_name',r.details->>'actor_name',
                'object_name',coalesce(r.details#>>'{object,name}',r.details#>>'{after,name}',r.details#>>'{before,name}'),
                'object_code',coalesce(r.details#>>'{object,code}',r.details#>>'{after,code}',r.details#>>'{before,code}')))::text
            {{predicate}} ORDER BY r.created_at DESC,r.id DESC LIMIT @limit OFFSET @offset
            """, [.. args,("limit",query.PageSize),("offset",((long)query.Page-1)*query.PageSize)]);
        return new { items = rows.Select(row => PricingAuditProjection.Row(row, false)).ToArray(), total, page=query.Page, pageSize=query.PageSize };
    }

    public Task<object> ConditionsPage(Guid policy, Guid? group, string inPolicy, PricingItemQuery query) =>
        Page(Conditions,$"{inPolicy} AND (@group::uuid IS NULL OR r.pricing_condition_group_id=@group::uuid) AND {Match}",
            "lower(r.name),r.id",query,$"""
            to_jsonb(r) || jsonb_build_object('has_published_versions',EXISTS (
              SELECT 1 FROM {Versions} h WHERE h.tenant_id=r.tenant_id AND h.pricing_condition_id=r.id AND h.published_at IS NOT NULL
            ),'version_summary',(
              SELECT jsonb_build_object('value',trim_scale(v.value)::text,'priority',v.priority,'status',v.status)
              FROM {Versions} v WHERE v.tenant_id=r.tenant_id AND v.pricing_condition_id=r.id
                AND (v.status='DRAFT' OR (v.status='PUBLISHED' AND daterange(v.valid_from,v.valid_to,'[)') @> @date::date))
              ORDER BY (v.status='PUBLISHED') DESC,v.updated_at DESC,v.created_at DESC,v.id
              LIMIT 1))
            """, ("policy",policy),("group",group),("search",query.Search),("date",query.Date));

    public async Task<object> CommercialCodes(string field, Guid brand, PricingItemQuery query)
    {
        // The only callers select one of the two fixed column names. Codes are distinct by exact value.
        var source = $"""
            FROM (SELECT DISTINCT {field} AS code FROM masterdata.catalog_item
                  WHERE tenant_id=@t AND brand_id=@brand AND {field} IS NOT NULL
                    AND (@search::text IS NULL OR strpos(lower({field} COLLATE "default"),lower(@search::text))>0)) r
            """;
        var args = new (string,object?)[] { ("brand",brand),("search",query.Search) };
        var total = (long)(await Scalar($"SELECT count(*) {source}",args))!;
        var items = await Rows($"SELECT jsonb_build_object('id',r.code,'code',r.code,'name',r.code)::text {source} ORDER BY r.code LIMIT @limit OFFSET @offset",
            [.. args,("limit",query.PageSize),("offset",((long)query.Page-1)*query.PageSize)]);
        return new { items,total,page=query.Page,pageSize=query.PageSize };
    }

    public async Task<JsonElement?> AtDate(Guid condition, DateOnly date) =>
        (await Rows($"SELECT ({VersionProjection})::text FROM {Versions} r WHERE r.tenant_id=@t AND r.pricing_condition_id=@condition " +
            "AND r.status='PUBLISHED' AND daterange(r.valid_from,r.valid_to,'[)') @> @date::date", ("condition",condition),("date",date)))
            .Select(row => (JsonElement?)row).SingleOrDefault();

    public static (string,object?)[] DraftParameters(ConditionDraft draft) =>
        [("type",draft.Type.ToString()),("calculation",draft.Calculation.ToString()),("value",draft.Value),("priority",draft.Priority),
            ("from",draft.Period.From),("to",draft.Period.To)];

    public Task<Guid> CreateVersion(Guid condition, ConditionDraft draft) => Insert($"""
        INSERT INTO {Versions}(tenant_id,pricing_condition_id,condition_type,calculation_type,value,priority,valid_from,valid_to)
        VALUES(@t,@condition,@type,@calculation,@value,@priority,@from::date,@to::date)
        """, [("condition",condition), .. DraftParameters(draft)]);

    public Task UpdateDraft(Guid version, ConditionDraft draft) => Execute($"""
        UPDATE {Versions} SET condition_type=@type,calculation_type=@calculation,value=@value,priority=@priority,valid_from=@from::date,valid_to=@to::date
        WHERE tenant_id=@t AND id=@id
        """,[("id",version), .. DraftParameters(draft)]);

    public async Task ReplaceCriteria(Guid version, PricingCriterion[] criteria)
    {
        await Execute($"DELETE FROM {Criteria} WHERE tenant_id=@t AND pricing_condition_version_id=@id",("id",version));
        if (criteria.Length == 0) return;
        try
        {
            await Execute($"""
                INSERT INTO {Criteria}(tenant_id,pricing_condition_version_id,price_list_id,brand_id,item_category_id,commercial_category_code,
                  commercial_family_code,item_id,item_nature,minimum_quantity,quantity_uom_id)
                SELECT @t,@id,c.* FROM jsonb_to_recordset(@criteria::jsonb) AS c(price_list_id uuid,brand_id uuid,item_category_id uuid,
                  commercial_category_code text,commercial_family_code text,item_id uuid,item_nature text,minimum_quantity numeric,quantity_uom_id uuid)
                """, ("id",version),("criteria",JsonSerializer.Serialize(criteria)));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ForeignKeyViolation)
        { throw new ApiException(400,"pricing_invalid_reference","criteria"); }
    }

    public async Task<Guid> Clone(Guid condition, Guid version, ValidityPeriod period)
    {
        var target = await Insert($"""
            INSERT INTO {Versions}(tenant_id,pricing_condition_id,condition_type,calculation_type,value,priority,valid_from,valid_to)
            SELECT tenant_id,pricing_condition_id,condition_type,calculation_type,value,priority,@from::date,@to::date
            FROM {Versions} WHERE tenant_id=@t AND pricing_condition_id=@condition AND id=@id
            """, ("condition",condition),("id",version),("from",period.From),("to",period.To));
        await Execute($"""
            INSERT INTO {Criteria}(tenant_id,pricing_condition_version_id,price_list_id,brand_id,item_category_id,commercial_category_code,
              commercial_family_code,item_id,item_nature,minimum_quantity,quantity_uom_id)
            SELECT tenant_id,@target,price_list_id,brand_id,item_category_id,commercial_category_code,commercial_family_code,item_id,item_nature,minimum_quantity,quantity_uom_id
            FROM {Criteria} WHERE tenant_id=@t AND pricing_condition_version_id=@id
            """, ("id",version),("target",target));
        return target;
    }

    public async Task Publish(Guid version, Guid actor)
    {
        try
        {
            await Execute($"UPDATE {Versions} SET status='PUBLISHED',published_by=@actor WHERE tenant_id=@t AND id=@id",("id",version),("actor",actor));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ExclusionViolation)
        { throw new ApiException(409,"pricing_period_overlap"); }
        catch (PostgresException ex) when (ex.ConstraintName == "pricing_condition_criteria_required")
        { throw new ApiException(400,"pricing_criteria_required","criteria"); }
    }

    public static Guid Key(JsonElement row, string field = "id") => row.GetProperty(field).GetGuid();
    public static long Revision(JsonElement row) => row.GetProperty("version").GetInt64();
    public static string Value(JsonElement row, string field) => row.GetProperty(field).GetString()!;
    public static bool IsNull(JsonElement row, string field) => row.GetProperty(field).ValueKind == JsonValueKind.Null;
    public static ValidityPeriod Period(JsonElement row) => new(DateOnly.ParseExact(Value(row,"valid_from"),"yyyy-MM-dd",CultureInfo.InvariantCulture),
        IsNull(row,"valid_to") ? null : DateOnly.ParseExact(Value(row,"valid_to"),"yyyy-MM-dd",CultureInfo.InvariantCulture));

    public async Task Audit(Guid actor, Guid? policy, string action, string resource, Guid id, object details)
    {
        if (policy.HasValue)
            await Execute($"""
                INSERT INTO {AuditEvents}(tenant_id,pricing_policy_id,actor_id,resource,record_id,action,details)
                VALUES(@t,@policy::uuid,@actor,@resource,@id,@action,@details::jsonb || jsonb_build_object('actor_name',(
                    SELECT concat_ws(' ',u.first_name,u.last_name) FROM foundation."user" u WHERE u.id=@actor)))
                """, ("policy",policy),("actor",actor),("resource",resource),("id",id),("action",action),("details",JsonSerializer.Serialize(details)));
        await db.Audit(actor,tenant,action,resource,id,details);
    }
}
