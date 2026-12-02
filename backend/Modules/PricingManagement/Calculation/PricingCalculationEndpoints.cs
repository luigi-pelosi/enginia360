using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.Identity;
using Enginia360.Modules.PricingManagement.Determination;
using Enginia360.Modules.TaxManagement;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement.Calculation;

internal static class PricingCalculationEndpoints
{
    private static readonly JsonSerializerOptions Projection = new(JsonSerializerDefaults.Web)
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new JsonStringEnumConverter(allowIntegerValues: false) }
    };

    public static void Map(RouteGroupBuilder api)
    {
        api.MapPost("/calculation/commercial", (HttpContext ctx, AppDb db, JsonElement body) =>
            Execute(ctx, db, body, simulation: false, batch: false, commercialOnly: true));
        api.MapPost("/calculation", (HttpContext ctx, AppDb db, JsonElement body) =>
            Execute(ctx, db, body, simulation: false, batch: false, commercialOnly: false));
        api.MapPost("/calculation/simulate", (HttpContext ctx, AppDb db, JsonElement body) =>
            Execute(ctx, db, body, simulation: true, batch: false, commercialOnly: false));
        api.MapPost("/calculation/batch", (HttpContext ctx, AppDb db, JsonElement body) =>
            Execute(ctx, db, body, simulation: false, batch: true, commercialOnly: false));
    }

    private static JsonElement Required(Dictionary<string, JsonElement> fields, string key) =>
        fields.TryGetValue(key, out var value) ? value : throw new ApiException(400, "pricing_invalid_field", key);

    private static void RequireField(bool valid, string field)
    {
        if (!valid) throw new ApiException(400, "pricing_invalid_field", field);
    }

    private static async Task<IResult> Execute(HttpContext ctx, AppDb db, JsonElement body,
        bool simulation, bool batch, bool commercialOnly)
    {
        PricingDeterminationEndpoints.ValidateQuery(ctx, "tenantId");
        var action = simulation ? PricingPermissions.SimulateCalculation : PricingPermissions.Calculate;
        await Security.Authorize(ctx, action);
        var access = await PricingAccess.Load(ctx, db);
        var envelope = PricingInput.Object(body, commercialOnly ? ["pricing"] : batch ? ["pricing", "tax_contexts"] : ["pricing", "tax_context"]);
        var fields = PricingInput.Object(Required(envelope, "pricing"), batch
            ? [.. PricingDeterminationEndpoints.CommonFields, "lines"]
            : [.. PricingDeterminationEndpoints.CommonFields, .. PricingDeterminationEndpoints.LineFields]);
        if (fields.ContainsKey("tenant_id"))
            Check.Require(PricingInput.Reference(fields, "tenant_id") == access.TenantId, 403, "forbidden");
        var company = PricingInput.Reference(fields, "company_id")!.Value;
        access.Require(company, action);
        var determinedBy = simulation ? PricingPermissions.Simulate : PricingPermissions.Determine;
        access.Require(company, determinedBy);
        var authorized = access.Companies.Single(c => c.id == company).permissions;
        var breakdown = authorized.Contains(PricingPermissions.ReadBreakdown);
        var trace = false;
        if (fields.TryGetValue("include_trace", out var traceElement))
        {
            RequireField(traceElement.ValueKind is JsonValueKind.True or JsonValueKind.False, "include_trace");
            trace = traceElement.GetBoolean();
            if (trace)
            {
                access.Require(company, PricingPermissions.Trace);
                access.Require(company, PricingPermissions.ReadBreakdown);
            }
        }
        var currency = PricingDeterminationEndpoints.Text(fields, "currency_code");
        RequireField(currency.Length == 3 && currency.All(c => c is >= 'A' and <= 'Z'), "currency_code");
        var direction = PricingInput.Choice<PriceListDirection>(PricingDeterminationEndpoints.Text(fields, "direction"), "direction");
        var partner = PricingInput.Reference(fields, "business_partner_id")!.Value;
        var date = PricingItemInput.Date(fields, "pricing_date")!.Value;
        var scope = new PricingScope(access.TenantId, company);
        DeterminationLine[] lines;
        if (batch)
        {
            var array = Required(fields, "lines");
            RequireField(array.ValueKind == JsonValueKind.Array && array.GetArrayLength() is >= 1 and <= 100, "lines");
            lines = array.EnumerateArray().Select(line => PricingDeterminationEndpoints.Line(
                PricingInput.Object(line, PricingDeterminationEndpoints.LineFields))).ToArray();
        }
        else lines = [PricingDeterminationEndpoints.Line(fields)];

        var taxContexts = new List<TaxDeterminationRequest>();
        if (!commercialOnly && (batch ? envelope.ContainsKey("tax_contexts") : envelope.ContainsKey("tax_context")))
        {
            var raw = Required(envelope, batch ? "tax_contexts" : "tax_context");
            if (batch) RequireField(raw.ValueKind == JsonValueKind.Array && raw.GetArrayLength() == lines.Length, "tax_contexts");
            var contexts = batch ? raw.EnumerateArray().ToArray() : [raw];
            for (var i = 0; i < contexts.Length; i++)
                taxContexts.Add(TaxManagementAdapter.Parse(contexts[i], new(scope, direction, partner, lines[i].ItemId,
                    lines[i].Quantity, lines[i].UnitOfMeasureId, currency, date), simulation));
        }
        else if (!commercialOnly && !simulation && !batch) throw new ApiException(400, "pricing_invalid_field", "tax_context");

        var determinations = await PricingDeterminationReader.Determine(db,
            new(scope, direction, partner, currency, date, trace, lines), ctx.RequestAborted);
        var rounding = await ResolveRounding(db, scope, currency);
        var amounts = new CommercialPricingResult[lines.Length];
        for (var i = 0; i < determinations.Length; i++)
        {
            if (determinations[i].Error is { } error) return Failure(error.ToString(), "DETERMINATION", batch ? i : null);
            if (rounding is null) return Failure("INVALID_ROUNDING_POLICY", "COMMERCIAL", batch ? i : null);
            try { amounts[i] = PricingCalculationEngine.Calculate(determinations[i], rounding); }
            catch (PricingCalculationException e) { return Failure(e.Code, "COMMERCIAL", batch ? i : null); }
        }

        TaxCalculationResult? taxes = null;
        if (taxContexts.Count != 0)
        {
            var fiscalLines = taxContexts.Select((context, i) => (context, amounts[i].CommercialAmount, determinations[i].BasePrice!.Basis)).ToArray();
            try
            {
                var fiscal = await TaxManagementAdapter.Calculate(ctx, db, scope, currency, direction, fiscalLines, simulation);
                if (fiscal.FiscalFailure is { } failure)
                    return Failure("TAX_CALCULATION_FAILED", "TAX", batch ? fiscal.FailedLineIndex : null,
                        new { outcome = failure.Outcome });
                taxes = fiscal.Result ?? throw new InvalidOperationException("Risultato fiscale mancante.");
            }
            catch (ApiException e) when (e.Status is not (401 or 403) && e.Status < 500)
            {
                var inclusive = fiscalLines.Any(line => line.Basis == PriceBasis.GROSS);
                return Failure(inclusive && e.Code == "tax_calculation_unsupported_tax"
                    ? "TAX_INCLUSIVE_CALCULATION_UNSUPPORTED" : "TAX_CALCULATION_FAILED", "TAX", null,
                    new { code = e.Code, field = e.Field });
            }
        }
        var timestamp = DateTimeOffset.UtcNow;
        var items = determinations.Select((result, index) => Build(result, amounts[index], rounding!,
            taxContexts.Count == 0 ? null : taxContexts[index], taxes, index, simulation, breakdown, timestamp)).ToArray();
        return batch ? Results.Ok(new { items, tax = taxes }) : Results.Ok(items[0]);
    }

    private static async Task<PricingRoundingPolicy?> ResolveRounding(AppDb db, PricingScope scope, string currency)
    {
        await using var command = await db.Command("""
            SELECT c.minor_units, coalesce(s.unit_price_scale,6), coalesce(s.amount_rounding_mode,'HALF_UP')
            FROM foundation.currency c LEFT JOIN pricing.company_pricing_settings s
              ON s.tenant_id=@tenant AND s.company_id=@company
            WHERE c.code=@currency AND c.is_enabled
            """, ("tenant", scope.TenantId), ("company", scope.CompanyId), ("currency", currency));
        await using var reader = await command.ExecuteReaderAsync();
        return await reader.ReadAsync() && !reader.IsDBNull(0)
            ? new(reader.GetInt32(0), reader.GetInt32(1), reader.GetString(2)) : null;
    }

    private static object Build(DeterminationResult result, CommercialPricingResult amount, PricingRoundingPolicy rounding,
        TaxDeterminationRequest? fiscal, TaxCalculationResult? taxes, int index, bool simulation, bool breakdown, DateTimeOffset timestamp)
    {
        var request = result.Request;
        var context = new { tenant_id = request.Scope.TenantId, company_id = request.Scope.CompanyId,
            business_partner_id = request.BusinessPartnerId, item_id = request.ItemId, direction = request.Direction.ToString(),
            unit_of_measure_id = request.UnitOfMeasureId, quantity = request.Quantity.ToString(CultureInfo.InvariantCulture),
            currency_code = request.CurrencyCode, pricing_date = request.PricingDate, tax_date = fiscal?.TaxDate };
        var determination = PricingDeterminationEndpoints.Response(result);
        var commercial = JsonSerializer.SerializeToNode(amount, Projection)!.AsObject();
        if (!breakdown)
        {
            commercial.Remove("applied_conditions");
            determination["resolved_conditions"] = Array.Empty<object>();
            determination.Remove("pricing_policy");
        }
        // Lo snapshot è un valore distaccato, da persistere solo nel futuro documento consumatore.
        JsonElement? snapshot = breakdown ? JsonSerializer.SerializeToElement(new
        {
            schema_version = 1, engine_version = "1", calculated_at = timestamp, is_simulation = simulation,
            context, item_context = result.ItemContext, determination,
            matched_criteria = result.Conditions.Select(condition => condition.MatchedCriterion).ToArray(),
            commercial, tax = taxes?.Lines.Single(line => line.LineId == TaxManagementAdapter.LineIdForIndex(index)), rounding_policy = rounding
        }, Projection) : null;
        return new { status = "CALCULATED", context, determination, commercial, tax = taxes, snapshot };
    }

    private static IResult Failure(string code, string stage, int? line, object? details = null) =>
        Results.Json(new { code, stage, line_index = line, details }, statusCode: 422);
}
