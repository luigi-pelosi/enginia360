import {can, pricingPermission, type Session} from './model.ts';
import {directions, type Direction} from './pricing.ts';
import {shiftPriceDate, tierDecimal} from './pricing-items.ts';
import {taxDeterminationCommand, type TaxDeterminationInput} from './tax-rules.ts';

export const simulator = 'pricing-simulator';
const root = '/pricing/determination';
export const simulationPath = `${root}/simulate`;
export const calculationPath = '/pricing/calculation/simulate';
export const lookupSize = 25;
export type Option = {id: string; code?: string | null; name: string; permissions?: string[]};
type Selection = Omit<Option, 'permissions'>;
export type FiscalDraft = Omit<TaxDeterminationInput, 'company_id' | 'business_partner_id' | 'item_id' | 'operation_type'>;
export const emptyFiscalDraft: FiscalDraft = {
  tax_type_id: '', tax_date: '', company_tax_registration_id: null, dispatch_country_id: null,
  destination_country_id: null, service_location_country_id: null, partner_tax_identifier_id: null,
  partner_acting_as_taxable_person: null, transaction_facts: {operation_category: null, partner_establishment_country_id: null,
    ordinary_vat_territory_confirmed: null, special_tax_treatment: null, goods_location_country_id: null, goods_customs_status: null, source_reference: null},
};
export type SimulatorDraft = {
  company: Selection | null; direction: Direction; currency: Selection | null;
  partner: Selection | null; item: Selection | null; unit: Selection | null; date: string; quantity: string; trace: boolean;
  fiscal?: FiscalDraft | null;
};
export const initialSimulation: SimulatorDraft = {company: null, direction: 'SALE', currency: null, partner: null, item: null, unit: null, date: '', quantity: '', trace: false};
export type SimulationRequest = NonNullable<ReturnType<typeof simulationRequest>>;
export type Trace = {stage?: string; code: string; reference?: unknown};
export type SimulationResult = {
  status: 'RESOLVED'; currency_code: string;
  base_price: {price_list_assignment_id: string | null; price_list_code: string; price_list_assignment_code?: string; price_list_item_version_id: string; version_valid_from?: string; price_basis: string; price: string; price_quantity: string; minimum_quantity: string};
  pricing_policy?: {resolution_mode: string; policy_code?: string | null};
  resolved_conditions: {condition_version_id: string; group_code: string; sequence: number; condition_code: string; condition_type: string; calculation_type: string; calculation_base: string; value: string}[];
  trace?: Trace[];
};
export type SimulationFailure = {status: 'UNRESOLVED'; code: string; field?: string; trace?: Trace[]};
type AppliedCondition = {condition_version_id: string; group_code: string; sequence: number; condition_code: string;
  condition_type: string; calculation_base: string; rate: string; adjustment_amount: string};
export type PricingCalculation = {
  status: 'CALCULATED'; determination: SimulationResult;
  commercial: {currency_code: string; price_basis: string; base_unit_price: string; effective_unit_price: string;
    base_line_amount: string; total_discount_amount: string; total_surcharge_amount: string; commercial_amount: string;
    equivalent_discount_percentage: string | null; applied_conditions?: AppliedCondition[]};
  tax: {lines: {taxRate: string; taxableAmount: string; taxAmount: string; invoiceTaxAmount: string; grossAmount: string}[];
    totals: {amountPayable: string}; summaries: {treatment: string; collectionMechanism: string; natureCode: string | null}[]} | null;
  snapshot: Record<string, unknown> | null;
};
export type CalculationFailure = {code: string; stage: 'DETERMINATION' | 'COMMERCIAL' | 'TAX'; details?: {code?: string; outcome?: string; field?: string}};

export function calculationFailure(value: unknown): CalculationFailure | null {
  if (!value || typeof value !== 'object') return null;
  const failure = value as CalculationFailure;
  return typeof failure.code === 'string' && ['DETERMINATION', 'COMMERCIAL', 'TAX'].includes(failure.stage) ? failure : null;
}

export function lookup(kind: 'companies' | 'currencies' | 'partners' | 'items' | 'units', values: {companyId?: string; direction?: Direction; itemId?: string; page?: number; pageSize?: number} = {}) {
  const query = new URLSearchParams({kind});
  for (const [key, value] of Object.entries(values)) if (value !== undefined) query.set(key, String(value));
  return `${root}/lookups?${query}`;
}
export function selectOption({id, code, name}: Option): Selection {return {id, code, name};}
export function updateSimulation(draft: SimulatorDraft, change: Partial<SimulatorDraft>): SimulatorDraft {
  if ((change.company !== undefined && change.company?.id !== draft.company?.id) || (change.direction !== undefined && change.direction !== draft.direction)) {
    return {...draft, ...change, partner: null, item: null, unit: null, currency: null, trace: false, fiscal: null};
  }
  if (change.currency !== undefined && change.currency?.id !== draft.currency?.id) return {...draft, ...change, fiscal: null};
  if (change.partner !== undefined && change.partner?.id !== draft.partner?.id && draft.fiscal) {
    return {...draft, ...change, fiscal: {...draft.fiscal, partner_tax_identifier_id: null, partner_acting_as_taxable_person: null,
      transaction_facts: {...draft.fiscal.transaction_facts, partner_establishment_country_id: null}}};
  }
  if (change.item !== undefined && change.item?.id !== draft.item?.id) return {...draft, ...change, unit: null};
  return {...draft, ...change};
}
export function canTrace(session: Session, company?: Option) {
  return can(session, simulator, 'trace') && company?.permissions?.includes(pricingPermission(simulator, 'trace')!) === true;
}
export function hasCalculationGrant(session: Session, action: 'simulate' | 'breakdown.read', company?: Option) {
  return can(session, 'pricing-calculation', action) && company?.permissions?.includes(pricingPermission('pricing-calculation', action)!) === true;
}
export function canCalculate(session: Session, company?: Option) {
  return can(session, simulator, 'simulate') && hasCalculationGrant(session, 'simulate', company) &&
    company?.permissions?.includes(pricingPermission(simulator, 'simulate')!) === true;
}
export function canSimulateFiscal(session: Session) {
  return can(session, 'tax-determination', 'simulate') && can(session, 'tax-calculation', 'simulate') &&
    ['tax-determination', 'tax-calculation', 'company-tax-configurations', 'catalog-items', 'business-partners', 'tax-item-profiles', 'tax-partner-profiles']
      .every(resource => can(session, resource, 'read'));
}
export function fiscalLookup(fiscal: Pick<FiscalDraft, 'tax_date' | 'tax_type_id'>, companyId: string) {
  const query = new URLSearchParams({company_id: companyId, date: fiscal.tax_date, tax_type_id: fiscal.tax_type_id});
  return `/tax/determination-lookups?${query}`;
}
export function calculationRequest(draft: SimulatorDraft, trace: boolean) {
  const pricing = simulationRequest(draft, trace);
  if (!pricing) return null;
  const fiscal = draft.fiscal;
  if (!fiscal) return {pricing};
  if (pricing.currency_code !== 'EUR' || !fiscal.tax_type_id || !shiftPriceDate(fiscal.tax_date, 0)) return null;
  const tax_context = taxDeterminationCommand({...fiscal, company_id: pricing.company_id, item_id: pricing.item_id,
    business_partner_id: pricing.business_partner_id, operation_type: pricing.direction});
  return {pricing, tax_context};
}
export function simulationRequest(draft: SimulatorDraft, withTrace: boolean) {
  const {company, direction, currency, partner, item, unit, date} = draft;
  const quantity = typeof draft.quantity === 'string' ? tierDecimal(draft.quantity) : null;
  if (!company?.id || !directions.includes(direction) || !currency?.id || !partner?.id || !item?.id || !unit?.id ||
    !shiftPriceDate(date, 0) || quantity === null || quantity === '0.000000') return null;
  return {company_id: company.id, direction, currency_code: currency.id, business_partner_id: partner.id, item_id: item.id,
    unit_of_measure_id: unit.id, pricing_date: date, quantity, ...(withTrace && draft.trace ? {include_trace: true} : {})};
}
export function validSimulationQuantity(value: string) {
  const quantity = tierDecimal(value);
  return quantity !== null && quantity !== '0.000000';
}
export function simulationFailure(value: unknown): SimulationFailure | null {
  if (!value || typeof value !== 'object') return null;
  const failure = value as SimulationFailure;
  return failure.status === 'UNRESOLVED' && typeof failure.code === 'string' ? failure : null;
}
export function exactDisplay(value: string, locale: string) {
  const parts = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!parts) return '—';
  const format = new Intl.NumberFormat(locale);
  const separator = format.formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.';
  return `${parts[1]}${format.format(BigInt(parts[2]))}${parts[3] ? separator + parts[3] : ''}`;
}
export function traceReference(value: unknown): string {
  if (typeof value === 'string') return /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i.test(value) ? '' : value;
  if (!value || typeof value !== 'object') return '';
  const {code, name} = value as {code?: unknown; name?: unknown};
  return [code, name].filter(v => typeof v === 'string').map(traceReference).filter(Boolean).join(' · ');
}
