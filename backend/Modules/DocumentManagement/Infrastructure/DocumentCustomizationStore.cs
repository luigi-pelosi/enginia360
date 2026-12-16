using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.Organizations;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

internal static class DocumentCustomizationStore
{
    // Ignora le regole del campo rimosso senza riscrivere configurazioni e storico.
    internal const string ActiveRules = "(d.customization #- '{fields,subject}')";

    // Le etichette riaprono anche scelte divenute inattive; non rendono la scelta eleggibile.
    internal const string ReferenceJoins = """
         LEFT JOIN foundation.site custom_site ON custom_site.tenant_id=d.tenant_id AND custom_site.company_id=d.company_id
            AND custom_site.id::text=d.customization #>> '{fields,siteId,defaultValue}'
         LEFT JOIN foundation.currency custom_currency ON custom_currency.code=d.customization #>> '{fields,currencyCode,defaultValue}'
        """;
    internal const string References = """
        jsonb_strip_nulls(jsonb_build_object(
            'siteId',CASE WHEN custom_site.id IS NOT NULL THEN jsonb_build_object('id',custom_site.id,'name',custom_site.name,'code',custom_site.code) END,
            'currencyCode',CASE WHEN custom_currency.code IS NOT NULL THEN jsonb_build_object('id',custom_currency.code,'name',custom_currency.name,'code',custom_currency.code) END))
        """;

    internal static async Task ValidateReferences(AppDb db, Guid tenant, Guid company, DocumentCustomization customization)
    {
        if (customization.Initial("siteId") is { } site && !await DocumentOrganizationDirectory.IsEligible(db, tenant, company, "sites", Guid.Parse(site)))
            throw new ApiException(400, "document_invalid_field", "customization.fields.siteId.defaultValue");
        if (customization.Initial("currencyCode") is { } currency && !await DocumentStructureDirectory.CurrencyIsEnabled(db, currency))
            throw new ApiException(400, "document_invalid_field", "customization.fields.currencyCode.defaultValue");
    }

    internal static async Task<JsonElement> Profile(AppDb db, Guid tenant, Guid company, Guid type)
    {
        var json = (string?)await db.Scalar($$"""
            SELECT jsonb_build_object('customization',{{ActiveRules}}) || CASE WHEN refs.value='{}'::jsonb THEN '{}'::jsonb
                     ELSE jsonb_build_object('customizationReferences',refs.value) END
            FROM document.company_document_settings d {{ReferenceJoins}}
            CROSS JOIN LATERAL (SELECT {{References}}
                - CASE WHEN custom_site.is_enabled THEN ARRAY[]::text[] ELSE ARRAY['siteId'] END
                - CASE WHEN custom_currency.is_enabled THEN ARRAY[]::text[] ELSE ARRAY['currencyCode'] END AS value) refs
            WHERE d.tenant_id=@tenant AND d.company_id=@company AND d.document_type_id=@type AND d.is_active
            """, ("tenant", tenant), ("company", company), ("type", type));
        return JsonSerializer.Deserialize<JsonElement>(json ?? """{"customization":{}}""");
    }
}
