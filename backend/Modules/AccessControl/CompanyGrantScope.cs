namespace Enginia360.Modules.AccessControl;

// I due elementi del grant devono provenire dallo stesso ruolo attivo.
internal static class CompanyGrantScope
{
    public static string Query(bool global) => global ? """
        SELECT c.id,c.name,p.code FROM foundation.company c
        JOIN foundation.tenant t ON t.id=c.tenant_id AND t.is_enabled
        CROSS JOIN unnest(@codes::text[]) p(code) WHERE c.tenant_id=@tenant
        """ : """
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
}
