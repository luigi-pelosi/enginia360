using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.Identity;
using Enginia360.Shared.Validation;

namespace Enginia360.Modules.PricingManagement;

internal static class PricingPermissions
{
    public const string Read = "pricing.price_lists.read", Create = "pricing.price_lists.create",
        Update = "pricing.price_lists.update", Activate = "pricing.price_lists.activate",
        Deactivate = "pricing.price_lists.deactivate", Archive = "pricing.price_lists.archive",
        SettingsRead = "pricing.settings.read", SettingsUpdate = "pricing.settings.update";
    public const string ItemRead = "pricing.price_list_items.read", ItemCreate = "pricing.price_list_items.create",
        ItemUpdate = "pricing.price_list_items.update", ItemDelete = "pricing.price_list_items.delete",
        VersionPublish = "pricing.price_versions.publish", VersionClose = "pricing.price_versions.close", VersionCancel = "pricing.price_versions.cancel";
    public const string PolicyRead = "pricing.policies.read", PolicyCreate = "pricing.policies.create", PolicyUpdate = "pricing.policies.update",
        PolicyActivate = "pricing.policies.activate", PolicyDeactivate = "pricing.policies.deactivate", PolicyArchive = "pricing.policies.archive";
    public const string ConditionRead = "pricing.conditions.read", ConditionCreate = "pricing.conditions.create", ConditionUpdate = "pricing.conditions.update",
        ConditionDelete = "pricing.conditions.delete", ConditionPublish = "pricing.conditions.publish", ConditionClose = "pricing.conditions.close", ConditionCancel = "pricing.conditions.cancel";
    public const string ListAssignments = "pricing.price_list_assignments", PolicyAssignments = "pricing.policy_assignments";
    public const string Determine = "pricing.determination.execute", Simulate = "pricing.determination.simulate",
        Trace = "pricing.determination.trace";
    public const string Calculate = "pricing.calculation.execute", SimulateCalculation = "pricing.calculation.simulate",
        ReadBreakdown = "pricing.calculation.breakdown.read";
    private static readonly string[] AssignmentActions = ["read", "create", "update", "delete", "publish", "close", "cancel"];

    public static readonly string[] CompanyScoped = [Read, Create, Update, Activate, Deactivate, Archive, SettingsRead, SettingsUpdate,
        ItemRead, ItemCreate, ItemUpdate, ItemDelete, VersionPublish, VersionClose, VersionCancel,
        PolicyRead, PolicyCreate, PolicyUpdate, PolicyActivate, PolicyDeactivate, PolicyArchive, ConditionRead, ConditionCreate,
        ConditionUpdate, ConditionDelete, ConditionPublish, ConditionClose, ConditionCancel, Determine, Simulate, Trace,
        Calculate, SimulateCalculation, ReadBreakdown,
        .. AssignmentActions.Select(action => $"{ListAssignments}.{action}"),
        .. AssignmentActions.Select(action => $"{PolicyAssignments}.{action}")];
    public static readonly string[] All = CompanyScoped;
}

internal sealed record PricingCompany(Guid id, string name, string[] permissions);

internal sealed class PricingAccess(Guid tenantId, IReadOnlyList<PricingCompany> companies)
{
    public Guid TenantId { get; } = tenantId;
    public IReadOnlyList<PricingCompany> Companies { get; } = companies;

    public Guid[] CompaniesFor(params string[] permissions) => Companies
        .Where(company => company.permissions.Intersect(permissions, StringComparer.Ordinal).Any())
        .Select(company => company.id).ToArray();

    public void Require(Guid companyId, params string[] permissions) =>
        Check.Require(CompaniesFor(permissions).Contains(companyId), 403, "forbidden");

    public static async Task<PricingAccess> Load(HttpContext ctx, AppDb db)
    {
        Check.Require(db.Database.CurrentTransaction != null, 500, "server_error");
        var state = Security.State(ctx);
        var global = state.User.IsSuperAdmin && state.User.TenantId == null;
        var tenant = state.Tenant(ctx, "pricing");
        Check.Require(tenant.HasValue && state.User.IsEnabled && (global || !state.User.IsSuperAdmin && state.User.TenantId == tenant), 403, "forbidden");
        // Il permesso e l'azienda devono provenire dallo stesso ruolo; il lock RBAC è del middleware.
        const string scoped = """
            SELECT DISTINCT c.id,c.name,p.code
            FROM foundation.company c
            JOIN foundation.tenant t ON t.id=c.tenant_id AND t.is_enabled
            JOIN foundation.role_company rc ON rc.tenant_id=c.tenant_id AND rc.company_id=c.id
            JOIN foundation.role r ON r.tenant_id=rc.tenant_id AND r.id=rc.role_id AND r.is_enabled
            JOIN foundation.role_permission rp ON rp.tenant_id=r.tenant_id AND rp.role_id=r.id
            JOIN foundation.permission p ON p.tenant_id=rp.tenant_id AND p.id=rp.permission_id AND p.is_enabled AND p.is_system
            WHERE c.tenant_id=@tenant AND p.code=ANY(@codes::text[]) AND (
                EXISTS(SELECT 1 FROM foundation.user_role ur WHERE ur.tenant_id=r.tenant_id AND ur.role_id=r.id AND ur.user_id=@actor)
                OR EXISTS(SELECT 1 FROM foundation.user_group_role gr
                    JOIN foundation.user_group g ON g.tenant_id=gr.tenant_id AND g.id=gr.user_group_id AND g.is_enabled
                    JOIN foundation.user_group_member gm ON gm.tenant_id=g.tenant_id AND gm.user_group_id=g.id AND gm.user_id=@actor
                    WHERE gr.tenant_id=r.tenant_id AND gr.role_id=r.id))
            """;
        const string all = """
            SELECT c.id,c.name,p.code FROM foundation.company c
            JOIN foundation.tenant t ON t.id=c.tenant_id AND t.is_enabled
            CROSS JOIN unnest(@codes::text[]) p(code) WHERE c.tenant_id=@tenant
            """;
        await using var cmd = await db.Command(global ? all : scoped, ("tenant", tenant), ("codes", PricingPermissions.All), ("actor", state.User.Id));
        var grants = new List<(Guid Id, string Name, string Code)>();
        await using (var rows = await cmd.ExecuteReaderAsync(ctx.RequestAborted))
            while (await rows.ReadAsync(ctx.RequestAborted)) grants.Add((rows.GetGuid(0), rows.GetString(1), rows.GetString(2)));
        var companies = grants.GroupBy(x => (x.Id, x.Name)).OrderBy(x => x.Key.Name, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.Key.Id)
            .Select(x => new PricingCompany(x.Key.Id, x.Key.Name, x.Select(grant => grant.Code).Order(StringComparer.Ordinal).ToArray())).ToArray();
        return new PricingAccess(tenant!.Value, companies);
    }
}
