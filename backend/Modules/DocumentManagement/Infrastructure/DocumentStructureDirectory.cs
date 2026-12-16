using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.BusinessPartners;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Shared.Validation;
using Npgsql;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

internal sealed class DocumentStructureDirectory(AppDb db, Guid tenant, Guid company)
{
    private const string ItemSource = """
        FROM masterdata.catalog_item i
        JOIN masterdata.catalog_item_type kind ON kind.tenant_id=i.tenant_id AND kind.id=i.item_type_id
        JOIN masterdata.catalog_unit_of_measure b ON b.tenant_id=i.tenant_id AND b.id=i.base_uom_id AND b.is_active
        LEFT JOIN masterdata.catalog_brand brand ON brand.tenant_id=i.tenant_id AND brand.id=i.brand_id
        """;
    private const string ActiveItem = "i.tenant_id=@tenant AND i.status='ACTIVE'";
    private const string UnitSource = """
        JOIN masterdata.catalog_unit_of_measure u ON u.tenant_id=i.tenant_id AND u.is_active
        LEFT JOIN masterdata.catalog_item_unit x ON x.tenant_id=i.tenant_id AND x.item_id=i.id AND x.uom_id=u.id AND x.is_active
        """;
    private const string AssociatedUnit = "(u.id=b.id OR x.uom_id IS NOT NULL)";
    private const string ActivePartner = "p.tenant_id=@tenant AND p.status='ACTIVE'";
    private const string PartnerName = "coalesce(p.legal_name,concat_ws(' ',p.first_name,p.last_name))";
    private const string AddressLine = "concat_ws(' ',a.street,a.street_number)";

    public Task<DocumentPage> Options(string kind, Guid? item, Guid? partner, string? query, int page, int pageSize,
        DocumentDomain? domain = null, BusinessPartnerSearch.Advanced? advanced = null)
    {
        var select = kind switch
        {
            "types" => $"""
                SELECT jsonb_build_object('id',id,'name',name,'code',code,'commercialContextType',commercial_context_type) item,
                       row_number() OVER (ORDER BY lower(name),name,id) sort_order
                FROM document.document_types WHERE is_active
                  AND {DocumentResolverStore.StructureAreaFilter}
                  AND (@q::text IS NULL OR strpos(lower(concat_ws(' ',name,code)),lower(@q))>0)
                """,
            "items" => $"""
                SELECT jsonb_build_object('id',i.id,'name',i.name,'code',i.code,'baseUomCode',b.code) item,
                       row_number() OVER (ORDER BY lower(i.name),i.name,i.id) sort_order
                {ItemSource} WHERE {ActiveItem}
                  AND (@q::text IS NULL OR strpos(lower(concat_ws(' ',i.name,i.code)),lower(@q))>0)
                """,
            "item-uoms" => $"""
                SELECT jsonb_build_object('id',u.id,'name',u.name,'code',u.code) item,
                       row_number() OVER (ORDER BY (u.id=b.id) DESC,lower(u.name),u.name,u.id) sort_order
                {ItemSource} {UnitSource}
                WHERE {ActiveItem} AND i.id=@item::uuid AND {AssociatedUnit}
                  AND (@q::text IS NULL OR strpos(lower(concat_ws(' ',u.name,u.code)),lower(@q))>0)
                """,
            "business-partners" => $"""
                SELECT jsonb_build_object('id',p.id,'name',{PartnerName},'code',p.code) item,
                       row_number() OVER (ORDER BY lower({PartnerName}),p.id) sort_order
                FROM masterdata.business_partner p WHERE {ActivePartner}
                  AND {BusinessPartnerSearch.Match("p")} AND {advanced?.Match("p") ?? "TRUE"}
                """,
            "party-choices" => $"""
                SELECT jsonb_build_object(
                           'partner',jsonb_build_object('id',p.id,'name',{PartnerName},'code',p.code),
                           'address',CASE WHEN a.id IS NOT NULL THEN
                               jsonb_build_object('id',a.id,'name',concat_ws(' · ',nullif(btrim(a.label),''),{AddressLine},a.city)) END) item,
                       row_number() OVER (ORDER BY lower({PartnerName}),p.id,lower(coalesce(a.label,a.street)),a.id) sort_order
                FROM masterdata.business_partner p
                LEFT JOIN masterdata.business_partner_address a ON a.tenant_id=p.tenant_id AND a.business_partner_id=p.id
                WHERE {ActivePartner} AND length(@q::text)>=2 AND {BusinessPartnerSearch.Match("p")}
                """,
            "partner-addresses" => $"""
                SELECT jsonb_build_object('id',a.id,'name',concat_ws(' · ',nullif(btrim(a.label),''),{AddressLine},a.city)) item,
                       row_number() OVER (ORDER BY lower(coalesce(a.label,a.street)),a.id) sort_order
                FROM masterdata.business_partner p
                JOIN masterdata.business_partner_address a ON a.tenant_id=p.tenant_id AND a.business_partner_id=p.id
                WHERE {ActivePartner} AND p.id=@partner::uuid
                  AND (@q::text IS NULL OR strpos(lower(concat_ws(' ',a.label,{AddressLine},a.city,a.postal_code)),lower(@q))>0)
                """,
            "currencies" => """
                SELECT jsonb_build_object('id',code,'name',name,'code',code) item,
                       row_number() OVER (ORDER BY lower(name),name,code) sort_order
                FROM foundation.currency WHERE is_enabled
                  AND (@q::text IS NULL OR strpos(lower(concat_ws(' ',name,code)),lower(@q))>0)
                """,
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        };
        return DocumentAdminStore.Page(db, select, page, pageSize, [("tenant", tenant), ("item", item), ("partner", partner),
            ("q", query), ("domain", domain?.ToString()), ..BusinessPartnerSearch.Parameters(tenant, query), ..(advanced?.Parameters ?? [])]);
    }

    public async Task EnsureCurrency(string code)
    {
        DocumentNumbers.Currency(code);
        if (!await CurrencyIsEnabled(db, code))
            throw new ApiException(400, "document_currency_ineligible", "currencyCode");
    }

    internal static async Task<bool> CurrencyIsEnabled(AppDb db, string code) =>
        await db.Scalar("SELECT EXISTS (SELECT 1 FROM foundation.currency WHERE code=@code AND is_enabled)", ("code", code)) is true;

    public async Task<(DocumentItemSnapshot Snapshot, DocumentQuantity Quantity)> Item(Guid item, Guid? unit, string quantity, DateTimeOffset now)
    {
        await using var command = await db.Command($"""
            SELECT i.code,coalesce(nullif(btrim(i.description),''),i.name),kind.kind,brand.code,brand.name,
                   i.commercial_category_code,i.commercial_family_code,b.id,b.code,u.id,u.code,
                   CASE WHEN u.id=b.id THEN '1' ELSE x.conversion_numerator::text END,
                   CASE WHEN u.id=b.id THEN '1' ELSE x.conversion_denominator::text END
            {ItemSource} {UnitSource}
            WHERE {ActiveItem} AND i.id=@item AND u.id=coalesce(@unit::uuid,b.id) AND {AssociatedUnit}
            """, ("tenant", tenant), ("item", item), ("unit", unit));
        await using var row = await command.ExecuteReaderAsync();
        if (!await row.ReadAsync())
            throw new ApiException(400, "document_item_or_unit_ineligible", unit == null ? "itemId" : "uomId");
        var snapshot = DocumentSnapshotFactory.Item(row.GetString(0), row.GetString(1), Enum.Parse<DocumentItemNature>(row.GetString(2)),
            Text(row, 3), Text(row, 4), Text(row, 5), Text(row, 6), now);
        var converted = DocumentQuantityResolver.Resolve(quantity, row.GetGuid(9), row.GetString(10), row.GetGuid(7),
            row.GetString(8), row.GetString(11), row.GetString(12));
        return (snapshot, converted);
    }

    public async Task<DocumentParty> CompanyParty(DocumentPartyRole role, DocumentContext context, DateTimeOffset now)
    {
        var snapshot = await CompanySnapshot(context.SiteId, context.DocumentDate, now);
        return new(Guid.NewGuid(), role, DocumentPartySourceType.COMPANY, company, null, snapshot.Address == null ? null : context.SiteId, snapshot);
    }

    public async Task<DocumentPartySnapshot> CompanySnapshot(Guid? siteId, DateOnly documentDate, DateTimeOffset now)
    {
        // La sede fornisce solo l'indirizzo; il paese fiscale è quello di stabilimento autorevole.
        await using var command = await db.Command("""
            SELECT c.code,c.name,s.name,s.address,s.postal_code,s.city,s.province,s.country_code,
                   tax.vat_number,tax.tax_code,tax.iso_code
            FROM foundation.company c
            LEFT JOIN foundation.site s ON s.tenant_id=c.tenant_id AND s.company_id=c.id AND s.id=@site::uuid AND s.is_enabled
            LEFT JOIN LATERAL (
                SELECT r.tax_identifier vat_number,x.tax_code,co.iso_code
                FROM taxmanagement.company_tax_configurations x
                JOIN taxmanagement.tax_types tt ON tt.id=x.tax_type_id AND tt.code='VAT'
                JOIN foundation.country co ON co.id=x.establishment_country_id
                LEFT JOIN taxmanagement.company_tax_registrations r ON r.tenant_id=x.tenant_id
                  AND r.company_tax_configuration_id=x.id AND r.country_id=x.establishment_country_id
                  AND r.registration_type='DOMESTIC' AND r.valid_from<=@date AND (r.valid_to IS NULL OR r.valid_to>=@date)
                WHERE x.tenant_id=c.tenant_id AND x.company_id=c.id AND x.status='ACTIVE'
            ) tax ON true
            WHERE c.tenant_id=@tenant AND c.id=@company AND c.is_enabled
            """, ("tenant", tenant), ("company", company), ("site", siteId), ("date", documentDate));
        await using var row = await command.ExecuteReaderAsync();
        if (!await row.ReadAsync()) throw new ApiException(400, "document_company_ineligible", "companyId");
        var address = row.IsDBNull(3) ? null : new DocumentAddressSnapshot(Text(row, 2), row.GetString(3), null,
            Text(row, 4), row.GetString(5), Text(row, 6), row.GetString(7));
        return DocumentSnapshotFactory.Party(Text(row, 0), row.GetString(1), null, Text(row, 8), Text(row, 9),
            Text(row, 10), address, null, null, now);
    }

    public async Task<DocumentParty> PartnerParty(DocumentPartyRole role, Guid partner, Guid? addressId, DateTimeOffset now)
    {
        var snapshot = await PartnerSnapshot(partner, addressId, now);
        return new(Guid.NewGuid(), role, DocumentPartySourceType.BUSINESS_PARTNER, null, partner, addressId, snapshot);
    }

    public async Task<DocumentPartySnapshot> PartnerSnapshot(Guid partner, Guid? addressId, DateTimeOffset now)
    {
        await using var command = await db.Command($"""
            SELECT p.code,{PartnerName},a.id,a.label,{AddressLine},a.additional_info,a.postal_code,a.city,a.province,a.country_code,
                   tax.vat_number,tax.tax_code,tax.country_code,
                   (SELECT value FROM masterdata.business_partner_contact_channel k WHERE k.tenant_id=p.tenant_id
                        AND k.business_partner_id=p.id AND k.is_primary AND k.channel_type='EMAIL'),
                   (SELECT value FROM masterdata.business_partner_contact_channel k WHERE k.tenant_id=p.tenant_id
                        AND k.business_partner_id=p.id AND k.is_primary AND k.channel_type IN ('PHONE','MOBILE')
                        ORDER BY (k.channel_type='PHONE') DESC LIMIT 1)
            FROM masterdata.business_partner p
            LEFT JOIN masterdata.business_partner_address a ON a.tenant_id=p.tenant_id AND a.business_partner_id=p.id AND a.id=@address::uuid
            LEFT JOIN LATERAL (
                SELECT min(value) FILTER (WHERE identifier_type='VAT') vat_number,
                       min(value) FILTER (WHERE identifier_type='FISCAL_CODE') tax_code,min(country_code) country_code
                FROM masterdata.business_partner_tax_identifier k
                WHERE k.tenant_id=p.tenant_id AND k.business_partner_id=p.id AND (a.id IS NULL OR k.country_code=a.country_code)
                  AND k.identifier_type IN ('VAT','FISCAL_CODE')
                HAVING count(DISTINCT country_code)=1 AND count(*) FILTER (WHERE identifier_type='VAT')<=1
                    AND count(*) FILTER (WHERE identifier_type='FISCAL_CODE')<=1
            ) tax ON true
            WHERE {ActivePartner} AND p.id=@partner
            """, ("tenant", tenant), ("partner", partner), ("address", addressId));
        await using var row = await command.ExecuteReaderAsync();
        if (!await row.ReadAsync()) throw new ApiException(400, "document_party_partner_ineligible", "businessPartnerId");
        if (addressId != null && row.IsDBNull(2)) throw new ApiException(400, "document_party_address_ineligible", "sourceAddressId");
        var address = row.IsDBNull(2) ? null : new DocumentAddressSnapshot(Text(row, 3), row.GetString(4), Text(row, 5),
            Text(row, 6), row.GetString(7), Text(row, 8), row.GetString(9));
        return DocumentSnapshotFactory.Party(Text(row, 0), row.GetString(1), null, Text(row, 10), Text(row, 11),
            Text(row, 12), address, Text(row, 13), Text(row, 14), now);
    }

    private static string? Text(NpgsqlDataReader row, int field) => row.IsDBNull(field) || string.IsNullOrWhiteSpace(row.GetString(field))
        ? null : row.GetString(field);
}
