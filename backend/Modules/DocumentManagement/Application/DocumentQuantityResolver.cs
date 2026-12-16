using System.Globalization;
using System.Text.RegularExpressions;
using Enginia360.Modules.Catalog;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Application;

public static partial class DocumentQuantityResolver
{
    [GeneratedRegex(@"\A-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,8})?\z", RegexOptions.CultureInvariant)]
    private static partial Regex QuantityFormat();

    public static DocumentQuantity Resolve(string quantity, Guid uomId, string uomCode, Guid baseUomId, string baseUomCode,
        string conversionNumerator, string conversionDenominator)
    {
        if (quantity is not { Length: <= 22 } || !QuantityFormat().IsMatch(quantity))
            throw new ApiException(400, "document_invalid_field", "quantity");
        var amount = decimal.Parse(quantity, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture);
        var (n, nScale) = DocumentNumbers.Fraction(CatalogConversion.Parse(conversionNumerator, factor: true));
        var (d, dScale) = DocumentNumbers.Fraction(CatalogConversion.Parse(conversionDenominator, factor: true));
        var (q, qScale) = DocumentNumbers.Fraction(amount);
        // Catalog conserva un rapporto. Nessun arrotondamento implicito quando non è rappresentabile.
        var factor = DocumentNumbers.Exact(n * dScale, d * nScale, 12, "conversionFactor");
        var converted = DocumentNumbers.Exact(q * n * dScale, qScale * d * nScale, 8, "quantity");
        return new(amount, uomId, uomCode, converted, baseUomId, baseUomCode, factor);
    }
}
