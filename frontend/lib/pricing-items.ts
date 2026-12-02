import type {PriceList} from './pricing';
import type {AuditChange} from '@/components/audit-change-details';

export const priceItems = 'pricing-price-list-items';
export const priceVersions = 'pricing-price-versions';
export type ItemRow = {id: string; version: number; item_id: string; item_code: string | null; item_name: string; unit_of_measure_id: string; unit_code: string | null; unit_name: string; base_price: string | null; base_price_quantity: string | null; tier_count: number};
export type Tier = {minimum_quantity: string; price: string; price_quantity: string};
export type Version = {id: string; valid_from: string; valid_to: string | null; status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED'; validity: string | null; tiers: Tier[]; published_at: string | null; published_by: string | null; commercial_category_code?: string | null; commercial_family_code?: string | null};
export type ItemOption = {id: string; code: string | null; name: string; units: {id: string; code: string | null; name: string}[]};
export type AuditRow = {id: string; price_list_item_id: string; actor_id: string | null; actor_name: string | null; item_code: string | null; item_name: string | null; action: string; changes?: AuditChange[] | null; created_at: string};
export type Dates = {from: string; through: string};
export type VersionAction = 'publish' | 'close' | 'cancel' | 'clone';
export type Editor = {kind: 'create' | 'add' | 'edit' | 'remove' | VersionAction; base?: ItemRow; source?: Version; itemId?: string; unitId?: string; initial?: boolean; dates: Dates; tiers: Tier[]; stale?: boolean};
export type ItemRecovery = {date?: string; search?: string; page?: number; auditPage?: number; item?: string; editor?: Editor; optionSearch?: string; optionPage?: number; option?: ItemOption};
export type Command = {path: string; method: 'POST' | 'PUT' | 'DELETE'; body?: object};
export type ItemResult = {item: ItemRow; version: Version | null};
export type ItemPending = {command: Command; editor: Editor; resultId?: string; versionId?: string};
export const itemPath = (list: Pick<PriceList, 'id'>) => `/pricing/price-lists/${encodeURIComponent(list.id)}/items`;
const segment = (id: string) => encodeURIComponent(id);
export const blankTier = (): Tier => ({minimum_quantity: '0', price: '', price_quantity: '1'});
const pad = (value: number) => String(value).padStart(2, '0');
export function localPriceDate(now = new Date()) {return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;}
export function shiftPriceDate(value: string, days: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  date.setUTCDate(date.getUTCDate() + days);
  const shifted = date.toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(shifted) && !shifted.startsWith('0000') ? shifted : null;
}
export function tierDecimal(value: string): string | null {
  const match = /^(\d{1,13})(?:[.,](\d{1,6}))?$/.exec(value);
  if (!match) return null;
  return `${match[1].replace(/^0+(?=\d)/, '')}.${(match[2] ?? '').padEnd(6, '0')}`;
}
export function validTiers(tiers: Tier[]) {
  const thresholds = new Set<string>();
  for (const row of tiers) {
    const minimum = tierDecimal(row.minimum_quantity), price = tierDecimal(row.price), quantity = tierDecimal(row.price_quantity);
    if (minimum === null || price === null || quantity === null || quantity === '0.000000' || thresholds.has(minimum)) return false;
    thresholds.add(minimum);
  }
  return thresholds.has('0.000000');
}
export const versionDates = (version?: Version): Dates => ({from: version?.valid_from ?? localPriceDate(), through: version?.valid_to ? shiftPriceDate(version.valid_to, -1) ?? '' : ''});
export function itemCommand(root: string, edit: Editor): Command | null {
  const {kind, base, source, dates, tiers, itemId, unitId} = edit;
  const fields = kind === 'add' || kind === 'edit' || kind === 'clone' || kind === 'create';
  const valid_to = dates.through ? shiftPriceDate(dates.through, 1) : null;
  if (fields && (!shiftPriceDate(dates.from, 0) || (dates.through && (!valid_to || dates.through < dates.from)))) return null;
  const economics = kind === 'add' || kind === 'edit' || kind === 'create';
  if (economics && !validTiers(tiers)) return null;
  const period = {valid_from: dates.from, valid_to};
  const values = () => ({...period, tiers: tiers.map(tier => ({minimum_quantity: tierDecimal(tier.minimum_quantity), price: tierDecimal(tier.price), price_quantity: tierDecimal(tier.price_quantity)}))});
  if (kind === 'create') return itemId && unitId ? {path: root, method: 'POST', body: {item_id: itemId, unit_of_measure_id: unitId, initial_version: values()}} : null;
  if (!base) return null;
  const path = `${root}/${segment(base.id)}`, expectedVersion = base.version;
  if (kind === 'remove') return {path: `${path}?expectedVersion=${expectedVersion}`, method: 'DELETE'};
  if (kind === 'add') return {path: `${path}/versions`, method: 'POST', body: {expectedVersion, ...values()}};
  if (!source) return null;
  const versionPath = `${path}/versions/${segment(source.id)}`;
  if (kind === 'edit') return {path: versionPath, method: 'PUT', body: {expectedVersion, ...values()}};
  if (kind === 'close' && (!valid_to || valid_to <= source.valid_from || (source.valid_to && valid_to >= source.valid_to))) return null;
  return {path: `${versionPath}/${kind}`, method: 'POST', body: {expectedVersion, ...(kind === 'close' ? {valid_to} : kind === 'clone' ? period : {})}};
}

export const itemRecoveryKey = (key: string, listId: string) => `${key}:items:${segment(listId)}`;
export function resetPricingItems(key: string, storage?: Storage) {
  let pending = false;
  try {
    const store = storage ?? sessionStorage;
    for (let index = store.length - 1; index >= 0; index--) {
      const name = store.key(index);
      if (!name?.startsWith(`${key}:items:`)) continue;
      if (name.endsWith(':pending')) pending ||= !!store.getItem(name);
      else if (!store.getItem(`${name}:pending`)) store.removeItem(name);
    }
  } catch { /* Storage is optional for reads. */ }
  return pending;
}
export function sameTiers(left: Tier[], right: Tier[]) {
  const canonical = (tiers: Tier[]) => tiers.map(tier => [tierDecimal(tier.minimum_quantity), tierDecimal(tier.price), tierDecimal(tier.price_quantity)].join(':')).sort();
  return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}
