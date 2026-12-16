using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Shared.Validation;
using static Enginia360.Modules.DocumentManagement.Presentation.DocumentPermissions;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

internal sealed class DocumentAdminStore(AppDb db, Guid tenant)
{
    public static async Task<DocumentPage> Page(AppDb db, string select, int page, int pageSize, params (string Name, object? Value)[] parameters)
    {
        await using var command = await db.Command($"""
            WITH filtered AS NOT MATERIALIZED ({select}), page AS (
                SELECT item,sort_order FROM filtered ORDER BY sort_order LIMIT @limit OFFSET @offset
            )
            SELECT page.item, counts.total FROM (SELECT count(*) AS total FROM filtered) counts
            LEFT JOIN page ON true ORDER BY page.sort_order
            """, [.. parameters, ("limit", pageSize), ("offset", (page - 1L) * pageSize)]);
        var items = new List<JsonElement>();
        long total = 0;
        await using var rows = await command.ExecuteReaderAsync();
        while (await rows.ReadAsync())
        {
            total = rows.GetInt64(1);
            if (!rows.IsDBNull(0)) items.Add(JsonSerializer.Deserialize<JsonElement>(rows.GetString(0)));
        }
        return new(items.ToArray(), total);
    }

    public Task<DocumentPage> Search(string section, Guid? company, string? query, bool? active, Guid? series, int page, int pageSize)
    {
        var data = DocumentRows.For(section);
        return Page(db, $"""
            SELECT jsonb_build_object('id',d.id,{data.Columns}) item,
                   row_number() OVER (ORDER BY {data.Sort},d.id) sort_order
            FROM document.{data.Table} d {data.Joins}
            WHERE {Scope(section)}
              AND (@q::text IS NULL OR strpos(lower({data.Search}),lower(@q))>0)
              AND (@active::boolean IS NULL OR {data.Active}=@active)
              {(section is Sequences or Allocations ? "AND (@series::uuid IS NULL OR d.document_series_id=@series)" : "")}
            """, page, pageSize, ("tenant", tenant), ("company", company), ("q", query), ("active", active), ("series", series));
    }

    public async Task<JsonElement> Get(string section, Guid company, Guid id, bool locked = false)
    {
        var data = DocumentRows.For(section);
        var value = await db.Scalar($"""
            SELECT jsonb_build_object('id',d.id,{data.Columns}) FROM document.{data.Table} d {data.Joins}
            WHERE {Scope(section)} AND d.id=@id {(locked ? "FOR UPDATE OF d" : "")}
            """, ("tenant", tenant), ("company", company), ("id", id));
        return value is string json ? JsonSerializer.Deserialize<JsonElement>(json) : throw new ApiException(404, "not_found");
    }

    private static string Scope(string section) => section switch
    {
        Types => "true",
        Sequences => "d.tenant_id=@tenant AND s.company_id=@company",
        _ => "d.tenant_id=@tenant AND d.company_id=@company"
    };

    public async Task<Guid> Insert(string section, Guid company, params (string Name, object? Value)[] fields)
    {
        var data = DocumentRows.For(section);
        return (Guid)(await db.Scalar($"""
            INSERT INTO document.{data.Table}(tenant_id,company_id,{string.Join(',', fields.Select(x => x.Name))})
            VALUES (@tenant,@company,{string.Join(',', fields.Select(x => Parameter(x.Name)))}) RETURNING id
            """, [.. fields, ("tenant", tenant), ("company", company)]))!;
    }

    public async Task Update(string section, Guid company, Guid id, long version, params (string Name, object? Value)[] fields)
    {
        var data = DocumentRows.For(section);
        var changes = string.Concat(fields.Select(x => $"{x.Name}={Parameter(x.Name)},"));
        Check.Require(await db.Execute($"""
            UPDATE document.{data.Table} d SET {changes}version=version+1,updated_at=now()
            WHERE {Scope(section)} AND d.id=@id AND d.version=@version
            """, [.. fields, ("tenant", tenant), ("company", company), ("id", id), ("version", version)]) == 1, 409, "stale_version");
    }

    public async Task Delete(string section, Guid company, Guid id, long version)
    {
        var data = DocumentRows.For(section);
        Check.Require(await db.Execute($"""
            DELETE FROM document.{data.Table} d WHERE {Scope(section)} AND d.id=@id AND d.version=@version
            """, ("tenant", tenant), ("company", company), ("id", id), ("version", version)) == 1, 409, "stale_version");
    }

    private static string Parameter(string column) => "@" + column + (column switch
    {
        var value when value.EndsWith("_id", StringComparison.Ordinal) => "::uuid",
        "valid_from" or "valid_to" => "::date",
        "numbering_trigger" => "::text",
        "customization" => "::jsonb",
        _ => ""
    });

    public async Task<(string Context, string Mode)> Type(Guid id)
    {
        await using var command = await db.Command("SELECT commercial_context_type,numbering_mode FROM document.document_types WHERE id=@id", ("id", id));
        await using var row = await command.ExecuteReaderAsync();
        if (!await row.ReadAsync()) throw new ApiException(400, "document_invalid_field", "documentTypeId");
        return (row.GetString(0), row.GetString(1));
    }

    public async Task<Guid> ParentType(Guid company, Guid setting)
    {
        if (await db.Scalar("""
            SELECT document_type_id FROM document.company_document_settings
            WHERE tenant_id=@tenant AND company_id=@company AND id=@setting
            """, ("tenant", tenant), ("company", company), ("setting", setting)) is Guid type) return type;
        throw new ApiException(400, "document_invalid_field", "companyDocumentSettingId");
    }

    public async Task<Guid?> ValidateDefault(Guid company, Guid type, Guid series, string context, Guid? organization)
    {
        var condition = (organization, context) switch
        {
            (not null, "SALES" or "PURCHASE") => $"""
                AND (NOT EXISTS (SELECT 1 FROM document.{LinkTable(context)} link WHERE link.tenant_id=d.tenant_id AND link.document_series_id=d.id)
                     OR EXISTS (SELECT 1 FROM document.{LinkTable(context)} link WHERE link.tenant_id=d.tenant_id
                                  AND link.document_series_id=d.id AND link.{LinkId(context)}=@organization))
                """,
            _ => ""
        };
        await using var command = await db.Command($"""
            SELECT d.site_id FROM document.document_series d WHERE d.tenant_id=@tenant
                AND d.company_id=@company AND d.document_type_id=@type AND d.id=@series {condition}
            """, ("tenant", tenant), ("company", company), ("type", type), ("series", series), ("organization", organization));
        await using var row = await command.ExecuteReaderAsync();
        Check.Require(await row.ReadAsync(), 400, "document_invalid_default_series");
        return row.IsDBNull(0) ? null : row.GetGuid(0);
    }

    public async Task<Guid[]> PurchasingDefaults(Guid series)
    {
        await using var command = await db.Command("""
            SELECT purchasing_organization_id FROM document.purchasing_organization_document_settings
            WHERE tenant_id=@tenant AND default_series_id=@series ORDER BY purchasing_organization_id
            """, ("tenant", tenant), ("series", series));
        var result = new List<Guid>();
        await using var rows = await command.ExecuteReaderAsync();
        while (await rows.ReadAsync()) result.Add(rows.GetGuid(0));
        return result.ToArray();
    }

    public async Task EnsureCompatibleDefaults(Guid series, string context, Guid[] organizations)
    {
        if (organizations.Length == 0) return;
        var table = context == "SALES" ? "sales_organization_document_settings" : "purchasing_organization_document_settings";
        Check.Require(await db.Scalar($"""
            SELECT EXISTS (SELECT 1 FROM document.{table} WHERE tenant_id=@tenant AND default_series_id=@series
                AND NOT ({LinkId(context)}=ANY(@organizations::uuid[])))
            """, ("tenant", tenant), ("series", series), ("organizations", organizations)) is false,
            409, "document_series_default_in_use");
    }

    public Task<int> ReplaceOrganizations(Guid company, Guid type, Guid series, string context, Guid[] organizations)
    {
        if (context == "NONE") return Task.FromResult(0);
        return db.Execute($"""
            DELETE FROM document.{LinkTable(context)} WHERE tenant_id=@tenant AND company_id=@company AND document_series_id=@series
                AND NOT ({LinkId(context)}=ANY(@organizations::uuid[]));
            INSERT INTO document.{LinkTable(context)}(tenant_id,company_id,document_type_id,document_series_id,{LinkId(context)})
            SELECT @tenant,@company,@type,@series,org FROM unnest(@organizations::uuid[]) org
            ON CONFLICT (document_series_id,{LinkId(context)}) DO NOTHING
            """, ("tenant", tenant), ("company", company), ("type", type), ("series", series), ("organizations", organizations));
    }

    private static string LinkTable(string context) => context switch
    {
        "SALES" => "document_series_sales_organizations", "PURCHASE" => "document_series_purchasing_organizations",
        _ => throw new ArgumentOutOfRangeException(nameof(context))
    };

    private static string LinkId(string context) => context switch
    {
        "SALES" => "sales_organization_id", "PURCHASE" => "purchasing_organization_id",
        _ => throw new ArgumentOutOfRangeException(nameof(context))
    };

    public Task<DocumentPage> Options(string section, string kind, Guid company, Guid? type, Guid? site, string? query, int page, int pageSize)
    {
        var context = section switch { Sales => "SALES", Purchasing => "PURCHASE", _ => null };
        var includeInactive = section is Sequences or Allocations;
        var (source, filter, code, name, extra) = kind switch
        {
            "types" => ("document.document_types d", "d.is_active", "d.code", "d.name", ", 'commercialContextType',d.commercial_context_type,'numberingMode',d.numbering_mode"),
            "series" => ("document.document_series d JOIN document.document_types t ON t.id=d.document_type_id", """
                d.tenant_id=@tenant AND d.company_id=@company AND (@includeInactive OR d.is_active)
                AND (@type::uuid IS NULL OR d.document_type_id=@type) AND (@site::uuid IS NULL OR d.site_id IS NULL OR d.site_id=@site)
                AND (@context::text IS NULL OR t.commercial_context_type=@context)
                """, "d.code", "d.name", ", 'documentTypeId',d.document_type_id,'siteId',d.site_id,'isActive',d.is_active"),
            "company-settings" => ("document.company_document_settings d JOIN document.document_types t ON t.id=d.document_type_id", """
                d.tenant_id=@tenant AND d.company_id=@company AND (@type::uuid IS NULL OR d.document_type_id=@type)
                AND (@context::text IS NULL OR t.commercial_context_type=@context)
                """, "t.code", "t.name", ", 'documentTypeId',d.document_type_id,'commercialContextType',t.commercial_context_type,'numberingMode',t.numbering_mode"),
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        };
        return Page(db, $"""
            SELECT jsonb_build_object('id',d.id,'code',{code},'name',{name}{extra}) item,
                   row_number() OVER (ORDER BY lower({name}),{code},d.id) sort_order FROM {source}
            WHERE {filter} AND (@q::text IS NULL OR strpos(lower(concat_ws(' ',{code},{name})),lower(@q))>0)
            """, page, pageSize, ("tenant", tenant), ("company", company), ("type", type), ("site", site), ("q", query),
            ("includeInactive", includeInactive), ("context", context));
    }
}
