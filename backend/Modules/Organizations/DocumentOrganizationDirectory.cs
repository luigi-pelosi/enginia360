using Enginia360.Infrastructure.Persistence;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.Organizations;

// Eleggibilità operativa di struttura, non autorizzazione dell'utente né accesso amministrativo.
public static class DocumentOrganizationDirectory
{
    public sealed record Item(Guid Id, string Name, string? Code);
    public sealed record SearchResult(IReadOnlyList<Item> Items, long Total);

    public static async Task<bool> IsEligible(AppDb db, Guid tenant, Guid company, string kind, Guid id,
        Guid? site = null, bool requireSiteCoverage = false)
    {
        var from = Source(kind);
        return await db.Scalar($"""
            SELECT EXISTS (SELECT 1 {from} {Scope} AND o.id=@id)
            """, ("tenant", tenant), ("company", company), ("id", id), ("site", site),
            ("requireSite", requireSiteCoverage)) is true;
    }

    public static Task<bool> IsCompanyEligible(AppDb db, Guid tenant, Guid company) => CompanyEligible(db, tenant, company);

    private static async Task<bool> CompanyEligible(AppDb db, Guid tenant, Guid company) => await db.Scalar($"""
        SELECT EXISTS (SELECT 1 FROM foundation.tenant t JOIN foundation.company c ON c.tenant_id=t.id
                       {Scope})
        """, ("tenant", tenant), ("company", company), ("site", null)) is true;

    public static async Task<SearchResult> Search(AppDb db, Guid tenant, Guid company, string kind, string query,
        int page, int pageSize, Guid? site = null)
    {
        Check.Require(page >= 1 && pageSize is >= 1 and <= 100 && query is { Length: <= 200 } && !query.Contains('\0'));
        var from = Source(kind);
        // Lo stesso insieme autorizzabile alimenta sia il totale sia la pagina, anche se vuota.
        await using var command = await db.Command($"""
            WITH eligible AS MATERIALIZED (
                SELECT o.id,o.name,o.code
                {from} {Scope}
                  AND (@query='' OR strpos(lower(o.name),lower(@query))>0
                       OR strpos(lower(coalesce(o.code,'')),lower(@query))>0)
            ), page AS (
                SELECT id,name,code FROM eligible ORDER BY lower(name),name,id LIMIT @limit OFFSET @offset
            )
            SELECT p.id,p.name,p.code,n.total
            FROM (SELECT count(*) AS total FROM eligible) n LEFT JOIN page p ON true
            ORDER BY lower(p.name),p.name,p.id
            """, ("tenant", tenant), ("company", company), ("site", site), ("requireSite", false),
            ("query", query!.Trim()), ("limit", pageSize), ("offset", (page - 1L) * pageSize));
        var items = new List<Item>();
        long total = 0;
        await using var rows = await command.ExecuteReaderAsync();
        while (await rows.ReadAsync())
        {
            total = rows.GetInt64(3);
            if (!rows.IsDBNull(0)) items.Add(new(rows.GetGuid(0), rows.GetString(1), rows.IsDBNull(2) ? null : rows.GetString(2)));
        }
        return new(items, total);
    }

    private const string Parent = """
        FROM foundation.tenant t JOIN foundation.company c ON c.tenant_id=t.id
        """;

    private const string Scope = """
        WHERE t.id=@tenant AND t.is_enabled AND c.id=@company AND c.is_enabled
          AND (@site::uuid IS NULL OR EXISTS (SELECT 1 FROM foundation.site s
                WHERE s.tenant_id=t.id AND s.company_id=c.id AND s.id=@site AND s.is_enabled))
        """;

    private static string Source(string kind) => Parent + " " + (kind switch
    {
        "sites" => """
            JOIN foundation.site o ON o.tenant_id=t.id AND o.company_id=c.id AND o.is_enabled
                AND (@site::uuid IS NULL OR o.id=@site)
            """,
        "sales-organizations" => """
            JOIN foundation.sales_organization o ON o.tenant_id=t.id AND o.company_id=c.id AND o.is_enabled
            """,
        "purchasing-organizations" => """
            JOIN foundation.purchasing_organization_company coverage ON coverage.tenant_id=t.id AND coverage.company_id=c.id
                AND (coverage.site_scope='all_sites' OR (coverage.site_scope='selected_sites' AND (
                    (@site::uuid IS NULL AND NOT @requireSite) OR EXISTS (
                        SELECT 1 FROM foundation.purchasing_organization_site s
                        WHERE s.tenant_id=t.id AND s.company_id=c.id
                          AND s.purchasing_organization_id=coverage.purchasing_organization_id AND s.site_id=@site))))
            JOIN foundation.purchasing_organization o ON o.tenant_id=t.id AND o.id=coverage.purchasing_organization_id AND o.is_enabled
            """,
        _ => throw new ApiException(400, "document_organization_kind_invalid")
    });
}
