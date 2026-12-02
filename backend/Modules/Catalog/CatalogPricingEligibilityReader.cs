using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.PricingManagement;
using Enginia360.Shared.Validation;
using System.Text.Json;

namespace Enginia360.Modules.Catalog;

internal sealed class CatalogPricingEligibilityReader(AppDb db) : ItemPricingEligibilityReader
{
    internal static string MatchSearch(string alias) => $"""
        (@search::text IS NULL OR strpos(lower({alias}.name),lower(@search))>0
         OR strpos(lower({alias}.code),lower(@search))>0 OR EXISTS (
            SELECT 1 FROM masterdata.catalog_item_identifier x
            WHERE x.tenant_id={alias}.tenant_id AND x.item_id={alias}.id
              AND (strpos(lower(x.value),lower(@search))>0 OR strpos(lower(x.normalized_value),lower(@search))>0)))
        """;
    internal const string Eligible = """
        FROM masterdata.catalog_item i
        JOIN masterdata.catalog_item_company c ON c.tenant_id=i.tenant_id AND c.item_id=i.id AND c.company_id=@company
        WHERE i.tenant_id=@tenant AND i.status='ACTIVE' AND c.is_enabled
          AND CASE WHEN @sale THEN c.is_sellable ELSE c.is_purchasable END
        """;

    internal const string Units = """
        FROM masterdata.catalog_unit_of_measure u
        WHERE u.tenant_id=i.tenant_id AND u.is_active AND (u.id=i.base_uom_id OR EXISTS (
            SELECT 1 FROM masterdata.catalog_item_unit a WHERE a.tenant_id=i.tenant_id AND a.item_id=i.id AND a.uom_id=u.id AND a.is_active))
        """;

    public async Task Require(Guid tenant, Guid company, PriceListDirection direction, Guid item, Guid unit)
    {
        // Condivide il lock con le mutazioni di Catalogo fino al commit Pricing.
        await db.Execute("SELECT pg_advisory_xact_lock(hashtextextended('catalog:'||@tenant::text,0))", ("tenant", tenant));
        var result = (int)(await db.Scalar($"""
            SELECT coalesce((SELECT CASE WHEN EXISTS(SELECT 1 {Units} AND u.id=@unit) THEN 2 ELSE 1 END
                             {Eligible} AND i.id=@item),0)
            """, ("tenant", tenant), ("company", company), ("sale", direction == PriceListDirection.SALE), ("item", item), ("unit", unit)))!;
        if (result == 0) throw new ApiException(400, "pricing_item_ineligible", "item_id");
        if (result != 2) throw new ApiException(400, "pricing_unit_ineligible", "unit_of_measure_id");
    }

    public async Task<object> Search(Guid tenant, Guid company, PriceListDirection direction, PricingItemQuery query)
    {
        var filter = $"""
            {Eligible} AND EXISTS(SELECT 1 {Units})
            AND {MatchSearch("i")}
            """;
        (string, object?)[] args = [("tenant", tenant), ("company", company), ("sale", direction == PriceListDirection.SALE), ("search", query.Search)];
        var total = (long)(await db.Scalar($"SELECT count(*) {filter}", args))!;
        await using var cmd = await db.Command($"""
            SELECT jsonb_build_object('id',i.id,'code',i.code,'name',i.name,'units',(
                SELECT jsonb_agg(jsonb_build_object('id',u.id,'code',u.code,'name',u.name) ORDER BY lower(u.code),u.id) {Units}))::text
            {filter} ORDER BY lower(i.name),i.id LIMIT @limit OFFSET @offset
            """, [.. args, ("limit", query.PageSize), ("offset", ((long)query.Page - 1) * query.PageSize)]);
        var items = new List<JsonElement>();
        await using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync()) items.Add(JsonSerializer.Deserialize<JsonElement>(reader.GetString(0)));
        return new { items, total, page = query.Page, pageSize = query.PageSize };
    }
}
