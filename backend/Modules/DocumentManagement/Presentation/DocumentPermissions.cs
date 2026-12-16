namespace Enginia360.Modules.DocumentManagement.Presentation;

internal static class DocumentPermissions
{
    public const string Types = "document-types", Company = "document-company-settings", Sales = "document-sales-settings",
        Purchasing = "document-purchasing-settings", Series = "document-series", Sequences = "document-sequences",
        Allocations = "document-allocations", Simulation = "document-simulation";
    public const string Simulate = Simulation + ".simulate";
    public const string StructurePreview = "document-structure.preview";

    public static readonly string[] All = [Types + ".read", Company + ".read", Company + ".create", Company + ".update",
        .. new[] { Sales, Purchasing, Series }.SelectMany(section => new[] { "read", "create", "update", "delete" }.Select(action => section + "." + action)),
        Sequences + ".read", Allocations + ".read", Simulate, StructurePreview];

    public static string[] For(string section) => All.Where(code => code.StartsWith(section + ".", StringComparison.Ordinal)).ToArray();
}
