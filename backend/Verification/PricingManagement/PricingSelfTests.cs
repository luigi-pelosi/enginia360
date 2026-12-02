using System.Text.Json;
using Enginia360.Modules.AccessControl;
using Enginia360.Modules.Identity;
using Enginia360.Modules.PricingManagement;
using Enginia360.Shared.Validation;
using Microsoft.AspNetCore.Authorization;

namespace Enginia360.Verification.PricingManagement;

public static class PricingSelfTests
{
    public static async Task Run(IServiceProvider services)
    {
        await Permissions(services);
        Input();
        Lifecycle();
        Defaults();
        PriceListItemSelfTests.Run();
        PricingDeterminationSelfTests.Run();
        PricingCalculationSelfTests.Run();
        TaxManagementAdapterSelfTests.Run();
        Console.WriteLine("Pricing: verifiche superate.");
    }

    private static async Task Permissions(IServiceProvider services)
    {
        string[] expected = ["pricing.calculation.breakdown.read", "pricing.calculation.execute", "pricing.calculation.simulate",
            "pricing.conditions.cancel", "pricing.conditions.close", "pricing.conditions.create", "pricing.conditions.delete",
            "pricing.conditions.publish", "pricing.conditions.read", "pricing.conditions.update",

            "pricing.determination.execute", "pricing.determination.simulate", "pricing.determination.trace",
            "pricing.policies.activate", "pricing.policies.archive", "pricing.policies.create", "pricing.policies.deactivate", "pricing.policies.read", "pricing.policies.update",
            "pricing.policy_assignments.cancel", "pricing.policy_assignments.close", "pricing.policy_assignments.create", "pricing.policy_assignments.delete",
            "pricing.policy_assignments.publish", "pricing.policy_assignments.read", "pricing.policy_assignments.update",
            "pricing.price_list_assignments.cancel", "pricing.price_list_assignments.close", "pricing.price_list_assignments.create", "pricing.price_list_assignments.delete",
            "pricing.price_list_assignments.publish", "pricing.price_list_assignments.read", "pricing.price_list_assignments.update",
            "pricing.price_list_items.create", "pricing.price_list_items.delete", "pricing.price_list_items.read", "pricing.price_list_items.update",
            "pricing.price_lists.activate", "pricing.price_lists.archive",
            "pricing.price_lists.create", "pricing.price_lists.deactivate", "pricing.price_lists.read",
            "pricing.price_lists.update", "pricing.price_versions.cancel", "pricing.price_versions.close", "pricing.price_versions.publish",
            "pricing.settings.read", "pricing.settings.update"];
        Assert(PermissionCatalog.Codes.Where(code => code.StartsWith("pricing.", StringComparison.Ordinal)).SequenceEqual(expected),
            "Il catalogo deve contenere i permessi Pricing attivi, senza permessi dei gruppi articolo ritirati.");
        var tenant = Guid.NewGuid();
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        var access = new PricingAccess(tenant, [new(a, "A", [PricingPermissions.Read]), new(b, "B", [PricingPermissions.Update])]);
        Assert(access.CompaniesFor(PricingPermissions.Read).SequenceEqual([a]), "La ricerca legge solo aziende autorizzate.");
        Reject(() => access.Require(a, PricingPermissions.Update), 403, "forbidden");
        Reject(() => access.Require(b, PricingPermissions.Read), 403, "forbidden");
        using var scope = services.CreateScope();
        var auth = scope.ServiceProvider.GetRequiredService<IAuthorizationService>();
        var ctx = new DefaultHttpContext();
        var user = new User { TenantId = tenant, IsEnabled = true };
        foreach (var code in expected)
        {
            ctx.Items["identity"] = new IdentityState(user, "test", "test", [code]);
            foreach (var policy in expected)
                Assert((await auth.AuthorizeAsync(ctx.User, ctx, policy)).Succeeded == (code == policy), "I permessi Pricing non si implicano.");
        }
    }

    private static void Input()
    {
        var raw = JsonSerializer.SerializeToElement(new { code="  STD  ", name="Standard", direction="SALE", currency_code="EUR" });
        var input = PricingInput.Object(raw, "code", "name", "direction", "currency_code");
        var details = PricingInput.Details(input, true);
        Assert(details is { Code: "STD", Basis: PriceBasis.NET }, "Normalizzazione e base NET di creazione.");
        Reject(() => PricingInput.Details(input, false), 400, "pricing_invalid_field", "price_basis");
        input["direction"] = JsonSerializer.SerializeToElement("BOTH");
        Reject(() => PricingInput.Details(input, true), 400, "pricing_invalid_field", "direction");
        input["direction"] = JsonSerializer.SerializeToElement("SALE");
        input["currency_code"] = JsonSerializer.SerializeToElement("12A");
        Reject(() => PricingInput.Details(input, true), 400, "pricing_invalid_field", "currency_code");
        using var duplicate = JsonDocument.Parse("{\"code\":\"A\",\"code\":\"B\"}");
        Reject(() => PricingInput.Object(duplicate.RootElement, "code"), 400, "pricing_invalid_field", "code");
        using var malformed = JsonDocument.Parse("{\"\u005c\u0075D800\":1}");
        Reject(() => PricingInput.Object(malformed.RootElement), 400, "validation_error");
        Reject(() => PricingInput.Id(" " + Guid.NewGuid(), "id"), 400, "pricing_invalid_field", "id");
        Reject(() => PricingInput.RequireCurrent(0, 1), 409, "stale_version");
        Reject(() => PricingInput.RequireCurrent(PricingInput.MaxVersion, PricingInput.MaxVersion), 409, "version_exhausted");
        var query = new DefaultHttpContext().Request;
        query.QueryString = new("?direction=SALE&search=%25&page=2&pageSize=5");
        Assert(PricingInput.Query(query.Query, true) is { Direction: PriceListDirection.SALE, Page: 2, PageSize: 5, Search:"%" }, "Ricerca e paginazione.");
        query.QueryString = new("?direction=SALE&direction=PURCHASE");
        Reject(() => PricingInput.Query(query.Query, true), 400, "pricing_invalid_field", "direction");
        var brand = Guid.NewGuid();
        var typed = PricingConditionInput.Criteria(JsonSerializer.SerializeToElement(new[] {
            new { brand_id=brand, commercial_category_code=" 005a ", commercial_family_code=" " },
            new { brand_id=brand, commercial_category_code="005A", commercial_family_code=" " }
        }));
        Assert(typed[0].commercial_category_code == "005a" && typed[1].commercial_category_code == "005A" &&
               typed.All(c => c.commercial_family_code is null), "I codici restano distinti per maiuscole e zeri iniziali.");
        Reject(() => PricingConditionInput.Criteria(JsonSerializer.SerializeToElement(new[] {
            new { commercial_category_code="005a" }
        })),400,"field_required","brand_id");
    }

    private static PriceList Draft() => new(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), "STD", "Standard", null,
        "SALE", "EUR", "NET", "DRAFT", null, 1, DateTime.UnixEpoch, DateTime.UnixEpoch);

    private static void Lifecycle()
    {
        var draft = Draft();
        var empty = CompanyPricingSettings.Empty(draft.tenant_id, draft.company_id);
        var active = draft with { status = "ACTIVE", first_activated_at = DateTime.UnixEpoch };
        var inactive = active with { status = "INACTIVE" };
        Assert(draft.Transition("activate", empty) == PriceListStatus.ACTIVE, "Una bozza è attivabile.");
        Assert(active.Transition("deactivate", empty) == PriceListStatus.INACTIVE, "Un attivo è disattivabile.");
        Assert(inactive.Transition("activate", empty) == PriceListStatus.ACTIVE, "Un inattivo è riattivabile.");
        foreach (var row in new[] { draft, active, inactive })
            Assert(row.Transition("archive", empty) == PriceListStatus.ARCHIVED, "Ogni stato non archiviato è archiviabile.");
        Reject(() => draft.Transition("deactivate", empty), 409, "pricing_invalid_transition");
        Reject(() => (active with { status = "ARCHIVED" }).Transition("activate", empty), 409, "pricing_archived");
        var edit = new PriceListDetails("NEW", "Nuovo nome", null, PriceListDirection.SALE, "EUR", PriceBasis.NET);
        inactive.ValidateEdit(edit);
        draft.ValidateEdit(edit with { Direction = PriceListDirection.PURCHASE, CurrencyCode = "USD", Basis = PriceBasis.GROSS });
        Reject(() => inactive.ValidateEdit(edit with { Direction = PriceListDirection.PURCHASE }), 409, "pricing_immutable_after_activation", "direction");
        Reject(() => inactive.ValidateEdit(edit with { CurrencyCode = "USD" }), 409, "pricing_immutable_after_activation", "currency_code");
        Reject(() => inactive.ValidateEdit(edit with { Basis = PriceBasis.GROSS }), 409, "pricing_immutable_after_activation", "price_basis");
    }

    private static void Defaults()
    {
        var draft = Draft();
        var settings = CompanyPricingSettings.Empty(draft.tenant_id, draft.company_id);
        var active = draft with { status = "ACTIVE" };
        const string field = "default_sale_price_list_id";
        Assert(settings is { version: 0, default_sale_price_list_id: null, default_purchase_price_list_id: null }, "Nessun predefinito implicito.");
        settings.ValidateDefault(active, PriceListDirection.SALE, field);
        Reject(() => settings.ValidateDefault(active with { company_id = Guid.NewGuid() }, PriceListDirection.SALE, field), 409, "pricing_invalid_default_reference", field);
        Reject(() => settings.ValidateDefault(active with { tenant_id = Guid.NewGuid() }, PriceListDirection.SALE, field), 409, "pricing_invalid_default_reference", field);
        Reject(() => settings.ValidateDefault(active with { direction = "PURCHASE" }, PriceListDirection.SALE, field), 409, "pricing_invalid_default_direction", field);
        Reject(() => settings.ValidateDefault(draft, PriceListDirection.SALE, field), 409, "pricing_default_not_active", field);
        settings = settings with { default_sale_price_list_id = active.id };
        Reject(() => active.Transition("deactivate", settings), 409, "pricing_default_in_use");
        Reject(() => active.Transition("archive", settings), 409, "pricing_default_in_use");
    }

    private static void Reject(Action action, int status, string code, string? field = null)
    {
        try { action(); }
        catch (ApiException ex) when (ex.Status == status && ex.Code == code && ex.Field == field) { return; }
        throw new InvalidOperationException($"Rifiuto atteso: {status} {code} {field}.");
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }
}
