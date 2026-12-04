using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.DocumentManagement.Application;

internal static class DocumentSeriesResolver
{
    internal static async Task<ResolvedDocumentSeries> Resolve(AppDb db, DocumentContext context,
        EffectiveDocumentSettings settings, Guid? requestedSeriesId)
    {
        async Task<ResolvedDocumentSeries?> Find(Guid id, DocumentSeriesSource source)
        {
            var matches = await DocumentResolverStore.FindSeries(db, context, id, siteSpecific: null);
            return matches.Count == 0 ? null : new(matches[0], source);
        }

        if (requestedSeriesId is Guid explicitId)
            return await Find(explicitId, DocumentSeriesSource.REQUESTED)
                ?? throw new ApiException(400, "document_series_requested_ineligible", "requestedSeriesId");
        if (settings.Commercial?.DefaultSeriesId is Guid commercialId)
            return await Find(commercialId, DocumentSeriesSource.COMMERCIAL_DEFAULT)
                ?? throw new ApiException(409, "document_series_commercial_default_ineligible");
        if (settings.Company.DefaultSeriesId is Guid companyId &&
            await Find(companyId, DocumentSeriesSource.COMPANY_DEFAULT) is { } company)
            return company;

        if (context.SiteId.HasValue)
        {
            var site = Single(await DocumentResolverStore.FindSeries(db, context, null, siteSpecific: true), DocumentSeriesSource.SITE);
            if (site != null) return site;
        }
        return Single(await DocumentResolverStore.FindSeries(db, context, null, siteSpecific: false), DocumentSeriesSource.GENERAL)
            ?? throw new ApiException(409, "document_series_missing");
    }

    private static ResolvedDocumentSeries? Single(IReadOnlyList<DocumentSeries> series, DocumentSeriesSource source) =>
        series.Count switch
        {
            0 => null,
            1 => new(series[0], source),
            _ => throw new ApiException(409, "document_series_ambiguous")
        };
}
