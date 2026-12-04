using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Domain;
using Enginia360.Modules.DocumentManagement.Infrastructure;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;

namespace Enginia360.Modules.DocumentManagement.Application;

public enum DocumentNumberRole { DOCUMENT_NUMBER, INTERNAL_REGISTRATION }

public sealed record DocumentNumberingPreview(Guid? SeriesId, string? SeriesCode, string Source,
    string? PeriodKey, long? SequenceNumber, string? FormattedNumber);

internal sealed record DocumentNumberingRequest(DocumentContext Context, Guid DocumentId, Guid? RequestedSeriesId,
    DocumentNumberRole NumberRole, string IdempotencyKey, long? ManualSequenceNumber = null);

internal sealed record DocumentNumberingResult(Guid AllocationId, Guid SeriesId, string PeriodKey, long SequenceNumber,
    string FormattedNumber, DateTime AllocatedAt);

public static class DocumentNumberingService
{
    internal const long MaxSequenceNumber = 9007199254740991L;

    public static async Task<DocumentNumberingPreview> Preview(AppDb db, DocumentContext context, Guid? requestedSeriesId,
        DocumentNumberRole role)
    {
        ValidateRoleAndSeries(role, requestedSeriesId);
        var type = await DocumentContextValidator.Validate(db, context);
        var settings = await DocumentSettingsResolver.Resolve(db, context);
        var externalSource = WithoutAllocation(type, settings, role, requestedSeriesId);
        if (externalSource != null) return new(null, null, externalSource, null, null, null);
        var resolution = await DocumentSeriesResolver.Resolve(db, context, settings, requestedSeriesId);
        var series = resolution.Series;
        var period = PeriodKey(series.ResetPolicy.ToString(), context.DocumentDate);
        var next = NextSequence(series.StartingNumber, series.IncrementBy,
            await DocumentResolverStore.ReadSequence(db, context, series.Id, period));
        return new(series.Id, series.Code, resolution.Source.ToString(), period, next, Format(series, context.DocumentDate, next));
    }

    // Solo per use case interni: l'autorità corrente (compreso l'accesso al documento) è verificata dal chiamante.
    // La callback rifiuta con eccezione oppure restituisce l'identità di audit da una fonte attendibile (null per un attore di sistema).
    // Usa la stessa transazione dell'effetto documentale; questo servizio non esegue il commit.
    internal static async Task<DocumentNumberingResult?> Allocate(AppDb db, DocumentNumberingRequest request,
        Func<AppDb, DocumentNumberingRequest, Task<Guid?>> authorize)
    {
        ArgumentNullException.ThrowIfNull(authorize);
        var transaction = db.Database.CurrentTransaction;
        if (transaction == null || transaction.GetDbTransaction().IsolationLevel != IsolationLevel.ReadCommitted)
            throw new InvalidOperationException("Document numbering requires the caller's READ COMMITTED transaction.");
        ValidateRoleAndSeries(request.NumberRole, request.RequestedSeriesId);
        Check.Require(request.DocumentId != Guid.Empty && !string.IsNullOrWhiteSpace(request.IdempotencyKey) &&
            !request.IdempotencyKey.Contains('\0') && request.IdempotencyKey.EnumerateRunes().Count() <= 100,
            400, "document_numbering_request_invalid");
        var context = request.Context;
        DocumentContextValidator.ValidateShape(context);

        // Stesso confine delle mutazioni della struttura e dei permessi; non dipende dal middleware HTTP.
        await Security.Lock(db);
        var actor = await authorize(db, request);
        var fingerprint = Fingerprint(request);
        if (await DocumentResolverStore.FindAllocation(db, context, request.IdempotencyKey) is { } existing)
        {
            Check.Require(existing.Fingerprint == fingerprint, 409, "document_number_idempotency_conflict");
            return existing.Result;
        }

        var type = await DocumentContextValidator.Validate(db, context);
        var settings = await DocumentSettingsResolver.Resolve(db, context);
        if (WithoutAllocation(type, settings, request.NumberRole, request.RequestedSeriesId) != null)
        {
            Check.Require(!request.ManualSequenceNumber.HasValue, 400, "document_manual_numbering_forbidden");
            return null;
        }
        Check.Require(!request.ManualSequenceNumber.HasValue || settings.Company.AllowManualNumbering, 400, "document_manual_numbering_forbidden");
        var series = (await DocumentSeriesResolver.Resolve(db, context, settings, request.RequestedSeriesId)).Series;
        var period = PeriodKey(series.ResetPolicy.ToString(), context.DocumentDate);

        // Il savepoint impedisce di lasciare progressivi avanzati se un consumatore gestisce un conflitto applicativo.
        var savepoint = "document_number_" + Guid.NewGuid().ToString("N");
        await transaction.CreateSavepointAsync(savepoint);
        try
        {
            var previous = await DocumentResolverStore.ReadSequence(db, context, series.Id, period, forUpdate: true);
            var minimum = NextSequence(series.StartingNumber, series.IncrementBy, previous);
            var number = SelectSequence(minimum, series.IncrementBy, request.ManualSequenceNumber);
            var formatted = Format(series, context.DocumentDate, number);
            Check.Require(await DocumentResolverStore.AdvanceSequence(db, context, series.Id, period, previous, number) == 1,
                409, "document_sequence_conflict");
            var allocation = await DocumentResolverStore.InsertAllocation(db, request, actor, fingerprint, type.NumberingNamespace,
                series.Id, period, number, formatted);
            await db.Audit(actor, context.OrganizationId, "allocate", "document-number-allocations", allocation.AllocationId,
                new { before = (object?)null, after = allocation, request.DocumentId, request.NumberRole });
            await transaction.ReleaseSavepointAsync(savepoint);
            return allocation;
        }
        catch (Exception ex)
        {
            await transaction.RollbackToSavepointAsync(savepoint);
            await transaction.ReleaseSavepointAsync(savepoint);
            if (ex is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation, TableName: "document_number_allocations" })
                throw new ApiException(409, "document_number_conflict");
            throw;
        }
    }

    private static void ValidateRoleAndSeries(DocumentNumberRole role, Guid? requestedSeriesId) =>
        Check.Require(Enum.IsDefined(role) && requestedSeriesId != Guid.Empty, 400, "document_numbering_request_invalid");

    private static string? WithoutAllocation(DocumentType type, EffectiveDocumentSettings settings, DocumentNumberRole role,
        Guid? requestedSeriesId)
    {
        if (role == DocumentNumberRole.INTERNAL_REGISTRATION)
        {
            Check.Require(type.NumberingMode == DocumentNumberingMode.EXTERNAL && settings.Company.InternalRegistrationEnabled,
                409, "document_internal_registration_disabled");
            return null;
        }
        if (type.NumberingMode == DocumentNumberingMode.INTERNAL) return null;
        Check.Require(requestedSeriesId == null, 400, "document_series_not_applicable");
        return type.NumberingMode.ToString();
    }

    private static string Format(DocumentSeries series, DateOnly date, long sequence)
    {
        NumberFormat.Validate(series.NumberFormat, series.ResetPolicy.ToString());
        return NumberFormat.Render(series.NumberFormat, series.Code, date, sequence, series.NumberPadding);
    }

    internal static string PeriodKey(string resetPolicy, DateOnly date) => resetPolicy switch
    {
        "NEVER" => "GLOBAL",
        "YEARLY" => date.ToString("yyyy", CultureInfo.InvariantCulture),
        "MONTHLY" => date.ToString("yyyy-MM", CultureInfo.InvariantCulture),
        _ => throw new ApiException(400, "document_reset_policy_invalid")
    };

    internal static long NextSequence(long start, int increment, long? previous)
    {
        Check.Require(start is >= 1 and <= MaxSequenceNumber && increment > 0, 400, "document_sequence_settings_invalid");
        if (previous is null) return start;
        Check.Require(previous.Value is >= 1 && previous.Value <= MaxSequenceNumber - increment, 409, "document_sequence_exhausted");
        return previous.Value + increment;
    }

    internal static long SelectSequence(long minimum, int increment, long? requested)
    {
        if (requested is null) return minimum;
        Check.Require(requested.Value >= minimum && requested.Value <= MaxSequenceNumber &&
            (requested.Value - minimum) % increment == 0, 400, "document_manual_sequence_invalid");
        return requested.Value;
    }

    private static string Fingerprint(DocumentNumberingRequest request) =>
        Convert.ToHexStringLower(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(request)));
}
