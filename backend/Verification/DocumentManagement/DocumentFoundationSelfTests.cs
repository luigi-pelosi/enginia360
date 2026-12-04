using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Shared.Validation;

namespace Enginia360.Verification.DocumentManagement;

public static partial class DocumentFoundationSelfTests
{
    public static void Run()
    {
        var date = new DateOnly(2026, 12, 2);
        NumberFormat.Validate("{code}/{yyyy}-{MM}/{seq}", "MONTHLY");
        Equal("F/{yyyy}/2026-12/00007", NumberFormat.Render("{code}/{yyyy}-{MM}/{seq}", "F/{yyyy}", date, 7, 5));
        Equal("0007", NumberFormat.Render("{seq}", "F", date, 7, 4));
        Equal("0007/0007", NumberFormat.Render("{seq}/{seq}", "F", date, 7, 4));
        Reject(() => NumberFormat.Validate("{yyyy}/{MM}", "MONTHLY"));
        Reject(() => NumberFormat.Validate("{yyyy}/{seq}", "MONTHLY"));
        Reject(() => NumberFormat.Validate("{seq}", "YEARLY"));
        Reject(() => NumberFormat.Validate("{YYYY}/{seq}", "YEARLY"));
        Reject(() => NumberFormat.Validate("{{seq}}", "NEVER"));
        Reject(() => NumberFormat.Validate("{seq}}", "NEVER"));
        Reject(() => NumberFormat.Render(new string('x', 252) + "{code}{seq}", "CODE", date, 7, 4));
        Equal("GLOBAL", DocumentNumberingService.PeriodKey("NEVER", date));
        Equal("2026", DocumentNumberingService.PeriodKey("YEARLY", date));
        Equal("2026-12", DocumentNumberingService.PeriodKey("MONTHLY", date));
        Equal(7L, DocumentNumberingService.NextSequence(7, 3, null));
        Equal(10L, DocumentNumberingService.NextSequence(7, 3, 7));
        Equal(13L, DocumentNumberingService.SelectSequence(10, 3, 13));
        Reject(() => DocumentNumberingService.SelectSequence(10, 3, 11));
        Reject(() => DocumentNumberingService.SelectSequence(10, 3, 7));
        Reject(() => DocumentNumberingService.NextSequence(1, 1, 9007199254740991L));
        Console.WriteLine("Document Foundation unit tests passed.");
    }

    private static void Equal<T>(T expected, T actual)
    {
        if (!EqualityComparer<T>.Default.Equals(expected, actual)) throw new Exception($"Expected {expected}; got {actual}.");
    }

    private static void Reject(Action action)
    {
        try { action(); }
        catch (ApiException) { return; }
        throw new Exception("Expected document validation error.");
    }
}
