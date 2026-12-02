export const policies = 'pricing-policies';
export const conditions = 'pricing-conditions';
export const policiesPath = '/pricing/policies';
export const at = (root: string, id: string) => `${root}/${encodeURIComponent(id)}`;
export const parameters = (values: Record<string, string | number>) => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== '').map(([key, value]) => [key, String(value)])).toString();
export type Reference = {id: string; code: string | null; name: string};
export type RecordRow = Reference & {version: number; description?: string | null; company_id?: string; direction?: string; status?: string; first_activated_at?: string | null; pricing_condition_group_id?: string; sequence?: number; selection_strategy?: string; calculation_base?: string; first_published_at?: string | null};
export type Criterion = {price_list_id: string | null; brand_id: string | null; item_category_id: string | null; commercial_category_code: string | null; commercial_family_code: string | null; item_id: string | null; item_nature: string | null; minimum_quantity: string | null; quantity_uom_id: string | null};
export const blankCriterion = (): Criterion => ({price_list_id: null, brand_id: null, item_category_id: null, commercial_category_code: null, commercial_family_code: null, item_id: null, item_nature: null, minimum_quantity: null, quantity_uom_id: null});
export type ConditionVersion = {id?: string; status?: 'DRAFT' | 'PUBLISHED' | 'CANCELLED'; condition_type: string; calculation_type: string; value: string; priority: number | string; valid_from: string; valid_to: string | null; criteria: Criterion[]; criteria_display?: CriterionDisplay[]; published_at?: string | null};
export type ConditionRow = RecordRow & {has_published_versions: boolean; version_summary?: {value: string; priority: number; status: 'DRAFT' | 'PUBLISHED'} | null};
export const referenceLabel = (row: Pick<Reference, 'code' | 'name'>) => [row.code, row.name].filter(Boolean).join(' · ');
export const commercialCriteriaOptions = {commercial_category_code: 'commercial-categories', commercial_family_code: 'commercial-families'} as const;
export type CommercialCriterion = keyof typeof commercialCriteriaOptions;
export type CriterionReference = Exclude<keyof Criterion, 'item_nature' | 'minimum_quantity' | CommercialCriterion>;
export const criteriaDisplayKeys = {price_list_id: 'price_list', brand_id: 'brand', item_category_id: 'item_category', item_id: 'item', quantity_uom_id: 'quantity_uom'} as const satisfies Record<CriterionReference, string>;
type CriterionDisplay = Partial<Record<(typeof criteriaDisplayKeys)[CriterionReference], Pick<Reference, 'code' | 'name'> | null>>;
export const criteriaOptions: Record<CriterionReference, string> = {price_list_id: 'lists', brand_id: 'brands', item_category_id: 'categories', item_id: 'items', quantity_uom_id: 'units'};
export function hasLegacyCommercialCriterion(row: Criterion) {
  return ('item_pricing_category_id' in row && row.item_pricing_category_id != null) || ('item_pricing_family_id' in row && row.item_pricing_family_id != null);
}
