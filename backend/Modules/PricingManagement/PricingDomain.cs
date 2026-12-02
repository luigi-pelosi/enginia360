using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement;

internal enum PriceListDirection { SALE, PURCHASE }
internal enum PriceBasis { NET, GROSS }
internal enum PriceListStatus { DRAFT, ACTIVE, INACTIVE, ARCHIVED }

internal sealed record PriceListDetails(string Code, string Name, string? Description, PriceListDirection Direction, string CurrencyCode, PriceBasis Basis);

internal sealed record PriceList(Guid id, Guid tenant_id, Guid company_id, string code, string name, string? description,
    string direction, string currency_code, string price_basis, string status, DateTime? first_activated_at,
    long version, DateTime created_at, DateTime updated_at)
{
    public void ValidateEdit(PriceListDetails next)
    {
        Check.Require(status != nameof(PriceListStatus.ARCHIVED), 409, "pricing_archived");
        if (first_activated_at is null) return;
        Immutable(next.Direction.ToString() == direction, "direction");
        Immutable(next.CurrencyCode == currency_code, "currency_code");
        Immutable(next.Basis.ToString() == price_basis, "price_basis");
    }

    private static void Immutable(bool unchanged, string field)
    {
        if (!unchanged) throw new ApiException(409, "pricing_immutable_after_activation", field);
    }

    public PriceListStatus Transition(string action, CompanyPricingSettings settings)
    {
        Check.Require(status != nameof(PriceListStatus.ARCHIVED), 409, "pricing_archived");
        var target = action switch
        {
            "activate" when status is nameof(PriceListStatus.DRAFT) or nameof(PriceListStatus.INACTIVE) => PriceListStatus.ACTIVE,
            "deactivate" when status == nameof(PriceListStatus.ACTIVE) => PriceListStatus.INACTIVE,
            "archive" => PriceListStatus.ARCHIVED,
            _ => throw new ApiException(409, "pricing_invalid_transition")
        };
        Check.Require(target == PriceListStatus.ACTIVE || !settings.Uses(id), 409, "pricing_default_in_use");
        return target;
    }
}

internal sealed record CompanyPricingSettings(Guid tenant_id, Guid company_id, Guid? default_sale_price_list_id,
    Guid? default_purchase_price_list_id, long version, DateTime? created_at, DateTime? updated_at,
    string? default_sale_price_list_name, string? default_purchase_price_list_name)
{
    public static CompanyPricingSettings Empty(Guid tenant, Guid company) => new(tenant, company, null, null, 0, null, null, null, null);

    public bool Uses(Guid id) => default_sale_price_list_id == id || default_purchase_price_list_id == id;

    public void ValidateDefault(PriceList? candidate, PriceListDirection direction, string field)
    {
        if (candidate is null || candidate.tenant_id != tenant_id || candidate.company_id != company_id)
            throw new ApiException(409, "pricing_invalid_default_reference", field);
        if (candidate.direction != direction.ToString())
            throw new ApiException(409, "pricing_invalid_default_direction", field);
        if (candidate.status != nameof(PriceListStatus.ACTIVE))
            throw new ApiException(409, "pricing_default_not_active", field);
    }
}
