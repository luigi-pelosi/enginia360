using Enginia360.Infrastructure.Persistence;
using Enginia360.Shared.Validation;
using Npgsql;

namespace Enginia360.Modules.PricingManagement;

internal sealed record PricingPage(IReadOnlyList<PriceList> items, long total, int page, int pageSize);
internal sealed record PricingCurrency(string code, string name, bool is_enabled);

internal sealed class PricingStore(AppDb db, Guid tenant)
{
    private const string Columns = "id,tenant_id,company_id,code,name,description,direction,currency_code,price_basis,status,first_activated_at,version,created_at,updated_at";
    private const string Table = "pricing.price_lists";
    private static PriceList Read(NpgsqlDataReader r) => new(r.GetGuid(0), r.GetGuid(1), r.GetGuid(2), r.GetString(3), r.GetString(4),
        Text(r, 5), r.GetString(6), r.GetString(7), r.GetString(8), r.GetString(9), Date(r, 10), r.GetInt64(11), r.GetDateTime(12), r.GetDateTime(13));
    private static string? Text(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetString(i);
    private static DateTime? Date(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetDateTime(i);
    private static Guid? Id(NpgsqlDataReader r, int i) => r.IsDBNull(i) ? null : r.GetGuid(i);

    private async Task<PriceList?> Single(string sql, params (string, object?)[] args)
    {
        await using var cmd = await db.Command(sql, args);
        await using var rows = await cmd.ExecuteReaderAsync();
        return await rows.ReadAsync() ? Read(rows) : null;
    }

    public Task<PriceList?> Find(Guid id, Guid[] companies, bool locked = false, bool share = false) => Single(
        $"SELECT {Columns} FROM {Table} WHERE tenant_id=@t AND company_id=ANY(@companies) AND id=@id" + (locked ? " FOR UPDATE" : share ? " FOR SHARE" : ""),
        ("t", tenant), ("companies", companies), ("id", id));

    public async Task<PricingPage> Search(Guid[] companies, PricingQuery query, bool activeOnly = false)
    {
        const string predicate = """
            WHERE tenant_id=@t AND company_id=ANY(@companies)
              AND (@direction::text IS NULL OR direction=@direction)
              AND (@currency::text IS NULL OR currency_code=@currency)
              AND (@status::text IS NULL OR status=@status)
              AND (@search::text IS NULL OR strpos(lower(code),lower(@search))>0 OR strpos(lower(name),lower(@search))>0)
            """;
        (string, object?)[] filter = [("t", tenant), ("companies", companies), ("direction", query.Direction?.ToString()),
            ("currency", query.CurrencyCode), ("status", (activeOnly ? PriceListStatus.ACTIVE : query.Status)?.ToString()), ("search", query.Search)];
        var total = (long)(await db.Scalar($"SELECT count(*) FROM {Table} {predicate}", filter))!;
        var items = new List<PriceList>();
        await using var cmd = await db.Command($"SELECT {Columns} FROM {Table} {predicate} ORDER BY lower(code),id LIMIT @limit OFFSET @offset",
            [.. filter, ("limit", query.PageSize), ("offset", ((long)query.Page - 1) * query.PageSize)]);
        await using var rows = await cmd.ExecuteReaderAsync();
        while (await rows.ReadAsync()) items.Add(Read(rows));
        return new(items, total, query.Page, query.PageSize);
    }

    public async Task<PricingCurrency[]> Currencies()
    {
        await using var cmd = await db.Command("SELECT code,name,is_enabled FROM foundation.currency ORDER BY code");
        await using var rows = await cmd.ExecuteReaderAsync();
        var items = new List<PricingCurrency>();
        while (await rows.ReadAsync()) items.Add(new(rows.GetString(0), rows.GetString(1), rows.GetBoolean(2)));
        return items.ToArray();
    }

    public async Task ValidateCurrency(string code)
    {
        if (await db.Scalar("SELECT code FROM foundation.currency WHERE code=@c AND is_enabled", ("c", code)) is not string)
            throw new ApiException(400, "pricing_invalid_currency", "currency_code");
    }

    private (string, object?)[] Arguments(Guid company, PriceListDetails values) => [("t", tenant), ("c", company),
        ("code", values.Code), ("name", values.Name), ("description", values.Description), ("direction", values.Direction.ToString()),
        ("currency", values.CurrencyCode), ("basis", values.Basis.ToString())];

    public async Task<PriceList> Save(Guid company, PriceListDetails values, Guid? id)
    {
        try
        {
            var result = id is null
                ? await Single($"""
                    INSERT INTO {Table}(tenant_id,company_id,code,name,description,direction,currency_code,price_basis)
                    VALUES (@t,@c,@code,@name,@description::text,@direction,@currency,@basis) RETURNING {Columns}
                    """, Arguments(company, values))
                : await Single($"""
                    UPDATE {Table} SET code=@code,name=@name,description=@description::text,direction=@direction,
                      currency_code=@currency,price_basis=@basis,version=version+1
                    WHERE tenant_id=@t AND company_id=@c AND id=@id RETURNING {Columns}
                    """, [.. Arguments(company, values), ("id", id)]);
            return result ?? throw new ApiException(404, "not_found");
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.UniqueViolation && ex.ConstraintName == "price_lists_company_code_unique")
        {
            throw new ApiException(409, "pricing_duplicate_code", "code");
        }
    }

    public async Task<PriceList> SetStatus(PriceList current, PriceListStatus target)
    {
        try
        {
            return await Single($"""
                UPDATE {Table} SET status=@status,version=version+1,
                  first_activated_at=CASE WHEN @status='ACTIVE' THEN coalesce(first_activated_at,now()) ELSE first_activated_at END
                WHERE tenant_id=@t AND company_id=@c AND id=@id RETURNING {Columns}
                """, ("status", target.ToString()), ("t", tenant), ("c", current.company_id), ("id", current.id))
                ?? throw new ApiException(404, "not_found");
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ForeignKeyViolation &&
            ex.ConstraintName is "company_pricing_default_sale_fk" or "company_pricing_default_purchase_fk")
        {
            throw new ApiException(409, "pricing_default_in_use");
        }
    }

    public async Task<CompanyPricingSettings> Settings(Guid company)
    {
        await using var cmd = await db.Command("""
            SELECT s.default_sale_price_list_id,s.default_purchase_price_list_id,s.version,s.created_at,s.updated_at,sale.name,purchase.name
            FROM pricing.company_pricing_settings s
            LEFT JOIN pricing.price_lists sale ON sale.tenant_id=s.tenant_id AND sale.company_id=s.company_id AND sale.id=s.default_sale_price_list_id
            LEFT JOIN pricing.price_lists purchase ON purchase.tenant_id=s.tenant_id AND purchase.company_id=s.company_id AND purchase.id=s.default_purchase_price_list_id
            WHERE s.tenant_id=@t AND s.company_id=@c
            """, ("t", tenant), ("c", company));
        await using var rows = await cmd.ExecuteReaderAsync();
        return await rows.ReadAsync() ? new(tenant, company, Id(rows, 0), Id(rows, 1), rows.GetInt64(2),
            rows.GetDateTime(3), rows.GetDateTime(4), Text(rows, 5), Text(rows, 6)) : CompanyPricingSettings.Empty(tenant, company);
    }

    public async Task<CompanyPricingSettings> SetSettings(Guid company, Guid? sale, Guid? purchase, long expected)
    {
        var args = new (string, object?)[] { ("t", tenant), ("c", company), ("sale", sale), ("purchase", purchase) };
        var changed = expected == 0 ? await db.Execute("""
            INSERT INTO pricing.company_pricing_settings(tenant_id,company_id,default_sale_price_list_id,default_purchase_price_list_id)
            VALUES (@t,@c,@sale::uuid,@purchase::uuid)
            ON CONFLICT(tenant_id,company_id) DO NOTHING
            """, args) : await db.Execute("""
            UPDATE pricing.company_pricing_settings SET default_sale_price_list_id=@sale::uuid,
                default_purchase_price_list_id=@purchase::uuid,version=version+1
            WHERE tenant_id=@t AND company_id=@c AND version=@expected
            """, [.. args, ("expected", expected)]);
        Check.Require(changed == 1, 409, "stale_version");
        return await Settings(company);
    }
}
