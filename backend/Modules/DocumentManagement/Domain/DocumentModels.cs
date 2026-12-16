namespace Enginia360.Modules.DocumentManagement.Domain;

public enum DocumentDomain { SALES, PURCHASE, INVENTORY, WORKSHOP, ACCOUNTING }
public enum DocumentDirection { OUTBOUND, INBOUND, INTERNAL }
public enum CommercialContextType { NONE, SALES, PURCHASE }
public enum DocumentNumberingMode { INTERNAL, EXTERNAL, NONE }
public enum DocumentNumberingTrigger { ON_CREATION, ON_CONFIRMATION, ON_ISSUE }
public enum DocumentNumberingResetPolicy { NEVER, YEARLY, MONTHLY }

public sealed record DocumentType(Guid Id, string Code, CommercialContextType CommercialContextType,
    DocumentNumberingMode NumberingMode, string NumberingNamespace, bool IsActive);

internal sealed record CompanyDocumentSettings(Guid Id, Guid? DefaultSeriesId, DocumentNumberingTrigger? NumberingTrigger,
    bool AllowManualNumbering, bool InternalRegistrationEnabled, bool IsActive, string? Customization);

internal sealed record CommercialDocumentSettings(Guid? DefaultSeriesId, bool IsActive);

internal sealed record DocumentSeries(Guid Id, string Code, Guid? SiteId, string NumberFormat, int NumberPadding,
    DocumentNumberingResetPolicy ResetPolicy, long StartingNumber, int IncrementBy);

internal enum DocumentSeriesSource { REQUESTED, COMMERCIAL_DEFAULT, COMPANY_DEFAULT, SITE, GENERAL }

internal sealed record ResolvedDocumentSeries(DocumentSeries Series, DocumentSeriesSource Source);

internal sealed record EffectiveDocumentSettings(CompanyDocumentSettings Company, CommercialDocumentSettings? Commercial);
