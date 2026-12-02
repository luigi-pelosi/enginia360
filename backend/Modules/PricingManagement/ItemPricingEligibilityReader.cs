namespace Enginia360.Modules.PricingManagement;

internal interface ItemPricingEligibilityReader
{
    Task Require(Guid tenant, Guid company, PriceListDirection direction, Guid item, Guid unit);
    Task<object> Search(Guid tenant, Guid company, PriceListDirection direction, PricingItemQuery query);
}
