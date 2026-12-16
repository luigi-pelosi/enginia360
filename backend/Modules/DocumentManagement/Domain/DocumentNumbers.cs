using System.Globalization;
using System.Numerics;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Domain;

internal static class DocumentNumbers
{
    internal static decimal Require(decimal value, int scale, decimal limit, string field)
    {
        if (value <= -limit || value >= limit || decimal.Round(value, scale) != value)
            throw new ApiException(400, "document_invalid_field", field);
        return value;
    }

    internal static string Currency(string value)
    {
        if (value is not { Length: 3 } || !value.All(char.IsAsciiLetterUpper))
            throw new ApiException(400, "document_invalid_field", "currencyCode");
        return value;
    }

    internal static string Format(decimal value) => value.ToString("0.############################", CultureInfo.InvariantCulture);

    internal static (BigInteger Coefficient, BigInteger Denominator) Fraction(decimal value)
    {
        var bits = decimal.GetBits(value);
        var coefficient = (BigInteger)(uint)bits[0] | ((BigInteger)(uint)bits[1] << 32) | ((BigInteger)(uint)bits[2] << 64);
        return (bits[3] < 0 ? -coefficient : coefficient, BigInteger.Pow(10, value.Scale));
    }

    internal static decimal Exact(BigInteger numerator, BigInteger denominator, int scale, string field)
    {
        var multiplier = BigInteger.Pow(10, scale);
        var coefficient = BigInteger.DivRem(numerator * multiplier, denominator, out var remainder);
        if (!remainder.IsZero || BigInteger.Abs(coefficient) >= BigInteger.Pow(10, 12 + scale))
            throw new ApiException(400, "document_quantity_precision", field);
        return (decimal)coefficient / (decimal)multiplier;
    }

    internal static void RequireProduct(decimal quantity, decimal factor, decimal baseQuantity)
    {
        var (q, qScale) = Fraction(quantity);
        var (f, fScale) = Fraction(factor);
        if (Exact(q * f, qScale * fScale, 8, "quantity") != baseQuantity)
            throw new ApiException(400, "document_quantity_invalid", "baseQuantity");
    }
}
