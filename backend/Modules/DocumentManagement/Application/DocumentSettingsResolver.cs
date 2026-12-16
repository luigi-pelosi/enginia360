using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Application;

internal static class DocumentSettingsResolver
{
    internal static async Task<EffectiveDocumentSettings> Resolve(AppDb db, DocumentContext context, bool includeCustomization = false)
    {
        var company = await DocumentResolverStore.FindCompanySettings(db, context, includeCustomization);
        if (company is not { IsActive: true }) throw new ApiException(409, "document_company_settings_inactive");
        var commercial = await DocumentResolverStore.FindCommercialSettings(db, context, company.Id);
        if (commercial is { IsActive: false }) throw new ApiException(409, "document_commercial_settings_inactive");
        return new(company, commercial);
    }
}
