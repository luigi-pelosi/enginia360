import {shiftPriceDate} from './pricing-items.ts';
import type {Direction} from './pricing.ts';

export const priceListAssignments = 'pricing-price-list-assignments';
export const policyAssignments = 'pricing-policy-assignments';
export type AssignmentResource = typeof priceListAssignments | typeof policyAssignments;
export const assignmentStatuses = ['PUBLISHED', 'DRAFT', 'CANCELLED'] as const;
export type AssignmentStatus = typeof assignmentStatuses[number];
export const assignmentModes = ['APPLY_POLICY', 'NO_POLICY'] as const;
export type AssignmentMode = typeof assignmentModes[number];
export type AssignmentNature = 'GOOD' | 'INTANGIBLE' | 'SERVICE' | 'CHARGE';
export type AssignmentAction = 'create' | 'update' | 'delete' | 'publish' | 'close' | 'cancel' | 'clone' | 'replace';
export type Assignment = {
  id: string; company_id: string; company_name: string; tenant_id: string;
  name: string; code: string; direction: Direction; priority: number; status: AssignmentStatus; version: number;
  valid_from: string; valid_to: string | null; context_kind: 'DIRECT' | 'COMPANY';
  business_partner_id: string | null; business_partner_code?: string | null; business_partner_name?: string | null;
  target_code?: string | null; target_name?: string | null;
  price_list_id?: string | null; brand_id?: string | null; brand_name?: string | null; item_category_id?: string | null;
  item_category_name?: string | null; item_id?: string | null; item_code?: string | null; item_name?: string | null;
  item_nature?: AssignmentNature | null; fallback_allowed?: boolean; pricing_policy_id?: string | null; assignment_mode?: AssignmentMode | null;
  published_at?: string | null; published_by?: string | null;
};
export type Reference = {id: string; name: string; code?: string | null};
export type AssignmentFilters = {companyId: string; direction: Direction | ''; status: AssignmentStatus | ''; search: string; page: number; expanded: boolean};
export const assignmentFilters: AssignmentFilters = {companyId: '', direction: '', status: '', search: '', page: 1, expanded: false};
export const assignmentRoot = (resource: AssignmentResource) => resource === priceListAssignments ? '/pricing/price-list-assignments' : '/pricing/policy-assignments';
export const assignmentDetail = (resource: AssignmentResource, id: string) => `${assignmentRoot(resource)}/${encodeURIComponent(id)}`;
export const assignmentCompanies = (resource: AssignmentResource, action: 'read' | 'create' | 'update') => `${assignmentRoot(resource)}/companies?action=${action}`;
export function assignmentQuery(resource: AssignmentResource, filters: Pick<AssignmentFilters, 'companyId' | 'direction' | 'status' | 'search' | 'page'>, pageSize = 25) {
  const query = new URLSearchParams({page: String(filters.page), pageSize: String(pageSize)});
  for (const key of ['companyId', 'direction', 'status', 'search'] as const) if (filters[key]) query.set(key, filters[key]);
  return `${assignmentRoot(resource)}?${query}`;
}
export function assignmentOptions(resource: AssignmentResource, companyId: string, direction: Direction, kind: 'target' | 'partners' | 'brands' | 'categories' | 'items', action: 'create' | 'update') {
  return `${assignmentRoot(resource)}/options?${new URLSearchParams({companyId, direction, kind, action})}`;
}
export function referenceLabel(ref?: Reference | null) {return ref ? [ref.code, ref.name].filter(Boolean).join(' · ') : '—';}
function reference(id?: string | null, name?: string | null, code?: string | null): Reference | null {return id ? {id, name: name ?? '', code} : null;}
export type AssignmentValues = {
  company: string; name: string; code: string; direction: Direction; priority: string; from: string; through: string;
  partner: Reference | null; target: Reference | null; brand: Reference | null; category: Reference | null; item: Reference | null;
  nature: AssignmentNature | ''; fallback: boolean; mode: AssignmentMode;
};
export function assignmentValues(row?: Assignment): AssignmentValues {
  return {
    company: row?.company_id ?? '', name: row?.name ?? '', code: row?.code ?? '', direction: row?.direction ?? 'SALE',
    priority: String(row?.priority ?? 0), from: row?.valid_from ?? '', through: row?.valid_to ? shiftPriceDate(row.valid_to, -1) ?? '' : '',
    partner: reference(row?.business_partner_id, row?.business_partner_name, row?.business_partner_code), target: reference(row?.price_list_id ?? row?.pricing_policy_id, row?.target_name, row?.target_code),
    brand: reference(row?.brand_id, row?.brand_name), category: reference(row?.item_category_id, row?.item_category_name), item: reference(row?.item_id, row?.item_name, row?.item_code),
    nature: row?.item_nature ?? '', fallback: row?.fallback_allowed ?? false, mode: row?.assignment_mode ?? 'APPLY_POLICY',
  };
}
export function assignmentPayload(resource: AssignmentResource, values: AssignmentValues) {
  const common = {company_id: values.company, name: values.name.trim(), code: values.code.trim(), priority: Number(values.priority),
    valid_from: values.from, valid_to: values.through ? shiftPriceDate(values.through, 1) : null, business_partner_id: values.partner?.id ?? null};
  return resource === priceListAssignments ? {...common, price_list_id: values.target?.id ?? null, brand_id: values.brand?.id ?? null,
    item_category_id: values.category?.id ?? null, item_id: values.item?.id ?? null, item_nature: values.nature || null, fallback_allowed: values.fallback} :
    {...common, direction: values.direction, assignment_mode: values.mode, pricing_policy_id: values.mode === 'APPLY_POLICY' ? values.target?.id ?? null : null};
}
export function assignmentInvalid(resource: AssignmentResource, values: AssignmentValues) {
  const payload = assignmentPayload(resource, values);
  if (!values.company) return 'company_id';
  if (!payload.name || payload.name.length > 150 || payload.name.includes('\0')) return 'name';
  if (!payload.code || payload.code.length > 50 || payload.code.includes('\0')) return 'code';
  if (!/^\d+$/.test(values.priority) || !Number.isInteger(payload.priority) || payload.priority > 2147483647) return 'priority';
  if (!shiftPriceDate(values.from, 0)) return 'valid_from';
  if (values.through && (!payload.valid_to || payload.valid_to <= values.from)) return 'valid_to';
  if (resource === priceListAssignments && !values.target?.id) return 'price_list_id';
  if (resource === policyAssignments && values.mode === 'APPLY_POLICY' && !values.target?.id) return 'pricing_policy_id';
  return null;
}
export function assignmentGrants(action: AssignmentAction): string[] {
  return action === 'clone' ? ['create'] : action === 'replace' ? ['close', 'publish'] : [action];
}
export function assignmentActions(row: Assignment, today: string): Exclude<AssignmentAction, 'create'>[] {
  if (row.status === 'DRAFT') return ['update', 'publish', 'cancel', 'clone', 'delete'];
  if (row.status === 'PUBLISHED') {
    if (row.valid_from > today) return ['cancel', 'clone'];
    const tomorrow = shiftPriceDate(today, 1);
    if (tomorrow && (!row.valid_to || row.valid_to > tomorrow)) return ['close', 'replace', 'clone'];
  }
  return ['clone'];
}
export function sameAssignment(resource: AssignmentResource, first: Assignment, second: Assignment) {
  return first.id === second.id && first.tenant_id === second.tenant_id && first.version === second.version && first.status === second.status && first.direction === second.direction &&
    first.published_at === second.published_at && first.published_by === second.published_by && JSON.stringify(assignmentPayload(resource, assignmentValues(first))) === JSON.stringify(assignmentPayload(resource, assignmentValues(second)));
}
