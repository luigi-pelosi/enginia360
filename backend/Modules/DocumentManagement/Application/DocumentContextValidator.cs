using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Modules.Organizations;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Application;

public sealed record DocumentContext(Guid OrganizationId, Guid CompanyId, Guid DocumentTypeId,
    Guid? SalesOrganizationId, Guid? PurchasingOrganizationId, Guid? SiteId, DateOnly DocumentDate);

public static class DocumentContextValidator
{
    // Il chiamante verifica i propri permessi prima di usare questo contratto strutturale.
    public static async Task<DocumentType> Validate(AppDb db, DocumentContext context, DocumentDomain? domain = null)
    {
        ValidateShape(context);
        if (!await DocumentOrganizationDirectory.IsCompanyEligible(db, context.OrganizationId, context.CompanyId))
            throw new ApiException(400, "document_company_ineligible", "companyId");
        var type = await DocumentResolverStore.FindType(db, context.DocumentTypeId, domain);
        if (type is not { IsActive: true }) throw new ApiException(400, "document_type_ineligible", "documentTypeId");
        ValidateCommercialShape(type.CommercialContextType, context.SalesOrganizationId, context.PurchasingOrganizationId);
        if (context.SiteId is Guid site && !await DocumentOrganizationDirectory.IsEligible(db, context.OrganizationId,
            context.CompanyId, "sites", site))
            throw new ApiException(400, "document_site_ineligible", "siteId");
        if (context.SalesOrganizationId is Guid sales && !await DocumentOrganizationDirectory.IsEligible(db,
            context.OrganizationId, context.CompanyId, "sales-organizations", sales, context.SiteId))
            throw new ApiException(400, "document_sales_organization_ineligible", "salesOrganizationId");
        if (context.PurchasingOrganizationId is Guid purchasing && !await DocumentOrganizationDirectory.IsEligible(db,
            context.OrganizationId, context.CompanyId, "purchasing-organizations", purchasing, context.SiteId, requireSiteCoverage: true))
            throw new ApiException(400, "document_purchasing_organization_ineligible", "purchasingOrganizationId");
        return type;
    }

    internal static void ValidateShape(DocumentContext context)
    {
        Check.Require(context.OrganizationId != Guid.Empty && context.CompanyId != Guid.Empty && context.DocumentTypeId != Guid.Empty &&
            context.SiteId != Guid.Empty && context.SalesOrganizationId != Guid.Empty && context.PurchasingOrganizationId != Guid.Empty,
            400, "document_context_invalid");
    }

    internal static void ValidateCommercialShape(CommercialContextType type, Guid? sales, Guid? purchasing)
    {
        if ((type == CommercialContextType.SALES) != sales.HasValue)
            throw new ApiException(400, "document_commercial_context_invalid", "salesOrganizationId");
        if ((type == CommercialContextType.PURCHASE) != purchasing.HasValue)
            throw new ApiException(400, "document_commercial_context_invalid", "purchasingOrganizationId");
    }
}
