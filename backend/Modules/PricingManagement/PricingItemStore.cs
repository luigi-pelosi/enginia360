using System.Globalization;
using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using Npgsql;

namespace Enginia360.Modules.PricingManagement;

internal sealed class PricingItemStore(AppDb db, Guid tenant, Guid list)
{
    private (string, object?)[] Scope => [("t", tenant), ("list", list)];
    private const string ItemScope = "i.tenant_id=@t AND i.price_list_id=@list";
    private const string ItemFrom = """
        FROM pricing.price_list_items i
        JOIN masterdata.catalog_item a ON a.tenant_id=i.tenant_id AND a.id=i.item_id
        JOIN masterdata.catalog_unit_of_measure u ON u.tenant_id=i.tenant_id AND u.id=i.unit_of_measure_id
        """;
    private const string ItemSelect = """
        SELECT jsonb_build_object('id',i.id,'version',i.version,'item_id',i.item_id,'item_code',a.code,'item_name',a.name,
            'unit_of_measure_id',u.id,'unit_code',u.code,'unit_name',u.name,'base_price',p.base_price,
            'base_price_quantity',p.base_price_quantity,'tier_count',coalesce(p.tier_count,0))::text
        """;
    private const string AtDate = "v.status='PUBLISHED' AND v.valid_from<=@date::date AND (v.valid_to IS NULL OR @date::date<v.valid_to)";
    private const string EffectivePrice = $"""
        LEFT JOIN LATERAL (
            SELECT max(trim_scale(t.price)::text) FILTER (WHERE t.minimum_quantity=0) AS base_price,
                   max(trim_scale(t.price_quantity)::text) FILTER (WHERE t.minimum_quantity=0) AS base_price_quantity, count(*) AS tier_count
            FROM pricing.price_list_item_versions v JOIN pricing.price_list_item_tiers t ON t.tenant_id=v.tenant_id AND t.price_list_item_version_id=v.id
            WHERE v.tenant_id=i.tenant_id AND v.price_list_item_id=i.id AND {AtDate}) p ON true
        """;
    private static string VersionSelect(bool audit = false) => $$"""
        SELECT jsonb_build_object('id',v.id,'valid_from',v.valid_from,'valid_to',v.valid_to,'status',v.status,
            'validity',CASE WHEN v.status<>'PUBLISHED' THEN NULL WHEN @date::date<v.valid_from THEN 'FUTURE'
                     WHEN v.valid_to<=@date::date THEN 'EXPIRED' ELSE 'CURRENT' END,
            'published_at',v.published_at,'published_by',v.published_by,'tiers',coalesce((
                SELECT jsonb_agg(jsonb_build_object('minimum_quantity',trim_scale(t.minimum_quantity)::text,
                    'price',trim_scale(t.price)::text,'price_quantity',trim_scale(t.price_quantity)::text) ORDER BY t.minimum_quantity)
                FROM pricing.price_list_item_tiers t WHERE t.tenant_id=v.tenant_id AND t.price_list_item_version_id=v.id),'[]'::jsonb),
            'commercial_category_code',{{(audit ? "v.commercial_category_code" : "CASE WHEN v.status='DRAFT' THEN a.commercial_category_code ELSE v.commercial_category_code END")}},
            'commercial_family_code',{{(audit ? "v.commercial_family_code" : "CASE WHEN v.status='DRAFT' THEN a.commercial_family_code ELSE v.commercial_family_code END")}})::text
        FROM pricing.price_list_item_versions v
        LEFT JOIN pricing.price_list_items i ON v.status='DRAFT' AND (i.tenant_id,i.id)=(v.tenant_id,v.price_list_item_id)
        LEFT JOIN masterdata.catalog_item a ON (a.tenant_id,a.id)=(i.tenant_id,i.item_id)
        WHERE v.tenant_id=@t AND v.price_list_item_id=@item
        """;

    private static string Iso(DateOnly date) => date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    private (string, object?)[] ItemArgs(Guid item) => [.. Scope, ("item", item)];
    private (string, object?)[] VersionArgs(Guid item, Guid id) => [.. ItemArgs(item), ("id", id)];
    private async Task<JsonElement[]> JsonRows(string sql, params (string, object?)[] args)
    {
        await using var cmd = await db.Command(sql, args);
        await using var reader = await cmd.ExecuteReaderAsync();
        var result = new List<JsonElement>();
        while (await reader.ReadAsync()) result.Add(JsonSerializer.Deserialize<JsonElement>(reader.GetString(0)));
        return result.ToArray();
    }

    private async Task<object> Page(string select, string from, string order, PricingItemQuery query, params (string, object?)[] args)
    {
        var total = (long)(await db.Scalar($"SELECT count(*) {from}", args))!;
        var items = await JsonRows($"{select} {from} ORDER BY {order} LIMIT @limit OFFSET @offset",
            [.. args, ("limit", query.PageSize), ("offset", ((long)query.Page-1)*query.PageSize)]);
        return new { items, total, page = query.Page, pageSize = query.PageSize };
    }

    public Task<object> Search(PricingItemQuery query) => Page(ItemSelect,
        $"{ItemFrom} {EffectivePrice} WHERE {ItemScope} AND {Enginia360.Modules.Catalog.CatalogPricingEligibilityReader.MatchSearch("a")}",
        "lower(a.name),lower(u.code),i.id", query, [.. Scope, ("date", Iso(query.Date)), ("search", query.Search)]);

    public async Task<object> AuditPage(PricingItemQuery query)
    {
        const string scope = "FROM pricing.price_list_item_audit_events WHERE tenant_id=@t AND price_list_id=@list";
        var total = (long)(await db.Scalar($"SELECT count(*) {scope}", Scope))!;
        var items = await JsonRows($$"""
        SELECT jsonb_build_object('id',a.id,'price_list_item_id',a.price_list_item_id,'actor_id',a.actor_id,
            'actor_name',coalesce(a.details#>>'{display,actor_name}', u.first_name || ' ' || u.last_name),
            'item_code',coalesce(a.details#>>'{display,item_code}', historical.item->>'item_code'),
            'item_name',coalesce(a.details#>>'{display,item_name}', historical.item->>'item_name'),
            'action',a.action,'details',a.details,'created_at',a.created_at)::text
        FROM (SELECT * {{scope}} ORDER BY created_at DESC,id DESC LIMIT @limit OFFSET @offset) a
        LEFT JOIN foundation."user" u ON u.id=a.actor_id AND
            NOT (a.details ? 'display') AND
            (u.tenant_id=a.tenant_id OR (u.tenant_id IS NULL AND u.is_super_admin))
        LEFT JOIN LATERAL (
            -- Legacy item snapshots were only present on create/delete. Never infer identity from version snapshots.
            SELECT snapshot.item
            FROM pricing.price_list_item_audit_events h
            CROSS JOIN LATERAL (SELECT CASE h.action WHEN 'create' THEN h.details->'item' WHEN 'delete' THEN h.details->'before' END AS item) snapshot
            WHERE NOT (a.details ? 'display') AND h.tenant_id=a.tenant_id AND h.price_list_id=a.price_list_id
                AND h.price_list_item_id=a.price_list_item_id AND h.action IN ('create','delete')
                AND snapshot.item->>'id'=a.price_list_item_id::text
            ORDER BY (h.id=a.id) DESC,h.created_at,h.id LIMIT 1
        ) historical ON true
        ORDER BY a.created_at DESC,a.id DESC
        """, [.. Scope, ("limit", query.PageSize), ("offset", ((long)query.Page-1)*query.PageSize)]);
        return new { items = items.Select(row => PricingAuditProjection.Row(row, true)).ToArray(), total, page = query.Page, pageSize = query.PageSize };
    }

    public async Task<JsonElement> Item(Guid id, DateOnly date) => (await JsonRows(
        $"{ItemSelect} {ItemFrom} {EffectivePrice} WHERE {ItemScope} AND i.id=@item", [.. ItemArgs(id), ("date", Iso(date))]))
        .Select(x => (JsonElement?)x).SingleOrDefault() ?? throw new ApiException(404, "not_found");

    public async Task<PriceListItem> Find(Guid item, bool locked = false)
    {
        await using var cmd = await db.Command($"SELECT i.id,i.item_id,i.unit_of_measure_id,i.version FROM pricing.price_list_items i WHERE {ItemScope} AND i.id=@item" + (locked ? " FOR UPDATE" : ""), ItemArgs(item));
        await using var reader = await cmd.ExecuteReaderAsync();
        return await reader.ReadAsync() ? new(reader.GetGuid(0),reader.GetGuid(1),reader.GetGuid(2),reader.GetInt64(3)) : throw new ApiException(404, "not_found");
    }

    public Task<JsonElement[]> Versions(Guid item, DateOnly date) =>
        JsonRows(VersionSelect() + " ORDER BY v.valid_from DESC,v.created_at DESC,v.id", [.. ItemArgs(item), ("date", Iso(date))]);

    public Task<JsonElement[]> VersionSnapshots(Guid item, DateOnly date) =>
        JsonRows(VersionSelect(true) + " ORDER BY v.valid_from,v.id", [.. ItemArgs(item), ("date", Iso(date))]);

    public async Task<JsonElement> Version(Guid item, Guid id, DateOnly date, bool audit = false) => (await JsonRows(VersionSelect(audit) + " AND v.id=@id",
        [.. VersionArgs(item,id), ("date", Iso(date))])).Select(x => (JsonElement?)x).SingleOrDefault() ?? throw new ApiException(404, "not_found");

    public async Task<JsonElement?> ApplicableVersion(Guid item, DateOnly date) =>
        (await JsonRows(VersionSelect() + " AND " + AtDate, [.. ItemArgs(item), ("date", Iso(date))])).Select(x => (JsonElement?)x).SingleOrDefault();

    public async Task<PriceListItemVersion> LoadVersion(Guid item, Guid id)
    {
        await using var cmd = await db.Command("SELECT valid_from,valid_to,status FROM pricing.price_list_item_versions WHERE tenant_id=@t AND price_list_item_id=@item AND id=@id", VersionArgs(item,id));
        await using var reader = await cmd.ExecuteReaderAsync();
        return await reader.ReadAsync()
            ? new(id, new(reader.GetFieldValue<DateOnly>(0), reader.IsDBNull(1) ? null : reader.GetFieldValue<DateOnly>(1)), Enum.Parse<PriceListItemVersionStatus>(reader.GetString(2)))
            : throw new ApiException(404, "not_found");
    }

    public async Task<Guid> Create(Guid article, Guid unit)
    {
        var id = await db.Scalar("""
            INSERT INTO pricing.price_list_items(tenant_id,price_list_id,item_id,unit_of_measure_id)
            VALUES(@t,@list,@article,@unit) ON CONFLICT(price_list_id,item_id,unit_of_measure_id) DO NOTHING RETURNING id
            """, [.. Scope, ("article", article), ("unit", unit)]);
        return id is Guid created ? created : throw new ApiException(409, "pricing_duplicate_item");
    }

    public Task Touch(Guid item) => db.Execute("UPDATE pricing.price_list_items SET version=version+1 WHERE tenant_id=@t AND price_list_id=@list AND id=@item", ItemArgs(item));

    public async Task Remove(Guid item)
    {
        var everPublished = await db.Scalar("SELECT EXISTS(SELECT 1 FROM pricing.price_list_item_versions WHERE tenant_id=@t AND price_list_item_id=@item AND published_at IS NOT NULL)", ItemArgs(item));
        Check.Require(everPublished is false, 409, "pricing_item_has_published_versions");
        await db.Execute("""
            DELETE FROM pricing.price_list_item_tiers t USING pricing.price_list_item_versions v
            WHERE t.tenant_id=@t AND v.tenant_id=t.tenant_id AND t.price_list_item_version_id=v.id AND v.price_list_item_id=@item;
            DELETE FROM pricing.price_list_item_versions WHERE tenant_id=@t AND price_list_item_id=@item;
            DELETE FROM pricing.price_list_items WHERE tenant_id=@t AND price_list_id=@list AND id=@item;
            """, ItemArgs(item));
    }

    public async Task<Guid> CreateVersion(Guid item, ValidityPeriod period) => (Guid)(await db.Scalar("""
        INSERT INTO pricing.price_list_item_versions(tenant_id,price_list_item_id,valid_from,valid_to)
        VALUES(@t,@item,@from::date,@to::date) RETURNING id
        """, [.. ItemArgs(item), ("from", Iso(period.From)), ("to", period.To is DateOnly end ? Iso(end) : null)]))!;

    public Task UpdatePeriod(Guid item, Guid id, ValidityPeriod period) => db.Execute("""
        UPDATE pricing.price_list_item_versions SET valid_from=@from::date,valid_to=@to::date
        WHERE tenant_id=@t AND price_list_item_id=@item AND id=@id
        """, [.. VersionArgs(item,id), ("from", Iso(period.From)), ("to", period.To is DateOnly end ? Iso(end) : null)]);

    public async Task ReplaceTiers(Guid id, PriceListItemTier[] tiers)
    {
        var args = new (string, object?)[] { ("t", tenant), ("id", id) };
        await db.Execute("DELETE FROM pricing.price_list_item_tiers WHERE tenant_id=@t AND price_list_item_version_id=@id", args);
        if (tiers.Length > 0)
            await db.Execute("""
                INSERT INTO pricing.price_list_item_tiers(tenant_id,price_list_item_version_id,minimum_quantity,price,price_quantity)
                SELECT @t,@id,x.minimum,x.price,x.quantity FROM unnest(@minimum::numeric[],@price::numeric[],@quantity::numeric[]) x(minimum,price,quantity)
                """, [.. args, ("minimum", tiers.Select(x=>x.MinimumQuantity).ToArray()), ("price", tiers.Select(x=>x.Price).ToArray()),
                    ("quantity", tiers.Select(x=>x.PriceQuantity).ToArray())]);
    }

    public async Task Publish(Guid item, PriceListItemVersion version, Guid actor)
    {
        var args = VersionArgs(item, version.Id);
        var tiers = new List<PriceListItemTier>();
        await using (var cmd = await db.Command("SELECT minimum_quantity,price,price_quantity FROM pricing.price_list_item_tiers WHERE tenant_id=@t AND price_list_item_version_id=@id ORDER BY minimum_quantity", args))
        await using (var reader = await cmd.ExecuteReaderAsync())
            while (await reader.ReadAsync()) tiers.Add(new(reader.GetDecimal(0),reader.GetDecimal(1),reader.GetDecimal(2)));
        var overlaps = (bool)(await db.Scalar("""
            SELECT EXISTS(SELECT 1 FROM pricing.price_list_item_versions
                WHERE tenant_id=@t AND price_list_item_id=@item AND status='PUBLISHED'
                  AND daterange(valid_from,valid_to,'[)') && daterange(@from::date,@to::date,'[)'))
            """, [.. args, ("from", Iso(version.Period.From)), ("to", version.Period.To is DateOnly end ? Iso(end) : null)]))!;
        PriceListItem.ValidatePublication(tiers, overlaps);
        try
        {
            await db.Execute("""
                UPDATE pricing.price_list_item_versions SET status='PUBLISHED',published_at=clock_timestamp(),published_by=@actor
                WHERE tenant_id=@t AND price_list_item_id=@item AND id=@id
                """, [.. args, ("actor", actor)]);
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ExclusionViolation)
        { throw new ApiException(409, "pricing_period_overlap"); }
    }

    public Task Cancel(Guid item, Guid id) => db.Execute("UPDATE pricing.price_list_item_versions SET status='CANCELLED' WHERE tenant_id=@t AND price_list_item_id=@item AND id=@id", VersionArgs(item,id));

    public async Task<Guid> Clone(Guid item, Guid source, ValidityPeriod period)
    {
        var target = await CreateVersion(item, period);
        await db.Execute("""
            INSERT INTO pricing.price_list_item_tiers(tenant_id,price_list_item_version_id,minimum_quantity,price,price_quantity)
            SELECT @t,@target,minimum_quantity,price,price_quantity FROM pricing.price_list_item_tiers
            WHERE tenant_id=@t AND price_list_item_version_id=@source
            """, ("t", tenant), ("target", target), ("source", source));
        return target;
    }

    public async Task Audit(User actor, Guid item, JsonElement itemSnapshot, string action, object details)
    {
        var display = JsonSerializer.Serialize(new { actor_name = actor.FullName,
            item_code = itemSnapshot.GetProperty("item_code").GetString(), item_name = itemSnapshot.GetProperty("item_name").GetString() });
        await db.Execute("""
            INSERT INTO pricing.price_list_item_audit_events(tenant_id,price_list_id,price_list_item_id,actor_id,action,details)
            VALUES(@t,@list,@item,@actor,@action,@details::jsonb || jsonb_build_object('display',@display::jsonb))
            """, [.. ItemArgs(item), ("actor", actor.Id), ("action", action), ("details", JsonSerializer.Serialize(details)), ("display", display)]);
        await db.Audit(actor.Id, tenant, action, "pricing.price_list_items", item, details);
    }
}
