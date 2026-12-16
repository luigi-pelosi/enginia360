using static Enginia360.Modules.DocumentManagement.Presentation.DocumentPermissions;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

// Proiezioni amministrative esplicite: le colonne tecniche non appartengono al contratto HTTP/audit.
internal sealed record DocumentRows(string Table, string Joins, string Columns, string Search, string Sort, string? Active = "d.is_active")
{
    private const string TypeJoin = "JOIN document.document_types t ON t.id=d.document_type_id";
    private const string TypeNames = "'documentTypeId',t.id,'documentTypeCode',t.code,'documentTypeName',t.name,'commercialContextType',t.commercial_context_type,'numberingMode',t.numbering_mode,";
    private const string SeriesNames = "'seriesId',s.id,'seriesCode',s.code,'seriesName',s.name,";
    private const string SiteName = "'siteId',d.site_id,'siteName',site.name,'siteCode',site.code,";
    private const string SiteJoin = " LEFT JOIN foundation.site site ON (site.tenant_id,site.company_id,site.id)=(d.tenant_id,d.company_id,d.site_id) ";
    private const string SeriesJoin = " JOIN document.document_series s ON (s.tenant_id,s.company_id,s.id)=(d.tenant_id,d.company_id,d.document_series_id) ";
    private const string DefaultJoin = " LEFT JOIN document.document_series ds ON (ds.tenant_id,ds.company_id,ds.id)=(d.tenant_id,d.company_id,d.default_series_id) ";
    private const string DefaultName = "'defaultSeriesId',d.default_series_id,'defaultSeriesName',ds.name,'defaultSeriesCode',ds.code,";
    private const string Version = "'version',d.version,'isActive',d.is_active,";
    private const string CompanyId = "'companyId',d.company_id,";
    private const string Created = "'createdAt',d.created_at,'updatedAt',d.updated_at";
    private const string CommercialSearch = "concat_ws(' ',t.code,t.name,o.code,o.name,ds.code,ds.name)";

    public static DocumentRows For(string section) => section switch
    {
        Types => new("document_types", "", """
            'code',d.code,'name',d.name,'description',d.description,'domain',d.domain,'direction',d.direction,
            'commercialContextType',d.commercial_context_type,'numberingMode',d.numbering_mode,
            'numberingNamespace',d.numbering_namespace,'isSystem',d.is_system,'isActive',d.is_active,
            """ + Created, "concat_ws(' ',d.code,d.name,d.description,d.domain)", "d.code"),
        Company => new("company_document_settings", TypeJoin + DefaultJoin + DocumentCustomizationStore.ReferenceJoins,
            CompanyId + TypeNames + DefaultName + Version + $"""
            'numberingTrigger',d.numbering_trigger,'allowManualNumbering',d.allow_manual_numbering,
            'internalRegistrationEnabled',d.internal_registration_enabled,'customization',{DocumentCustomizationStore.ActiveRules},
            'customizationReferences',{DocumentCustomizationStore.References},
            """ + Created, "concat_ws(' ',t.code,t.name,ds.code,ds.name)", "t.code"),
        Sales => Commercial(false),
        Purchasing => Commercial(true),
        Series => new("document_series", TypeJoin + SiteJoin + """
             LEFT JOIN LATERAL (
                SELECT jsonb_agg(a.id ORDER BY a.id) ids,
                       jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'code',a.code) ORDER BY a.id) options
                FROM (
                    SELECT o.id,o.name,o.code FROM document.document_series_sales_organizations link
                    JOIN foundation.sales_organization o ON (o.tenant_id,o.company_id,o.id)=(link.tenant_id,link.company_id,link.sales_organization_id)
                    WHERE link.tenant_id=d.tenant_id AND link.document_series_id=d.id
                    UNION ALL
                    SELECT o.id,o.name,o.code FROM document.document_series_purchasing_organizations link
                    JOIN foundation.purchasing_organization o ON (o.tenant_id,o.id)=(link.tenant_id,link.purchasing_organization_id)
                    WHERE link.tenant_id=d.tenant_id AND link.document_series_id=d.id
                ) a
             ) org ON true
            """, CompanyId + TypeNames + SiteName + Version + """
            'code',d.code,'name',d.name,'numberFormat',d.number_format,'numberPadding',d.number_padding,
            'resetPolicy',d.reset_policy,'startingNumber',d.starting_number,'incrementBy',d.increment_by,
            'validFrom',d.valid_from,'validTo',d.valid_to,'organizationIds',coalesce(org.ids,'[]'::jsonb),
            'organizationOptions',coalesce(org.options,'[]'::jsonb),
            """ + Created, "concat_ws(' ',d.code,d.name,t.code,t.name,site.name)", "d.code"),
        Sequences => new("document_number_sequences", "JOIN document.document_series s ON (s.tenant_id,s.id)=(d.tenant_id,d.document_series_id) JOIN document.document_types t ON t.id=s.document_type_id",
            "'companyId',s.company_id," + TypeNames + SeriesNames + "'periodKey',d.period_key,'lastNumber',d.last_number," + Created,
            "concat_ws(' ',s.code,s.name,t.code,t.name,d.period_key)", "s.code,d.period_key DESC", "s.is_active"),
        Allocations => new("document_number_allocations", TypeJoin + SeriesJoin + SiteJoin + """
             LEFT JOIN foundation.sales_organization so ON (so.tenant_id,so.company_id,so.id)=(d.tenant_id,d.company_id,d.sales_organization_id)
             LEFT JOIN foundation.purchasing_organization po ON (po.tenant_id,po.id)=(d.tenant_id,d.purchasing_organization_id)
             LEFT JOIN foundation."user" actor ON actor.id=d.allocated_by
            """, CompanyId + TypeNames + SeriesNames + SiteName + """
            'documentId',d.document_id,'salesOrganizationId',d.sales_organization_id,'purchasingOrganizationId',d.purchasing_organization_id,
            'organizationName',coalesce(so.name,po.name),'numberingNamespace',d.numbering_namespace,'periodKey',d.period_key,
            'sequenceNumber',d.sequence_number,'formattedNumber',d.formatted_number,'numberRole',d.number_role,
            'documentDate',d.document_date,'allocatedBy',d.allocated_by,'allocatedAt',d.allocated_at,
            'actorName',nullif(concat_ws(' ',actor.first_name,actor.last_name),'')
            """, "concat_ws(' ',s.code,s.name,t.code,t.name,d.formatted_number,d.period_key,d.document_id::text)", "d.allocated_at DESC", "s.is_active"),
        _ => throw new ArgumentOutOfRangeException(nameof(section))
    };

    private static DocumentRows Commercial(bool purchasing)
    {
        var owner = purchasing ? "purchasing_organization" : "sales_organization";
        var ownerId = purchasing ? "purchasingOrganizationId" : "salesOrganizationId";
        var companyScope = purchasing ? "" : " AND o.company_id=d.company_id";
        return new(owner + "_document_settings", TypeJoin + DefaultJoin + $" JOIN foundation.{owner} o ON o.tenant_id=d.tenant_id AND o.id=d.{owner}_id{companyScope}",
            CompanyId + TypeNames + DefaultName + Version + $"'companyDocumentSettingId',d.company_document_setting_id,'companyDocumentSettingName',t.name,'companyDocumentSettingCode',t.code,'{ownerId}',o.id,'organizationName',o.name,'organizationCode',o.code," + Created,
            CommercialSearch, "t.code,o.name");
    }
}
