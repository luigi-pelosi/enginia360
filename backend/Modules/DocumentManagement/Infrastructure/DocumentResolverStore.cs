using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

internal static class DocumentResolverStore
{
    // L'ordine di officina è accessibile da Vendite senza cambiare dominio documentale.
    internal const string StructureAreaFilter = """
        (@domain::text IS NULL OR domain = @domain
          OR (@domain = 'SALES' AND domain = 'WORKSHOP' AND code = 'WORKSHOP_ORDER' AND commercial_context_type = 'SALES'))
        """;

    internal static async Task<DocumentType?> FindType(AppDb db, Guid id, DocumentDomain? domain = null)
    {
        await using var cmd = await db.Command($"""
            SELECT id, code, commercial_context_type::text, numbering_mode::text, numbering_namespace, is_active
            FROM document.document_types WHERE id=@id AND {StructureAreaFilter}
            """, ("id", id), ("domain", domain?.ToString()));
        await using var row = await cmd.ExecuteReaderAsync();
        return await row.ReadAsync() ? new(row.GetGuid(0), row.GetString(1),
            Enum.Parse<CommercialContextType>(row.GetString(2)), Enum.Parse<DocumentNumberingMode>(row.GetString(3)),
            row.GetString(4), row.GetBoolean(5)) : null;
    }

    internal static async Task<CompanyDocumentSettings?> FindCompanySettings(AppDb db, DocumentContext context, bool includeCustomization)
    {
        var rules = includeCustomization ? DocumentCustomizationStore.ActiveRules + "::text" : "NULL::text";
        await using var cmd = await db.Command($"""
            SELECT id, default_series_id, numbering_trigger::text, allow_manual_numbering, internal_registration_enabled, is_active,
                   {rules}
            FROM document.company_document_settings d
            WHERE tenant_id=@t AND company_id=@c AND document_type_id=@type
            """, ("t", context.OrganizationId), ("c", context.CompanyId), ("type", context.DocumentTypeId));
        await using var row = await cmd.ExecuteReaderAsync();
        return await row.ReadAsync() ? new(row.GetGuid(0), row.IsDBNull(1) ? null : row.GetGuid(1),
            row.IsDBNull(2) ? null : Enum.Parse<DocumentNumberingTrigger>(row.GetString(2)),
            row.GetBoolean(3), row.GetBoolean(4), row.GetBoolean(5), row.IsDBNull(6) ? null : row.GetString(6)) : null;
    }

    internal static async Task<CommercialDocumentSettings?> FindCommercialSettings(AppDb db, DocumentContext context, Guid companySettingId)
    {
        var owner = context.SalesOrganizationId ?? context.PurchasingOrganizationId;
        if (owner is null) return null;
        var kind = context.SalesOrganizationId.HasValue ? "sales" : "purchasing";
        await using var cmd = await db.Command($"""
            SELECT default_series_id, is_active
            FROM document.{kind}_organization_document_settings
            WHERE tenant_id=@t AND company_id=@c AND document_type_id=@type
              AND company_document_setting_id=@setting AND {kind}_organization_id=@owner
            """, ("t", context.OrganizationId), ("c", context.CompanyId), ("type", context.DocumentTypeId),
            ("setting", companySettingId), ("owner", owner));
        await using var row = await cmd.ExecuteReaderAsync();
        return await row.ReadAsync() ? new(row.IsDBNull(0) ? null : row.GetGuid(0), row.GetBoolean(1)) : null;
    }

    internal static async Task<IReadOnlyList<DocumentSeries>> FindSeries(AppDb db, DocumentContext context, Guid? id, bool? siteSpecific)
    {
        await using var cmd = await db.Command("""
            SELECT s.id,s.code,s.site_id,s.number_format,s.number_padding,s.reset_policy::text,s.starting_number,s.increment_by
            FROM document.document_series s
            WHERE s.tenant_id=@t AND s.company_id=@c AND s.document_type_id=@type AND s.is_active
              AND (@id::uuid IS NULL OR s.id=@id)
              AND (s.site_id IS NULL OR s.site_id=@site::uuid)
              AND (@specific::boolean IS NULL OR (s.site_id IS NOT NULL)=@specific)
              AND (s.valid_from IS NULL OR s.valid_from<=@date) AND (s.valid_to IS NULL OR s.valid_to>=@date)
              AND (NOT EXISTS (SELECT 1 FROM document.document_series_sales_organizations a
                    WHERE a.document_series_id=s.id AND a.tenant_id=s.tenant_id
                      AND a.company_id=s.company_id AND a.document_type_id=s.document_type_id)
                   OR EXISTS (SELECT 1 FROM document.document_series_sales_organizations a
                    WHERE a.document_series_id=s.id AND a.tenant_id=s.tenant_id
                      AND a.company_id=s.company_id AND a.document_type_id=s.document_type_id AND a.sales_organization_id=@sales::uuid))
              AND (NOT EXISTS (SELECT 1 FROM document.document_series_purchasing_organizations a
                    WHERE a.document_series_id=s.id AND a.tenant_id=s.tenant_id
                      AND a.company_id=s.company_id AND a.document_type_id=s.document_type_id)
                   OR EXISTS (SELECT 1 FROM document.document_series_purchasing_organizations a
                    WHERE a.document_series_id=s.id AND a.tenant_id=s.tenant_id
                      AND a.company_id=s.company_id AND a.document_type_id=s.document_type_id AND a.purchasing_organization_id=@purchasing::uuid))
            LIMIT 2
            """, ("t", context.OrganizationId), ("c", context.CompanyId), ("type", context.DocumentTypeId),
            ("id", id), ("site", context.SiteId), ("specific", siteSpecific), ("date", context.DocumentDate),
            ("sales", context.SalesOrganizationId), ("purchasing", context.PurchasingOrganizationId));
        var result = new List<DocumentSeries>();
        await using var rows = await cmd.ExecuteReaderAsync();
        while (await rows.ReadAsync()) result.Add(new(rows.GetGuid(0), rows.GetString(1), rows.IsDBNull(2) ? null : rows.GetGuid(2),
            rows.GetString(3), rows.GetInt32(4), Enum.Parse<DocumentNumberingResetPolicy>(rows.GetString(5)), rows.GetInt64(6), rows.GetInt32(7)));
        return result;
    }

    internal static async Task<long?> ReadSequence(AppDb db, DocumentContext context, Guid seriesId, string period, bool forUpdate = false) =>
        (long?)await db.Scalar("""
            SELECT last_number FROM document.document_number_sequences
            WHERE tenant_id=@t AND document_series_id=@series AND period_key=@period
            """ + (forUpdate ? " FOR UPDATE" : ""), ("t", context.OrganizationId), ("series", seriesId), ("period", period));

    internal static Task<int> AdvanceSequence(AppDb db, DocumentContext context, Guid seriesId, string period, long? previous, long next) =>
        db.Execute("""
            INSERT INTO document.document_number_sequences (tenant_id,document_series_id,period_key,last_number)
            VALUES (@t,@series,@period,@next)
            ON CONFLICT (document_series_id,period_key) DO UPDATE SET last_number=excluded.last_number, updated_at=now()
            WHERE document.document_number_sequences.tenant_id=excluded.tenant_id
              AND document.document_number_sequences.last_number=@previous::bigint
            """, ("t", context.OrganizationId), ("series", seriesId), ("period", period), ("previous", previous), ("next", next));

    internal static async Task<(DocumentNumberingResult Result, string Fingerprint)?> FindAllocation(AppDb db, DocumentContext context,
        string key)
    {
        await using var cmd = await db.Command("""
            SELECT id,document_series_id,period_key,sequence_number,formatted_number,allocated_at,request_fingerprint
            FROM document.document_number_allocations WHERE tenant_id=@t AND company_id=@c AND idempotency_key=@key
            """, ("t", context.OrganizationId), ("c", context.CompanyId), ("key", key));
        await using var row = await cmd.ExecuteReaderAsync();
        return await row.ReadAsync() ? (new(row.GetGuid(0), row.GetGuid(1), row.GetString(2), row.GetInt64(3), row.GetString(4), row.GetDateTime(5)),
            row.GetString(6)) : null;
    }

    internal static async Task<DocumentNumberingResult> InsertAllocation(AppDb db, DocumentNumberingRequest request, Guid? actor,
        string fingerprint, string numberingNamespace, Guid seriesId, string period, long sequence, string formattedNumber)
    {
        var c = request.Context;
        await using var cmd = await db.Command("""
            INSERT INTO document.document_number_allocations
            (tenant_id,company_id,document_type_id,document_series_id,sales_organization_id,purchasing_organization_id,site_id,
             document_id,numbering_namespace,period_key,sequence_number,formatted_number,number_role,document_date,idempotency_key,
             request_fingerprint,allocated_by)
            VALUES (@t,@company,@type,@series,@sales::uuid,@purchasing::uuid,@site::uuid,@document,@namespace,@period,@seq,
                    @formatted,@role,@date,@key,@fingerprint,@actor::uuid)
            RETURNING id,allocated_at
            """, ("t", c.OrganizationId), ("company", c.CompanyId), ("type", c.DocumentTypeId), ("series", seriesId),
            ("sales", c.SalesOrganizationId), ("purchasing", c.PurchasingOrganizationId), ("site", c.SiteId),
            ("document", request.DocumentId), ("namespace", numberingNamespace), ("period", period), ("seq", sequence),
            ("formatted", formattedNumber), ("role", request.NumberRole.ToString()), ("date", c.DocumentDate),
            ("key", request.IdempotencyKey), ("fingerprint", fingerprint), ("actor", actor));
        await using var row = await cmd.ExecuteReaderAsync();
        if (!await row.ReadAsync()) throw new InvalidOperationException("Document allocation was not returned.");
        return new(row.GetGuid(0), seriesId, period, sequence, formattedNumber, row.GetDateTime(1));
    }
}
