using System.Text.Json;
using Enginia360.Modules.PricingManagement;
using Enginia360.Modules.PricingManagement.Calculation;
using Enginia360.Modules.PricingManagement.Determination;
using Enginia360.Modules.TaxManagement;
using Enginia360.Shared.Validation;

namespace Enginia360.Verification.PricingManagement;

internal static class TaxManagementAdapterSelfTests
{
    private static Guid Id(int n) => new(n, 0, 0, new byte[8]);
    private static readonly PricingRequest Pricing = new(new(Id(1), Id(2)), PriceListDirection.SALE,
        Id(3), Id(4), 10m, Id(5), "EUR", new(2026, 12, 1));
    private static readonly DateOnly TaxDate = new(2026, 12, 2);

    public static void Run()
    {
        FiscalFactsAndAuthoritativeScope();
        RefusesConflictingOrAuthoritativeFiscalFields();
        DraftsOnlyInSimulation();
        ExactCommercialAmountAndBasis();
        TaxEngineOwnsNetAndGrossCalculation();
        RejectsMixedTaxTypesAndOutOfScopeLines();
        Console.WriteLine("Pricing TaxManagement adapter: 6 test groups passed.");
    }

    private static JsonElement Fiscal(string extra = "") => JsonDocument.Parse($$"""
        {"tax_type_id":"{{Id(6)}}","tax_date":"{{TaxDate:yyyy-MM-dd}}"{{extra}}}
        """).RootElement.Clone();

    private static void FiscalFactsAndAuthoritativeScope()
    {
        var fiscal = TaxManagementAdapter.Parse(Fiscal(",\"transaction_facts\":{\"ordinary_vat_territory_confirmed\":true}"), Pricing, false);
        Assert(fiscal.CompanyId == Pricing.Scope.CompanyId && fiscal.BusinessPartnerId == Pricing.BusinessPartnerId &&
            fiscal.ItemId == Pricing.ItemId && fiscal.OperationType == "SALE", "Pricing supplies the fiscal scope and operation.");
        Assert(fiscal.TaxDate == TaxDate && fiscal.TaxDate != Pricing.PricingDate && fiscal.TaxTypeId == Id(6),
            "Tax date and type are independent of commercial pricing date.");
        Assert(fiscal.Fields["transaction.ordinaryVatTerritoryConfirmed"]?.GetBoolean() == true &&
            fiscal.Fields["transaction.specialTaxTreatment"] == null, "Supplied facts are kept; missing facts stay unknown.");
        var matching = Fiscal($" ,\"company_id\":\"{Id(2)}\",\"business_partner_id\":\"{Id(3)}\",\"item_id\":\"{Id(4)}\",\"operation_type\":\"SALE\"");
        Assert(TaxManagementAdapter.Parse(matching, Pricing, false).ItemId == Id(4), "Matching optional identifiers are accepted.");
    }

    private static void RefusesConflictingOrAuthoritativeFiscalFields()
    {
        foreach (var field in new[] { "company_id", "business_partner_id", "item_id" })
            Fault(field, () => TaxManagementAdapter.Parse(Fiscal($",\"{field}\":\"{Id(7)}\""), Pricing, false));
        Fault("operation_type", () => TaxManagementAdapter.Parse(Fiscal(",\"operation_type\":\"PURCHASE\""), Pricing, false));
        Fault("rate", () => TaxManagementAdapter.Parse(Fiscal(",\"rate\":\"22\""), Pricing, false));
        Fault("company_id", () => TaxManagementAdapter.Parse(Fiscal($",\"company_id\":\"{Id(2)}\",\"company_id\":\"{Id(2)}\""), Pricing, false));
    }

    private static void DraftsOnlyInSimulation()
    {
        var context = Fiscal($",\"draft_version_ids\":[\"{Id(7)}\"]");
        Fault("draft_version_ids", () => TaxManagementAdapter.Parse(context, Pricing, false));
        Assert(TaxManagementAdapter.Parse(context, Pricing, true).DraftVersionIds.SequenceEqual([Id(7)]),
            "Explicit draft selection is forwarded only in simulation.");
    }

    private static void ExactCommercialAmountAndBasis()
    {
        var fiscal = TaxManagementAdapter.Parse(Fiscal(), Pricing, false);
        var input = TaxManagementAdapter.BuildRequest(Pricing.Scope, "EUR", Pricing.Direction,
            [(fiscal, "87.00", PriceBasis.NET), (fiscal, "109.80000001", PriceBasis.GROSS)], false);
        Assert(input.OperationType == "SALE" && input.Direction == "NORMAL" && input.Currency == "EUR",
            "The fiscal batch uses the trusted pricing operation and currency.");
        Assert(input.Lines[0] is { PriceMode: "TAX_EXCLUSIVE", UnitPrice: "87.00" } &&
            input.Lines[1] is { PriceMode: "TAX_INCLUSIVE", UnitPrice: "109.80000001" }, "Keep NET/GROSS and exact decimals.");
        Assert(input.Lines.All(l => l.Quantity == "1" && l.Adjustments.Count == 0 && l.DeductiblePercentage == null) &&
            input.DocumentAdjustments.Count == 0 && input.Lines.Select(l => l.LineId).SequenceEqual([Id(1), Id(2)]),
            "Tax must neither re-extend quantity nor reapply the commercial adjustments.");
        var zero = TaxManagementAdapter.BuildRequest(Pricing.Scope, "EUR", Pricing.Direction,
            [(fiscal, "0.00", PriceBasis.GROSS)], false);
        Assert(zero.Lines[0] is { UnitPrice: "0.00", Quantity: "1", PriceMode: "TAX_INCLUSIVE" },
            "Pass through an exact zero amount; the public Tax DTO parser requires a positive price.");
    }

    private static void RejectsMixedTaxTypesAndOutOfScopeLines()
    {
        var fiscal = TaxManagementAdapter.Parse(Fiscal(), Pricing, false);
        Fault("lines[1].fiscal_context.tax_type_id", () => TaxManagementAdapter.BuildRequest(Pricing.Scope, "EUR", Pricing.Direction,
            [(fiscal, "10", PriceBasis.NET), (fiscal with { TaxTypeId = Id(7) }, "10", PriceBasis.GROSS)], false));
        Fault("lines[0].fiscal_context.company_id", () => TaxManagementAdapter.BuildRequest(Pricing.Scope, "EUR", Pricing.Direction,
            [(fiscal with { CompanyId = Id(7) }, "10", PriceBasis.GROSS)], false));
        Fault("lines[0].fiscal_context.operation_type", () => TaxManagementAdapter.BuildRequest(Pricing.Scope, "EUR", PriceListDirection.PURCHASE,
            [(fiscal, "10", PriceBasis.NET)], false));
    }

    private static void TaxEngineOwnsNetAndGrossCalculation()
    {
        var fiscal = TaxManagementAdapter.Parse(Fiscal(), Pricing, false);
        var input = TaxManagementAdapter.BuildRequest(Pricing.Scope, "EUR", Pricing.Direction,
            [(fiscal, "87.00", PriceBasis.NET), (fiscal, "109.80", PriceBasis.GROSS)], false);
        var country = Id(10);
        var registration = Id(11);
        var territory = new TaxTerritorialityOutcome("SUCCESS", country, country, "DOMESTIC", null, []);
        var snapshot = JsonSerializer.SerializeToElement(new { company = new { id = input.CompanyId, registrationId = registration } });
        var trace = new TaxDeterminationTrace(TaxDate, input.OperationType, territory, [],
            [new(Id(12), Id(13), 1, 100, "PUBLISHED", "MATCH", [])], snapshot, Id(14), 1, Id(15));
        var determination = new TaxDeterminationResult(Id(12), Id(13), Id(14), Id(15), registration, country,
            "VAT", "TAXABLE", "22", null, "SUPPLIER", "STANDARD", TaxDate, "fixture", trace);

        TaxCalculationRequest WithDetermination(TaxDeterminationResult result) => new(Pricing.Scope.TenantId,
            input.CompanyId, input.Currency, input.OperationType, input.Direction, input.Lines.Select(l => new TaxCalculationLine(
                l.LineId, l.Quantity, l.UnitPrice, l.PriceMode, l.Adjustments, new(Pricing.Scope.TenantId, input.CompanyId,
                input.OperationType, result, false), l.DeductiblePercentage, l.Currency)).ToArray(), input.DocumentAdjustments,
            TaxCalculationPolicies.Standard);

        var calculated = TaxCalculationEngine.Calculate(WithDetermination(determination));
        Assert(calculated.Lines[0].LineId == input.Lines[0].LineId && calculated.Lines[1].LineId == input.Lines[1].LineId,
            "Tax's output order aligns with the input lines.");
        Assert(calculated.Lines[0] is { TaxableAmount: "87.00", TaxAmount: "19.14", GrossAmount: "106.14" } &&
            calculated.Lines[1] is { TaxableAmount: "90.00", TaxAmount: "19.80", GrossAmount: "109.80" },
            "The real Tax engine adds VAT for NET and extracts it for GROSS.");

        var unsupported = WithDetermination(determination with { Treatment = "EXEMPT" });
        Fault("lines[0].determination", () => TaxCalculationEngine.Calculate(unsupported with { Lines = [unsupported.Lines[1]] }),
            "tax_calculation_unsupported_tax");
    }

    private static void Fault(string field, Action action, string? code = null)
    {
        try { action(); }
        catch (ApiException e) when (e.Field == field && (code == null || e.Code == code)) { return; }
        throw new InvalidOperationException($"Expected a controlled error for {field}.");
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}
