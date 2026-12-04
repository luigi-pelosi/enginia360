using System.Globalization;
using System.Text;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Domain;

public static class NumberFormat
{
    public static void Validate(string format, string resetPolicy)
    {
        var tokens = Parse(format).Where(x => x.IsToken).Select(x => x.Value).ToHashSet(StringComparer.Ordinal);
        Check.Require(tokens.Contains("seq") && (resetPolicy switch
        {
            "NEVER" => true,
            "YEARLY" => tokens.Contains("yyyy"),
            "MONTHLY" => tokens.Contains("yyyy") && tokens.Contains("MM"),
            _ => false
        }), 400, "document_number_format_invalid");
    }

    public static string Render(string format, string code, DateOnly date, long sequence, int padding)
    {
        Check.Require(sequence > 0 && padding is >= 1 and <= 18, 400, "document_number_format_invalid");
        var result = new StringBuilder();
        var parts = Parse(format);
        Check.Require(parts.Any(x => x is ("seq", true)), 400, "document_number_format_invalid");
        foreach (var (value, isToken) in parts)
        {
            result.Append(!isToken ? value : value switch
            {
                "code" => code,
                "yyyy" => date.ToString("yyyy", CultureInfo.InvariantCulture),
                "MM" => date.ToString("MM", CultureInfo.InvariantCulture),
                _ => sequence.ToString(CultureInfo.InvariantCulture).PadLeft(padding, '0')
            });
        }
        var number = result.ToString();
        Check.Require(number.EnumerateRunes().Count() <= 255, 400, "document_number_format_invalid");
        return number;
    }

    private static List<(string Value, bool IsToken)> Parse(string format)
    {
        Check.Require(format is not null && format.EnumerateRunes().Count() is >= 1 and <= 255 && !format.Contains('\0'),
            400, "document_number_format_invalid");
        var parts = new List<(string, bool)>();
        var start = 0;
        for (var i = 0; i < format!.Length; i++)
        {
            Check.Require(format[i] != '}', 400, "document_number_format_invalid");
            if (format[i] != '{') continue;
            if (i > start) parts.Add((format[start..i], false));
            var end = format.IndexOf('}', i + 1);
            Check.Require(end >= 0, 400, "document_number_format_invalid");
            var token = format[(i + 1)..end];
            Check.Require(token is "code" or "yyyy" or "MM" or "seq", 400, "document_number_format_invalid");
            parts.Add((token, true));
            i = end;
            start = end + 1;
        }
        if (start < format.Length) parts.Add((format[start..], false));
        return parts;
    }
}
