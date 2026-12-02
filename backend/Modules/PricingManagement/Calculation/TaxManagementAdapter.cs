using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.PricingManagement.Determination;
using Enginia360.Modules.TaxManagement;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement.Calculation;

internal static class TaxManagementAdapter
{
    internal static TaxDeterminationRequest Parse(JsonElement taxContext, PricingRequest request, bool simulation)
    {
        if (taxContext.ValueKind != JsonValueKind.Object)
            throw new ApiException(400, "tax_invalid_payload");

        var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
        foreach (var property in taxContext.EnumerateObject())
            if (!fields.TryAdd(property.Name, property.Value))
                throw new ApiException(400, "tax_duplicate_field", property.Name);

        void BindId(string field, Guid expected)
        {
            if (fields.ContainsKey(field) && TaxRuleInput.Id(fields, field, required: true) != expected)
                throw new ApiException(400, "tax_invalid_field", field);
            fields[field] = JsonSerializer.SerializeToElement(expected);
        }

        var operation = Operation(request.Direction);
        BindId("company_id", request.Scope.CompanyId);
        BindId("business_partner_id", request.BusinessPartnerId);
        BindId("item_id", request.ItemId);
        if (fields.ContainsKey("operation_type") && (TaxRuleInput.Text(fields, "operation_type", 8, required: true) != operation ||
            fields["operation_type"].GetString() != operation))
            throw new ApiException(400, "tax_invalid_field", "operation_type");
        fields["operation_type"] = JsonSerializer.SerializeToElement(operation);

        return TaxDeterminationInput.Parse(JsonSerializer.SerializeToElement(fields), simulation);
    }

    internal static async Task<TaxCalculationApplicationOutcome> Calculate(HttpContext ctx, AppDb db,
        PricingScope scope, string currency, PriceListDirection direction,
        IReadOnlyList<(TaxDeterminationRequest Context, string Amount, PriceBasis Basis)> lines, bool simulation)
    {
        var input = BuildRequest(scope, currency, direction, lines, simulation);
        var tenant = await TaxRuleReferences.Tenant(ctx, db, "tax-calculation");
        if (tenant != scope.TenantId)
            throw new ApiException(403, "forbidden");

        // The Tax application owns permission checks, batch locks, determinations and fiscal rounding.
        return await TaxCalculationApplication.Calculate(ctx, db, tenant, input, simulation, allowZeroPrice: true);
    }

    internal static TaxCalculationInputRequest BuildRequest(PricingScope scope, string currency, PriceListDirection direction,
        IReadOnlyList<(TaxDeterminationRequest Context, string Amount, PriceBasis Basis)> lines, bool simulation)
    {
        if (lines.Count is < 1 or > 100)
            throw new ApiException(422, "tax_calculation_line_limit", "lines");

        var operation = Operation(direction);
        var taxType = lines[0].Context.TaxTypeId;
        var taxLines = new TaxCalculationLineInput[lines.Count];
        for (var i = 0; i < lines.Count; i++)
        {
            var (context, amount, basis) = lines[i];
            var path = $"lines[{i}].fiscal_context";
            if (context.CompanyId != scope.CompanyId)
                throw new ApiException(400, "tax_calculation_company_mismatch", path + ".company_id");
            if (context.OperationType != operation)
                throw new ApiException(400, "tax_calculation_operation_mismatch", path + ".operation_type");
            if (context.TaxTypeId != taxType)
                throw new ApiException(400, "tax_calculation_type_mismatch", path + ".tax_type_id");
            if (!simulation && context.DraftVersionIds.Count != 0)
                throw new ApiException(400, "tax_calculation_drafts_forbidden", path + ".draft_version_ids");

            var priceMode = basis switch
            {
                PriceBasis.NET => "TAX_EXCLUSIVE",
                PriceBasis.GROSS => "TAX_INCLUSIVE",
                _ => throw new ApiException(422, "tax_calculation_invalid_price_mode", $"lines[{i}].price_mode")
            };
            // The typed request passes an exact zero through without the public Tax DTO's positive-price check.
            taxLines[i] = new(LineIdForIndex(i), "1", amount, priceMode, [], context, null, null);
        }
        return new(scope.CompanyId, currency, operation, "NORMAL", Array.AsReadOnly(taxLines), []);
    }

    // Request-local GUIDs sort in commercial input order. Consumers can also join explicitly on LineId.
    internal static Guid LineIdForIndex(int index) => new(index + 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);

    private static string Operation(PriceListDirection direction) => direction switch
    {
        PriceListDirection.SALE => "SALE",
        PriceListDirection.PURCHASE => "PURCHASE",
        _ => throw new ApiException(400, "tax_calculation_invalid_operation", "operation_type")
    };
}
