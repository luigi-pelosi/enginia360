using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.DocumentManagement.Application;
using Enginia360.Modules.Organizations;
using Enginia360.Shared.Validation;
using Microsoft.EntityFrameworkCore;

namespace Enginia360.Verification.DocumentManagement;

public static partial class DocumentFoundationSelfTests
{
    // La prova commette dati sintetici per esercitare due connessioni: usare solo un database effimero.
    public static async Task RunDatabase(IServiceProvider services)
    {
        if (Environment.GetEnvironmentVariable("DOCUMENT_DB_TESTS") != "true")
            throw new InvalidOperationException("DOCUMENT_DB_TESTS=true requires an isolated disposable database.");
        await using var controlScope = services.CreateAsyncScope();
        var control = controlScope.ServiceProvider.GetRequiredService<AppDb>();
        var tenant = Guid.NewGuid(); var foreign = Guid.NewGuid();
        var company = Guid.NewGuid(); var other = Guid.NewGuid(); var site = Guid.NewGuid(); var unselected = Guid.NewGuid();
        var sales = Guid.NewGuid(); var secondSales = Guid.NewGuid(); var purchasing = Guid.NewGuid(); var foreignCompany = Guid.NewGuid();
        var invoiceSeries = Guid.NewGuid(); var creditSeries = Guid.NewGuid(); var purchaseSeries = Guid.NewGuid();
        var year = new DateOnly(2026, 12, 2);
        var invoice = (Guid)(await control.Scalar("SELECT id FROM document.document_types WHERE code='SALES_INVOICE'"))!;
        var credit = (Guid)(await control.Scalar("SELECT id FROM document.document_types WHERE code='SALES_CREDIT_NOTE'"))!;
        var purchase = (Guid)(await control.Scalar("SELECT id FROM document.document_types WHERE code='PURCHASE_INVOICE'"))!;
        await using (var setup = await control.Database.BeginTransactionAsync())
        {
            await control.Execute("""
                INSERT INTO foundation.tenant(id,code,name) VALUES (@t,@code,'Document self-test'),(@foreign,@foreignCode,'Foreign');
                INSERT INTO foundation.company(id,tenant_id,name) VALUES (@c,@t,'Company A'),(@other,@t,'Company B'),(@foreignC,@foreign,'Foreign');
                INSERT INTO foundation.sales_organization(id,tenant_id,company_id,name,code) VALUES
                    (@sales,@t,@c,'Parts','PRT'),(@sales2,@t,@c,'Service','SVC');
                INSERT INTO foundation.site(id,tenant_id,company_id,name,address,city,province,postal_code,country_code) VALUES
                    (@site,@t,@other,'North','Road 42','Synthetic City','Region','AB 12-X','GB'),
                    (@unselected,@t,@other,'South','Road 43','Synthetic City','Region','AB 12-X','GB');
                INSERT INTO foundation.purchasing_organization(id,tenant_id,name) VALUES (@purchasing,@t,'Central purchasing');
                INSERT INTO foundation.purchasing_organization_company(tenant_id,purchasing_organization_id,company_id,site_scope)
                    VALUES (@t,@purchasing,@c,'all_sites'),(@t,@purchasing,@other,'selected_sites');
                INSERT INTO foundation.purchasing_organization_site(tenant_id,purchasing_organization_id,company_id,site_id)
                    VALUES (@t,@purchasing,@other,@site);
                INSERT INTO document.document_series(id,tenant_id,company_id,document_type_id,code,name,number_format,number_padding,
                    reset_policy,starting_number,increment_by)
                    VALUES (@invSeries,@t,@c,@invoice,'BILL','Invoices','BILL/{yyyy}/{seq}',4,'YEARLY',1,1),
                           (@creditSeries,@t,@c,@credit,'CREDIT','Credits','BILL/{yyyy}/{seq}',4,'YEARLY',1,1),
                           (@purchaseSeries,@t,@other,@purchase,'PROT','Registration','{code}/{yyyy}-{MM}/{seq}',3,'MONTHLY',7,2);
                INSERT INTO document.company_document_settings(tenant_id,company_id,document_type_id,default_series_id,
                    numbering_trigger,allow_manual_numbering,internal_registration_enabled)
                    VALUES (@t,@c,@invoice,@invSeries,'ON_ISSUE',true,false),(@t,@c,@credit,@creditSeries,'ON_ISSUE',false,false),
                           (@t,@other,@purchase,@purchaseSeries,'ON_ISSUE',false,true);
                """, ("t", tenant), ("foreign", foreign), ("code", tenant.ToString("N")), ("foreignCode", foreign.ToString("N")),
                ("c", company), ("other", other), ("foreignC", foreignCompany), ("site", site), ("unselected", unselected),
                ("sales", sales), ("sales2", secondSales), ("purchasing", purchasing), ("invoice", invoice), ("credit", credit),
                ("purchase", purchase), ("invSeries", invoiceSeries), ("creditSeries", creditSeries), ("purchaseSeries", purchaseSeries));
            await setup.CommitAsync();
        }
        var context = new DocumentContext(tenant, company, invoice, sales, null, null, year);
        var purchaseContext = new DocumentContext(tenant, other, purchase, null, purchasing, site, year);
        Equal(1L, (await DocumentOrganizationDirectory.Search(control, tenant, other, "purchasing-organizations", "central", 1, 1)).Total);
        Equal(0L, (await DocumentOrganizationDirectory.Search(control, tenant, other, "purchasing-organizations", "central", 1, 1, unselected)).Total);
        Equal(1L, (await DocumentOrganizationDirectory.Search(control, tenant, company, "sales-organizations", "SVC", 2, 1)).Total);
        Equal(0L, (await DocumentOrganizationDirectory.Search(control, foreign, company, "sales-organizations", "", 1, 5)).Total);
        await RejectAsync("document_purchasing_organization_ineligible", () => DocumentContextValidator.Validate(control, purchaseContext with { SiteId = null }));
        await RejectAsync("document_purchasing_organization_ineligible", () => DocumentContextValidator.Validate(control, purchaseContext with { SiteId = unselected }));
        Equal("EXTERNAL", (await DocumentNumberingService.Preview(control, purchaseContext, null, DocumentNumberRole.DOCUMENT_NUMBER)).Source);
        Equal("PROT/2026-12/007", (await DocumentNumberingService.Preview(control, purchaseContext, null, DocumentNumberRole.INTERNAL_REGISTRATION)).FormattedNumber);
        Equal("BILL/2026/0001", (await DocumentNumberingService.Preview(control, context, null, DocumentNumberRole.DOCUMENT_NUMBER)).FormattedNumber);
        Equal(null, await Sequence(invoiceSeries));

        var first = new DocumentNumberingRequest(context, Guid.NewGuid(), null, DocumentNumberRole.DOCUMENT_NUMBER, "first");
        // Il primo assegnatario mantiene la transazione aperta fino a quando il replay è realmente in attesa del lock.
        await using var firstScope = services.CreateAsyncScope();
        await using var replayScope = services.CreateAsyncScope();
        var firstDb = firstScope.ServiceProvider.GetRequiredService<AppDb>();
        var replayDb = replayScope.ServiceProvider.GetRequiredService<AppDb>();
        await using (var firstTx = await firstDb.Database.BeginTransactionAsync())
        await using (var replayTx = await replayDb.Database.BeginTransactionAsync())
        {
            var firstPid = (int)(await firstDb.Scalar("SELECT pg_backend_pid()"))!;
            var replayPid = (int)(await replayDb.Scalar("SELECT pg_backend_pid()"))!;
            Equal(false, firstPid == replayPid);
            var accepted = await DocumentNumberingService.Allocate(firstDb, first, Allow);
            var waiting = DocumentNumberingService.Allocate(replayDb, first, Allow);
            try
            {
                using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                while (await control.Scalar("SELECT @blocker=ANY(pg_blocking_pids(@waiter))", ("blocker", firstPid), ("waiter", replayPid)) is false)
                    await Task.Delay(20, deadline.Token);
                Equal(false, waiting.IsCompleted);
            }
            finally { await firstTx.CommitAsync(); }
            Equal(accepted, await waiting);
            await replayTx.CommitAsync();
        }
        Equal(1L, await Sequence(invoiceSeries));
        Equal(1L, (long)(await control.Scalar("SELECT count(*) FROM document.document_number_allocations WHERE company_id=@c", ("c", company)))!);

        await using (var change = await control.Database.BeginTransactionAsync())
        {
            await RejectAsync("fixture_forbidden", () => DocumentNumberingService.Allocate(control, first,
                (_, _) => throw new ApiException(403, "fixture_forbidden")));
            await RejectAsync("document_number_idempotency_conflict", () => DocumentNumberingService.Allocate(control,
                first with { DocumentId = Guid.NewGuid() }, Allow));
            var duplicateNumber = new DocumentNumberingRequest(context with { DocumentTypeId = credit }, Guid.NewGuid(),
                null, DocumentNumberRole.DOCUMENT_NUMBER, "credit-collision");
            await RejectAsync("document_number_conflict", () => DocumentNumberingService.Allocate(control, duplicateNumber, Allow));
            Equal(null, await Sequence(creditSeries));
            await change.CommitAsync();
        }
        Equal(null, await Sequence(creditSeries));
        var next = first with { DocumentId = Guid.NewGuid(), IdempotencyKey = "next", Context = context with { SalesOrganizationId = secondSales } };
        await using (var rolledBack = await control.Database.BeginTransactionAsync())
        {
            var allocated = await DocumentNumberingService.Allocate(control, next with { ManualSequenceNumber = 4 }, Allow);
            Equal(4L, allocated!.SequenceNumber);
            await rolledBack.RollbackAsync();
        }
        Equal(1L, await Sequence(invoiceSeries));
        await using (var second = await control.Database.BeginTransactionAsync())
        {
            Equal(2L, (await DocumentNumberingService.Allocate(control, next, Allow))!.SequenceNumber);
            var external = new DocumentNumberingRequest(purchaseContext, Guid.NewGuid(), null, DocumentNumberRole.DOCUMENT_NUMBER, "external");
            Equal(null, await DocumentNumberingService.Allocate(control, external, Allow));
            Equal(7L, (await DocumentNumberingService.Allocate(control,
                external with { NumberRole = DocumentNumberRole.INTERNAL_REGISTRATION, IdempotencyKey = "registration" }, Allow))!.SequenceNumber);
            await second.CommitAsync();
        }
        Equal(2L, await Sequence(invoiceSeries));
        Equal(7L, await Sequence(purchaseSeries));
        Equal(3L, (long)(await control.Scalar("SELECT count(*) FROM document.document_number_allocations WHERE tenant_id=@t", ("t", tenant)))!);
        Console.WriteLine("Document Foundation PostgreSQL tests passed.");

        async Task<long?> Sequence(Guid series) => (long?)await control.Scalar(
            "SELECT last_number FROM document.document_number_sequences WHERE tenant_id=@t AND document_series_id=@series", ("t", tenant), ("series", series));
    }

    private static Task<Guid?> Allow(AppDb _, DocumentNumberingRequest __) => Task.FromResult<Guid?>(null);

    private static async Task RejectAsync(string code, Func<Task> command)
    {
        try { await command(); }
        catch (ApiException ex) when (ex.Code == code) { return; }
        throw new Exception($"Expected {code}.");
    }
}
