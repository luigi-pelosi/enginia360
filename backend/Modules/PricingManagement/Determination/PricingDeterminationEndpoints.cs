using System.Globalization;
using System.Text.Json;
using Enginia360.Api.Resources;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.BusinessPartners;
using Enginia360.Modules.Catalog;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement.Determination;

internal static class PricingDeterminationEndpoints
{
    internal static readonly string[] CommonFields = ["tenant_id", "company_id", "direction", "business_partner_id", "currency_code", "pricing_date", "include_trace"];
    internal static readonly string[] LineFields = ["item_id", "unit_of_measure_id", "quantity"];

    public static void Map(RouteGroupBuilder api)
    {
        api.MapPost("/determination", (HttpContext ctx, AppDb db, JsonElement body) => Execute(ctx, db, body, PricingPermissions.Determine, false));
        api.MapPost("/determination/batch", (HttpContext ctx, AppDb db, JsonElement body) => Execute(ctx, db, body, PricingPermissions.Determine, true));
        api.MapPost("/determination/simulate", (HttpContext ctx, AppDb db, JsonElement body) => Execute(ctx, db, body, PricingPermissions.Simulate, false));
        api.MapGet("/determination/lookups", Lookups);
    }

    private static ApiException Invalid(string name) => new(400, "pricing_invalid_field", name);

    internal static string Text(Dictionary<string, JsonElement> fields, string name) =>
        fields.TryGetValue(name, out var raw) && raw.ValueKind == JsonValueKind.String ? Resources.ReadString(raw) : throw Invalid(name);

    internal static DeterminationLine Line(Dictionary<string, JsonElement> fields)
    {
        var quantity = PricingItemInput.DecimalValue(fields, "quantity");
        if (quantity <= 0) throw Invalid("quantity");
        return new(PricingInput.Reference(fields, "item_id")!.Value, PricingInput.Reference(fields, "unit_of_measure_id")!.Value, quantity);
    }

    private static async Task<IResult> Execute(HttpContext ctx, AppDb db, JsonElement body, string action, bool batch)
    {
        ValidateQuery(ctx, "tenantId");
        await Security.Authorize(ctx, action);
        var access = await PricingAccess.Load(ctx, db);
        var fields = PricingInput.Object(body, batch ? [.. CommonFields, "lines"] : [.. CommonFields, .. LineFields]);
        if (fields.ContainsKey("tenant_id"))
            Check.Require(PricingInput.Reference(fields, "tenant_id") == access.TenantId, 403, "forbidden");
        var company = PricingInput.Reference(fields, "company_id")!.Value;
        access.Require(company, action);
        var trace = false;
        if (fields.TryGetValue("include_trace", out var rawTrace))
        {
            if (rawTrace.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) throw Invalid("include_trace");
            trace = rawTrace.GetBoolean();
        }
        if (trace) access.Require(company, PricingPermissions.Trace);
        var currency = Text(fields, "currency_code");
        if (currency.Length != 3 || currency.Any(ch => ch is < 'A' or > 'Z')) throw Invalid("currency_code");
        var direction = PricingInput.Choice<PriceListDirection>(Text(fields, "direction"), "direction");
        DeterminationLine[] lines;
        if (batch)
        {
            if (!fields.TryGetValue("lines", out var raw) || raw.ValueKind != JsonValueKind.Array || raw.GetArrayLength() is < 1 or > 100)
                throw Invalid("lines");
            lines = raw.EnumerateArray().Select(value => Line(PricingInput.Object(value, LineFields))).ToArray();
        }
        else lines = [Line(fields)];
        var request = new DeterminationBatch(new(access.TenantId, company), direction,
            PricingInput.Reference(fields, "business_partner_id")!.Value, currency,
            PricingItemInput.Date(fields, "pricing_date")!.Value, trace, lines);
        var results = await PricingDeterminationReader.Determine(db, request, ctx.RequestAborted);
        if (batch) return Results.Ok(new { items = results.Select(Response).ToArray() });
        return Results.Json(Response(results[0]), statusCode: results[0].IsResolved ? 200 : 422);
    }

    private static string Exact(decimal value) => value.ToString(CultureInfo.InvariantCulture);

    internal static Dictionary<string, object?> Response(DeterminationResult result)
    {
        var request = result.Request;
        var response = new Dictionary<string, object?>
        {
            ["status"] = result.IsResolved ? "RESOLVED" : "UNRESOLVED", ["pricing_date"] = request.PricingDate,
            ["direction"] = request.Direction.ToString(), ["item_id"] = request.ItemId, ["quantity"] = Exact(request.Quantity),
            ["unit_of_measure_id"] = request.UnitOfMeasureId, ["currency_code"] = request.CurrencyCode
        };
        if (!result.IsResolved) response["code"] = result.Error!.Value.ToString();
        if (result.BasePrice is { } p)
            response["base_price"] = new { price_list_assignment_id = p.AssignmentId, price_list_id = p.ListId, price_list_code = p.ListCode,
                price_list_item_id = p.PriceItemId, price_list_item_version_id = p.VersionId, price_list_item_tier_id = p.TierId,
                price_basis = p.Basis.ToString(), price = Exact(p.Price), price_quantity = Exact(p.PriceQuantity), minimum_quantity = Exact(p.MinimumQuantity) };
        if (result.Policy is { } policy)
            response["pricing_policy"] = new { resolution_mode = policy.Mode.ToString(), assignment_id = policy.AssignmentId, policy_id = policy.PolicyId, policy_code = policy.PolicyCode };
        response["resolved_conditions"] = result.Conditions.Select(c => new
        {
            condition_id = c.ConditionId, condition_version_id = c.VersionId, matched_criteria_id = c.CriterionId, group_id = c.GroupId,
            group_code = c.GroupCode, sequence = c.Sequence, condition_code = c.ConditionCode, condition_type = c.Type.ToString(),
            calculation_type = c.CalculationType.ToString(), calculation_base = c.CalculationBase.ToString(), value = Exact(c.Value)
        }).ToArray();
        if (result.Trace is { } trace)
            response["trace"] = trace.Select(e =>
            {
                var stage = e.Code switch
                {
                    PricingTraceCode.CONTEXT_ACCEPTED => "CONTEXT",
                    PricingTraceCode.POLICY_SELECTED or PricingTraceCode.EXPLICIT_NO_POLICY or PricingTraceCode.NO_POLICY_ASSIGNED => "POLICY",
                    PricingTraceCode.CONDITION_SELECTED or PricingTraceCode.CONDITION_SUPERSEDED or PricingTraceCode.CONDITION_NOT_MATCHED => "CONDITION",
                    _ => "BASE_PRICE"
                };
                var entry = new Dictionary<string, object?> { ["stage"] = stage, ["code"] = e.Code.ToString() };
                if (e.ReferenceId is { } reference) entry["reference"] = reference;
                return entry;
            }).ToArray();
        return response;
    }

    internal static void ValidateQuery(HttpContext ctx, params string[] permitted)
    {
        foreach (var (key, values) in ctx.Request.Query)
            if (values.Count != 1 || !permitted.Contains(key, StringComparer.Ordinal)) throw Invalid(key);
        if (ctx.Request.Query.TryGetValue("tenantId", out var tenant)) PricingInput.Id(tenant[0], "tenantId");
    }

    private static async Task<IResult> Lookups(HttpContext ctx, AppDb db)
    {
        string[] fields = ["kind", "companyId", "direction", "itemId", "search", "page", "pageSize",
            ..BusinessPartnerSearch.Fields(ctx.Request.Query["kind"] == "partners" ? BusinessPartnerSearch.Scope.Identity : BusinessPartnerSearch.Scope.None)];
        ValidateQuery(ctx, ["tenantId", ..fields]);
        await Security.Authorize(ctx, PricingPermissions.Simulate);
        var access = await PricingAccess.Load(ctx, db);
        var query = ctx.Request.Query;
        var paging = PricingItemInput.Query(query, default, fields);
        var kind = query["kind"].ToString();
        var allowed = access.CompaniesFor(PricingPermissions.Simulate);
        Check.Require(allowed.Length > 0, 403, "forbidden");
        if (kind is not ("companies" or "currencies" or "partners" or "items" or "units")) throw Invalid("kind");
        var company = query.ContainsKey("companyId") ? PricingInput.Id(query["companyId"].ToString(), "companyId") : (Guid?)null;
        var direction = query.ContainsKey("direction") ? PricingInput.Choice<PriceListDirection>(query["direction"].ToString(), "direction") : (PriceListDirection?)null;
        var item = query.ContainsKey("itemId") ? PricingInput.Id(query["itemId"].ToString(), "itemId") : (Guid?)null;
        if (company.HasValue) access.Require(company.Value, PricingPermissions.Simulate);
        if (kind is "partners" or "items" or "units")
        {
            if (!company.HasValue) throw Invalid("companyId");
            if (!direction.HasValue) throw Invalid("direction");
        }
        if (kind == "units" && !item.HasValue || kind != "units" && item.HasValue) throw Invalid("itemId");
        var advanced = BusinessPartnerSearch.Parse(query, kind == "partners" ? BusinessPartnerSearch.Scope.Identity : BusinessPartnerSearch.Scope.None,
            "pricing_invalid_field");
        const string search = "(@search::text IS NULL OR strpos(lower(concat_ws(' ',q.code,q.name)), lower(@search))>0)";
        var projection = kind switch
        {
            "companies" => """
                SELECT c.id::text, c.code, c.name FROM foundation.company c
                WHERE c.tenant_id=@tenant AND c.is_enabled AND c.id=ANY(@allowed) AND (@company::uuid IS NULL OR c.id=@company)
                """,
            "currencies" => "SELECT code::text AS id, code::text, name FROM foundation.currency WHERE is_enabled",
            "partners" => $"""
                SELECT b.id::text, b.code, coalesce(b.legal_name,nullif(concat_ws(' ',b.first_name,b.last_name),''),b.code) AS name
                {PricingDeterminationReader.PartnerSource} AND {BusinessPartnerSearch.Match("b")} AND {advanced.Match("b")}
                """,
            "items" => $"""
                SELECT i.id::text, i.code, i.name {CatalogPricingEligibilityReader.Eligible}
                    AND EXISTS(SELECT 1 {CatalogPricingEligibilityReader.Units}) AND {CatalogPricingEligibilityReader.MatchSearch("i")}
                """,
            _ => $"""
                SELECT u.id::text, u.code, u.name
                FROM (SELECT i.tenant_id,i.id,i.base_uom_id {CatalogPricingEligibilityReader.Eligible} AND i.id=@item) i
                CROSS JOIN LATERAL (SELECT u.id,u.code,u.name {CatalogPricingEligibilityReader.Units}) u
                """
        };
        var sql = $"""
            WITH filtered AS MATERIALIZED (
                SELECT q.id,q.code,q.name, coalesce(lower(q.code)=lower(@search::text),false) AS exact_code
                FROM ({projection}) q WHERE {(kind is "items" or "partners" ? "TRUE" : search)}
                AND (@company::uuid IS NULL OR EXISTS (SELECT 1 FROM foundation.company c WHERE c.tenant_id=@tenant AND c.id=@company AND c.is_enabled))
            ), page AS (
                SELECT * FROM filtered ORDER BY exact_code DESC,lower(name),id LIMIT @limit OFFSET @offset
            )
            SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(to_jsonb(page)-'exact_code' ORDER BY exact_code DESC,lower(name),id) FROM page),'[]'::jsonb),
                'total',(SELECT count(*) FROM filtered),'page',@page,'pageSize',@limit)::text
            """;
        await using var cmd = await db.Command(sql, [("tenant", access.TenantId), ("allowed", allowed), ("company", company),
            ("sale", direction == PriceListDirection.SALE), ("item", item), ("search", paging.Search), ("page", paging.Page),
            ("limit", paging.PageSize), ("offset", ((long)paging.Page - 1) * paging.PageSize),
            ..BusinessPartnerSearch.Parameters(access.TenantId, paging.Search), ..advanced.Parameters]);
        var result = JsonSerializer.Deserialize<JsonElement>((string)(await cmd.ExecuteScalarAsync(ctx.RequestAborted))!);
        if (kind != "companies") return Results.Ok(result);
        return Results.Ok(new
        {
            items = result.GetProperty("items").EnumerateArray().Select(c => new
            {
                id = c.GetProperty("id"), code = c.GetProperty("code"), name = c.GetProperty("name"),
                permissions = access.Companies.Single(x => x.id == c.GetProperty("id").GetGuid()).permissions
                    .Where(x => x is PricingPermissions.Simulate or PricingPermissions.Trace or PricingPermissions.Calculate
                        or PricingPermissions.SimulateCalculation or PricingPermissions.ReadBreakdown).ToArray()
            }).ToArray(),
            total = result.GetProperty("total"), page = paging.Page, pageSize = paging.PageSize
        });
    }
}
