using System.Collections.Immutable;
using System.Text.Json;
using System.Text.Json.Serialization;
using Enginia360.Infrastructure.Persistence;
using Enginia360.Modules.BusinessPartners;
using Enginia360.Modules.Catalog;

namespace Enginia360.Modules.PricingManagement.Determination;

internal sealed record DeterminationLine(Guid ItemId, Guid UnitOfMeasureId, decimal Quantity);
internal sealed record DeterminationBatch(PricingScope Scope, PriceListDirection Direction, Guid PartnerId,
    string Currency, DateOnly Date, bool IncludeTrace, DeterminationLine[] Lines);

internal static class PricingDeterminationReader
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter(allowIntegerValues: false), new PeriodConverter() }
    };

    private sealed class PeriodConverter : JsonConverter<ValidityPeriod>
    {
        public override ValidityPeriod Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            using var value = JsonDocument.ParseValue(ref reader);
            var end = value.RootElement.GetProperty("to");
            return new(value.RootElement.GetProperty("from").Deserialize<DateOnly>(options),
                end.Deserialize<DateOnly?>(options));
        }
        public override void Write(Utf8JsonWriter writer, ValidityPeriod value, JsonSerializerOptions options) => throw new NotSupportedException();
    }

    private sealed record Snapshot(bool ValidScope, bool EligiblePartner,
        ImmutableArray<DeterminationPolicyAssignment> PolicyAssignments, ImmutableArray<DeterminationPolicy> Policies,
        ImmutableArray<LineSnapshot> Lines);
    private sealed record LineSnapshot(ItemPricingContext? Item, Guid? DefaultListId,
        ImmutableArray<DeterminationPriceListAssignment> Assignments, ImmutableArray<DeterminationPriceList> Lists);

    public static async Task<DeterminationResult[]> Determine(AppDb db, DeterminationBatch batch, CancellationToken cancellation)
    {
        // Un solo comando: PostgreSQL usa lo stesso snapshot per tutte le righe,
        // anche quando uno scrittore esterno non usa i lock del middleware.
        await using var cmd = await db.Command(Sql, ("tenant", batch.Scope.TenantId), ("company", batch.Scope.CompanyId),
            ("direction", batch.Direction.ToString()), ("sale", batch.Direction == PriceListDirection.SALE),
            ("partner", batch.PartnerId), ("currency", batch.Currency), ("date", batch.Date),
            ("lines", JsonSerializer.Serialize(batch.Lines, Json)));
        var snapshot = JsonSerializer.Deserialize<Snapshot>((string)(await cmd.ExecuteScalarAsync(cancellation))!, Json)!;
        var sale = batch.Direction == PriceListDirection.SALE;
        var partner = new PartnerPricingContext(batch.Scope, batch.PartnerId,
            sale && snapshot.EligiblePartner, !sale && snapshot.EligiblePartner);
        return batch.Lines.Select((line, index) =>
        {
            var request = new PricingRequest(batch.Scope, batch.Direction, batch.PartnerId, line.ItemId,
                line.Quantity, line.UnitOfMeasureId, batch.Currency, batch.Date);
            var source = snapshot.Lines[index];
            if (!snapshot.ValidScope) return Rejected(DeterminationError.INVALID_PRICING_CONTEXT);
            if (!snapshot.EligiblePartner) return Rejected(DeterminationError.BUSINESS_PARTNER_NOT_ELIGIBLE);
            if (source.Item is null) return Rejected(DeterminationError.INVALID_PRICING_CONTEXT);
            var configuration = new DeterminationConfiguration(batch.Scope, source.Assignments, source.DefaultListId,
                source.Lists, snapshot.PolicyAssignments, snapshot.Policies);
            return PricingDeterminationEngine.Determine(new(request, source.Item, partner), configuration, batch.IncludeTrace);
            DeterminationResult Rejected(DeterminationError error) => new(request, error, null, null, [], batch.IncludeTrace ? [] : null);
        }).ToArray();
    }

    internal const string PartnerSource = BusinessPartnerEligibility.Joins + """

        JOIN masterdata.company_business_partner_role cr ON (cr.tenant_id,cr.company_business_partner_id)=(cbp.tenant_id,cbp.id)
        WHERE cbp.tenant_id=@tenant AND cbp.company_id=@company
            AND cr.role_code=CASE WHEN @sale THEN 'CUSTOMER' ELSE 'SUPPLIER' END AND
        """ + " " + BusinessPartnerEligibility.ActiveStates;

    private static readonly string Sql = $"""
        WITH session_scope AS MATERIALIZED (
            SELECT jsonb_build_object('tenantId',@tenant::uuid,'companyId',@company::uuid) AS ids,
                EXISTS (SELECT 1 FROM foundation.company c JOIN foundation.tenant t ON t.id=c.tenant_id
                        WHERE c.tenant_id=@tenant AND c.id=@company AND c.is_enabled AND t.is_enabled)
                AND EXISTS (SELECT 1 FROM foundation.currency WHERE code=@currency AND is_enabled) AS usable,
                EXISTS (SELECT 1 {PartnerSource} AND cbp.business_partner_id=@partner) AS eligible_partner
        ), input_lines AS (
            SELECT (l.value->>'itemId')::uuid AS item_id, (l.value->>'unitOfMeasureId')::uuid AS uom,
                   (l.value->>'quantity')::numeric AS quantity, l.position
            FROM jsonb_array_elements(@lines::jsonb) WITH ORDINALITY AS l(value,position)
        ), eligible_items AS MATERIALIZED (
            SELECT i.id, i.brand_id, i.category_id, i.commercial_category_code, i.commercial_family_code,
                   (SELECT kind FROM masterdata.catalog_item_type it WHERE (it.tenant_id,it.id)=(i.tenant_id,i.item_type_id)) AS nature,
                   ARRAY(SELECT u.id {CatalogPricingEligibilityReader.Units}) AS units
            {CatalogPricingEligibilityReader.Eligible}
            AND i.id IN (SELECT item_id FROM input_lines)
        ), policy_assignments AS MATERIALIZED (
            SELECT a.*
            FROM pricing.pricing_policy_assignments a CROSS JOIN session_scope s
            WHERE s.usable AND s.eligible_partner AND a.tenant_id=@tenant AND a.company_id=@company AND a.direction=@direction
                AND (a.business_partner_id IS NULL OR a.business_partner_id=@partner)
                AND a.status='PUBLISHED' AND a.valid_from<=@date AND (a.valid_to IS NULL OR @date<a.valid_to)
        ), default_setting AS (
            SELECT CASE WHEN @sale THEN default_sale_price_list_id ELSE default_purchase_price_list_id END AS id
            FROM pricing.company_pricing_settings WHERE tenant_id=@tenant AND company_id=@company
        ), line_context AS MATERIALIZED (
            SELECT l.*, i.id AS eligible_id, i.brand_id, i.category_id, i.nature, i.units,
                   i.commercial_category_code, i.commercial_family_code,
                   (SELECT d.id FROM default_setting d JOIN pricing.price_lists p ON p.id=d.id
                    WHERE p.tenant_id=@tenant AND p.company_id=@company AND p.direction=@direction AND p.currency_code=@currency) AS default_id
            FROM input_lines l LEFT JOIN eligible_items i ON i.id=l.item_id
        ), assignments AS MATERIALIZED (
            SELECT l.position, a.* FROM line_context l CROSS JOIN session_scope s
            JOIN pricing.price_list_assignments a ON a.tenant_id=@tenant AND a.company_id=@company
                AND a.direction=@direction AND a.currency_code=@currency AND a.status='PUBLISHED'
                AND a.valid_from<=@date AND (a.valid_to IS NULL OR @date<a.valid_to)
            WHERE s.usable AND s.eligible_partner AND l.uom=ANY(l.units)
                AND (a.business_partner_id IS NULL OR a.business_partner_id=@partner)
                AND (a.brand_id IS NULL OR a.brand_id=l.brand_id)
                AND (a.item_category_id IS NULL OR a.item_category_id=l.category_id)
                AND (a.item_id IS NULL OR a.item_id=l.item_id)
                AND (a.item_nature IS NULL OR a.item_nature=l.nature)
        ), list_targets AS (
            SELECT position,price_list_id AS id FROM assignments
            UNION
            SELECT l.position,l.default_id FROM line_context l CROSS JOIN session_scope s
            WHERE s.usable AND s.eligible_partner AND l.uom=ANY(l.units) AND l.default_id IS NOT NULL
        )
        SELECT jsonb_build_object('validScope',s.usable,'eligiblePartner',s.eligible_partner,
            'policyAssignments', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id',a.id,'scope',s.ids,'direction',a.direction,'status',a.status,
                'period',jsonb_build_object('from',a.valid_from,'to',a.valid_to),'priority',a.priority,
                'businessPartnerId',a.business_partner_id,'mode',a.assignment_mode,'policyId',a.pricing_policy_id) ORDER BY a.id)
                FROM policy_assignments a),'[]'::jsonb),
            'policies',coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id',p.id,'scope',s.ids,'code',p.code,'direction',p.direction,'status',p.status,
                'groups',coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'id',g.id,'code',g.code,'sequence',g.sequence,'strategy',g.selection_strategy,'calculationBase',g.calculation_base,
                    'conditions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'code',c.code,
                        'versions',coalesce((SELECT jsonb_agg(jsonb_build_object(
                            'id',v.id,'status',v.status,'period',jsonb_build_object('from',v.valid_from,'to',v.valid_to),
                            'priority',v.priority,'type',v.condition_type,'calculationType',v.calculation_type,'value',v.value,
                            'criteria',coalesce((SELECT jsonb_agg(jsonb_build_object(
                                'id',k.id,'listId',k.price_list_id,'brandId',k.brand_id,'categoryId',k.item_category_id,
                                'commercialCategoryCode',k.commercial_category_code,'commercialFamilyCode',k.commercial_family_code,
                                'itemId',k.item_id,'nature',k.item_nature,'minimumQuantity',k.minimum_quantity,'quantityUnitId',k.quantity_uom_id) ORDER BY k.id)
                                FROM pricing.pricing_condition_criteria k WHERE (k.tenant_id,k.pricing_condition_version_id)=(v.tenant_id,v.id)), '[]'::jsonb)) ORDER BY v.id)
                            FROM pricing.pricing_condition_versions v WHERE (v.tenant_id,v.pricing_condition_id)=(c.tenant_id,c.id)
                                AND v.status='PUBLISHED' AND v.valid_from<=@date AND (v.valid_to IS NULL OR @date<v.valid_to)), '[]'::jsonb)) ORDER BY c.id)
                        FROM pricing.pricing_conditions c WHERE (c.tenant_id,c.pricing_condition_group_id)=(g.tenant_id,g.id)), '[]'::jsonb)) ORDER BY g.sequence,g.id)
                    FROM pricing.pricing_condition_groups g WHERE (g.tenant_id,g.pricing_policy_id)=(p.tenant_id,p.id)), '[]'::jsonb)) ORDER BY p.id)
                FROM pricing.pricing_policies p WHERE p.tenant_id=@tenant AND p.company_id=@company AND p.direction=@direction
                    AND p.id IN (SELECT pricing_policy_id FROM policy_assignments)), '[]'::jsonb),
            'lines',(SELECT jsonb_agg(jsonb_build_object(
                'item', CASE WHEN l.eligible_id IS NOT NULL THEN jsonb_build_object(
                    'scope',s.ids,'itemId',l.eligible_id,'brandId',l.brand_id,'categoryId',l.category_id,'nature',l.nature,
                    'saleEnabled',@sale,'purchaseEnabled',NOT @sale,'allowedUnitIds',l.units,
                    'commercialCategoryCode',l.commercial_category_code,'commercialFamilyCode',l.commercial_family_code) END,
                'defaultListId',l.default_id,
                'assignments',coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'id',a.id,'scope',s.ids,'listId',a.price_list_id,'direction',a.direction,'currencyCode',a.currency_code,'status',a.status,
                    'period',jsonb_build_object('from',a.valid_from,'to',a.valid_to),'priority',a.priority,'fallbackAllowed',a.fallback_allowed,
                    'businessPartnerId',a.business_partner_id,'brandId',a.brand_id,'categoryId',a.item_category_id,'itemId',a.item_id,'nature',a.item_nature) ORDER BY a.id)
                    FROM assignments a WHERE a.position=l.position),'[]'::jsonb),
                'lists',coalesce((SELECT jsonb_agg(jsonb_build_object(
                    'id',p.id,'scope',s.ids,'code',p.code,'direction',p.direction,'currencyCode',p.currency_code,'basis',p.price_basis,'status',p.status,
                    'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'itemId',i.item_id,'unitOfMeasureId',i.unit_of_measure_id,
                        'versions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'status',v.status,
                            'period',jsonb_build_object('from',v.valid_from,'to',v.valid_to),
                            'tiers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'minimumQuantity',t.minimum_quantity,
                                'price',t.price,'priceQuantity',t.price_quantity) ORDER BY t.minimum_quantity)
                                FROM pricing.price_list_item_tiers t WHERE (t.tenant_id,t.price_list_item_version_id)=(v.tenant_id,v.id)
                                    AND t.minimum_quantity<=l.quantity), '[]'::jsonb)) ORDER BY v.id)
                            FROM pricing.price_list_item_versions v WHERE (v.tenant_id,v.price_list_item_id)=(i.tenant_id,i.id)
                                AND v.status='PUBLISHED' AND v.valid_from<=@date AND (v.valid_to IS NULL OR @date<v.valid_to)), '[]'::jsonb)))
                        FROM pricing.price_list_items i WHERE i.tenant_id=@tenant AND i.price_list_id=p.id AND i.item_id=l.item_id
                            AND i.unit_of_measure_id=l.uom), '[]'::jsonb)) ORDER BY p.id)
                    FROM list_targets lt JOIN pricing.price_lists p ON p.id=lt.id
                    WHERE lt.position=l.position AND p.tenant_id=@tenant AND p.company_id=@company
                        AND p.direction=@direction AND p.currency_code=@currency),'[]'::jsonb)) ORDER BY l.position)
                FROM line_context l))::text
        FROM session_scope s
        """;
}
