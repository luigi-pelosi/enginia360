using System.Text.Json;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.AccessControl;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;
using Microsoft.AspNetCore.Authorization;
using static Enginia360.Modules.DocumentManagement.Presentation.DocumentPermissions;

namespace Enginia360.Modules.DocumentManagement.Infrastructure;

internal sealed class DocumentAccess(AppDb db, Guid tenant, Guid actor, bool global, string[] codes)
{
    public Guid Tenant { get; } = tenant;
    public Guid Actor { get; } = actor;
    public (string Name, object? Value)[] GrantParameters => [("tenant", Tenant), ("actor", Actor), ("codes", codes)];
    public string ScopeSql => CompanyGrantScope.Query(global);

    public static async Task<DocumentAccess> Load(HttpContext ctx, AppDb db, params string[] permissions)
    {
        Check.Require(db.Database.CurrentTransaction != null, 500, "server_error");
        var state = Security.State(ctx);
        var native = ctx.RequestServices.GetRequiredService<IAuthorizationService>();
        var allowed = new List<string>(permissions.Length);
        foreach (var code in permissions)
            if ((await native.AuthorizeAsync(ctx.User, ctx, code)).Succeeded) allowed.Add(code);
        Check.Require(allowed.Count > 0, 403, "forbidden");
        var tenant = state.Tenant(ctx, "document");
        Check.Require(tenant.HasValue, 403, "forbidden");
        var global = state.User.IsSuperAdmin && state.User.TenantId == null;
        if (global)
            Check.Require(await db.Scalar("SELECT id FROM foundation.tenant WHERE id=@tenant AND is_enabled", ("tenant", tenant)) is Guid,
                403, "forbidden");
        return new(db, tenant!.Value, state.User.Id, global, allowed.ToArray());
    }

    public async Task RequireCompany(Guid company)
    {
        Check.Require(await db.Scalar($"SELECT EXISTS(SELECT 1 FROM ({ScopeSql}) scope WHERE scope.id=@company AND scope.code<>@typeRead)",
            [.. GrantParameters, ("company", company), ("typeRead", Types + ".read")]) is true, 403, "forbidden");
    }

    public Task<DocumentPage> Companies(string? query, bool? active, int page, int pageSize) => DocumentAdminStore.Page(db, $"""
        SELECT jsonb_build_object('id',c.id,'name',c.name,'permissions',array_agg(scope.code ORDER BY scope.code)) item,
               row_number() OVER (ORDER BY lower(c.name),c.name,c.id) sort_order
        FROM ({ScopeSql}) scope JOIN foundation.company c ON c.tenant_id=@tenant AND c.id=scope.id
        WHERE (@q::text IS NULL OR strpos(lower(concat_ws(' ',c.name,c.code)),lower(@q))>0)
          AND (@active::boolean IS NULL OR c.is_enabled=@active)
        GROUP BY c.id,c.name
        """, page, pageSize, [.. GrantParameters, ("q", query), ("active", active)]);
}

internal sealed record DocumentPage(JsonElement[] Items, long Total);
