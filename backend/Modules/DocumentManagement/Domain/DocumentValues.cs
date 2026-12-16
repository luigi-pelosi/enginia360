using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Domain;

public sealed record DocumentQuantity
{
    public DocumentQuantity(decimal quantity, Guid uomId, string uomCode, decimal baseQuantity, Guid baseUomId,
        string baseUomCode, decimal conversionFactor)
    {
        Quantity = DocumentNumbers.Require(quantity, 8, 1_000_000_000_000m, "quantity");
        BaseQuantity = DocumentNumbers.Require(baseQuantity, 8, 1_000_000_000_000m, "baseQuantity");
        ConversionFactor = DocumentNumbers.Require(conversionFactor, 12, 1_000_000_000_000m, "conversionFactor");
        Check.Require(conversionFactor > 0 && uomId != Guid.Empty && baseUomId != Guid.Empty &&
            !string.IsNullOrWhiteSpace(uomCode) && uomCode.EnumerateRunes().Count() <= 30 &&
            !string.IsNullOrWhiteSpace(baseUomCode) && baseUomCode.EnumerateRunes().Count() <= 30 &&
            (uomId != baseUomId || conversionFactor == 1 && uomCode == baseUomCode), 400, "document_quantity_invalid");
        DocumentNumbers.RequireProduct(quantity, conversionFactor, baseQuantity);
        UomId = uomId;
        UomCode = uomCode;
        BaseUomId = baseUomId;
        BaseUomCode = baseUomCode;
    }

    public decimal Quantity { get; }
    public Guid UomId { get; }
    public string UomCode { get; }
    public decimal BaseQuantity { get; }
    public Guid BaseUomId { get; }
    public string BaseUomCode { get; }
    public decimal ConversionFactor { get; }
}

public sealed record Money
{
    public Money(decimal amount, string currencyCode)
    {
        Amount = DocumentNumbers.Require(amount, 6, 100_000_000_000_000m, "amount");
        CurrencyCode = DocumentNumbers.Currency(currencyCode);
    }

    public decimal Amount { get; }
    public string CurrencyCode { get; }
}

public sealed record UnitPrice
{
    public UnitPrice(decimal amount, string currencyCode, decimal pricingQuantity, Guid pricingUomId)
    {
        Amount = DocumentNumbers.Require(amount, 8, 1_000_000_000_000m, "amount");
        CurrencyCode = DocumentNumbers.Currency(currencyCode);
        PricingQuantity = DocumentNumbers.Require(pricingQuantity, 8, 1_000_000_000_000m, "pricingQuantity");
        if (pricingQuantity <= 0) throw new ApiException(400, "document_invalid_field", "pricingQuantity");
        if (pricingUomId == Guid.Empty) throw new ApiException(400, "document_invalid_field", "pricingUomId");
        PricingUomId = pricingUomId;
    }

    public decimal Amount { get; }
    public string CurrencyCode { get; }
    public decimal PricingQuantity { get; }
    public Guid PricingUomId { get; }
}

public sealed record DocumentLineAmounts(UnitPrice UnitPrice, Money GrossAmount, Money DiscountAmount,
    Money NetAmount, Money TaxAmount, Money TotalAmount);
public sealed record DocumentTotals(Money GrossAmount, Money DiscountAmount, Money NetAmount, Money TaxAmount, Money TotalAmount);
