using Enginia360.Modules.Geography;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.BusinessPartners;

internal static class BusinessPartnerSearch
{
    public enum Scope { None, Identity, Address, Fiscal }

    public static IEnumerable<string> Fields(Scope scope) => scope switch
    {
        Scope.Identity => ["bpCode", "bpName", "bpTaxId"],
        Scope.Address => ["bpCode", "bpName", "bpTaxId", "bpCountry", "bpPostalCode", "bpCity"],
        Scope.Fiscal => ["bpCode", "bpName", "bpTaxId", "bpTaxType", "bpTaxCountry"],
        _ => []
    };

    public static Advanced Parse(IQueryCollection query, Scope scope, string error = "validation_error")
    {
        var fields = Fields(scope);
        var values = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (key, raw) in query)
        {
            if (!key.StartsWith("bp", StringComparison.OrdinalIgnoreCase)) continue;
            if (!fields.Contains(key, StringComparer.Ordinal) || raw.Count != 1 || raw[0] is not { } text || text.Any(char.IsControl))
                throw new ApiException(400, error, key);

            var value = text.Trim();
            var valid = key switch
            {
                "bpCode" or "bpTaxId" => value.Length is >= 1 and <= 100,
                "bpName" => value.Length is >= 1 and <= 500,
                "bpCity" => value.Length is >= 1 and <= 200,
                "bpPostalCode" => value.Length is >= 1 and <= 30,
                "bpCountry" or "bpTaxCountry" => CountryCodes.All.Contains(value, StringComparer.Ordinal),
                "bpTaxType" => value is "VAT" or "FISCAL_CODE" or "FOREIGN_TAX_ID",
                _ => false
            };
            if (key == "bpTaxId") value = PartnerInput.NormalizeTax(value);
            if (!valid || value.Length == 0) throw new ApiException(400, error, key);
            values.Add(key, value);
        }
        return new Advanced(values);
    }

    public sealed class Advanced
    {
        private readonly Dictionary<string, string> values;

        internal Advanced(Dictionary<string, string> values) => this.values = values;

        public IEnumerable<(string Name, object? Value)> Parameters => values.Select(v => (v.Key, (object?)v.Value));

        // Only fixed SQL fragments are emitted; each child group is matched on a single row.
        public string Match(string partner)
        {
            var root = new List<string>();
            var tax = new List<string>();
            var address = new List<string>();
            void Add(List<string> group, string field, string sql)
            {
                if (values.ContainsKey(field)) group.Add(sql);
            }
            void Child(string table, string alias, List<string> criteria)
            {
                if (criteria.Count != 0)
                    root.Add($"EXISTS (SELECT 1 FROM masterdata.{table} {alias} WHERE " +
                        $"({alias}.tenant_id, {alias}.business_partner_id) = ({partner}.tenant_id, {partner}.id) AND " +
                        string.Join(" AND ", criteria) + ")");
            }

            Add(root, "bpCode", $"strpos(lower({partner}.code), lower(@bpCode)) > 0");
            Add(root, "bpName", $"strpos(lower(concat_ws(' ', {partner}.legal_name, {partner}.first_name, {partner}.last_name)), lower(@bpName)) > 0");
            Add(tax, "bpTaxId", """
                (tax.normalized_value = @bpTaxId OR (tax.identifier_type = 'VAT'
                    AND NOT starts_with(tax.normalized_value, tax.country_code)
                    AND tax.country_code || tax.normalized_value = @bpTaxId))
                """);
            Add(tax, "bpTaxType", "tax.identifier_type = @bpTaxType");
            Add(tax, "bpTaxCountry", "tax.country_code = @bpTaxCountry");
            Add(address, "bpCountry", "addr.country_code = @bpCountry");
            Add(address, "bpPostalCode", "strpos(lower(addr.postal_code), lower(@bpPostalCode)) > 0");
            Add(address, "bpCity", "strpos(lower(addr.city), lower(@bpCity)) > 0");
            Child("business_partner_tax_identifier", "tax", tax);
            Child("business_partner_address", "addr", address);
            return root.Count == 0 ? "TRUE" : string.Join(" AND ", root);
        }
    }

    // Gli alias sono definiti dalle query chiamanti, mai dalla richiesta.
    // Tenant, permessi, stato e idoneità restano responsabilità di ciascun contesto.
    public static string Match(string partner) => $"""
        (@partnerSearch = ''
         OR strpos(lower(concat_ws(' ', {partner}.legal_name, {partner}.first_name, {partner}.last_name, {partner}.code)), lower(@partnerSearch)) > 0
         OR {partner}.id IN (
             SELECT tax.business_partner_id
             FROM masterdata.business_partner_tax_identifier tax
             WHERE tax.tenant_id = @partnerTenant AND (
                 strpos(lower(tax.value), lower(@partnerSearch)) > 0
                 OR (@partnerTaxSearch <> '' AND strpos(tax.normalized_value, @partnerTaxSearch) > 0)
                 OR (tax.identifier_type = 'VAT' AND length(@partnerTaxSearch) > 2
                     AND starts_with(tax.country_code || tax.normalized_value, @partnerTaxSearch)))))
        """;

    public static (string Name, object? Value)[] Parameters(Guid tenant, string? search)
    {
        var text = search?.Trim() ?? "";
        return [("partnerTenant", tenant), ("partnerSearch", text), ("partnerTaxSearch", PartnerInput.NormalizeTax(text))];
    }
}
