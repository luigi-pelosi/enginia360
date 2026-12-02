export const pricingLists = 'pricing-price-lists';
export const pricingSettings = 'pricing-settings';
export type PricingSection = typeof pricingLists | typeof pricingSettings;
export const directions = ['SALE', 'PURCHASE'] as const;
export const bases = ['NET', 'GROSS'] as const;
export type Direction = typeof directions[number];
export type PriceBasis = typeof bases[number];
export const priceStatuses = ['ACTIVE', 'DRAFT', 'INACTIVE', 'ARCHIVED'] as const;
export type PriceStatus = typeof priceStatuses[number];
export type Transition = 'activate' | 'deactivate' | 'archive';
export type Company = {id: string; name: string; permissions: string[]};
export type Currency = {code: string; name: string; is_enabled: boolean};
export type Lookups = {companies: Company[]; currencies: Currency[]};
export type PriceValues = {company_id: string; name: string; code: string; description: string | null; direction: Direction; currency_code: string; price_basis: PriceBasis};
export type PriceList = PriceValues & {id: string; tenant_id: string; status: PriceStatus; first_activated_at: string | null; version: number};
export type Defaults = {default_sale_price_list_id: string | null; default_purchase_price_list_id: string | null};
export type Settings = Defaults & {tenant_id: string; company_id: string; version: number; default_sale_price_list_name: string | null; default_purchase_price_list_name: string | null};
export type DefaultOption = Pick<PriceList, 'id' | 'code' | 'name'>;
export type Page<T> = {items: T[]; page: number; pageSize: number; total: number};
export type PriceDraft = {base: PriceList | null; values: PriceValues; stale?: boolean};
export type SettingsDraft = {base: Settings; values: Defaults; stale?: boolean};
export type Filters = {search: string; companyId: string; direction: string; currencyCode: string; status: PriceStatus | ''; page: number; expanded: boolean};
export const initialFilters: Filters = {search: '', companyId: '', direction: '', currencyCode: '', status: '', page: 1, expanded: false};
export type PriceTab = 'general' | 'items' | 'audit';
export type Recovery = {filters?: Omit<Filters, 'status'> & Partial<Pick<Filters, 'status'>>; price?: PriceDraft; priceTab?: PriceTab; companyId?: string; settings?: SettingsDraft};
export function restorePricingFilters(stored: Recovery['filters']): Filters {
  return stored ? {...stored, status: stored.status ?? initialFilters.status, page: stored.status === undefined ? 1 : stored.page} : initialFilters;
}
export type Pending =
  | {kind: 'create'; values: PriceValues; resultId?: string}
  | {kind: 'update'; id: string; values: PriceValues; expectedVersion: number}
  | {kind: Transition; id: string; companyId: string; expectedVersion: number}
  | {kind: 'settings'; companyId: string; values: Defaults; expectedVersion: number};

export const pricingPrefix = (user: string) => `pricing:v1:${encodeURIComponent(user)}:`;
export const pricingKey = (user: string, tenant: string, section: string) => `${pricingPrefix(user)}${encodeURIComponent(tenant)}:${section}`;
export function readPricing<T>(key: string): T | undefined {
  try { return JSON.parse(sessionStorage.getItem(key) || 'null') ?? undefined; } catch { return undefined; }
}
export function savePricing(key: string, value: object | undefined) {
  try {
    if (value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}
export function resetPricing(key: string, storage?: Pick<Storage, 'getItem' | 'removeItem'>) {
  try {
    const recovery = storage ?? sessionStorage;
    let pending = !!recovery.getItem(`${key}:pending`);
    if (key.endsWith(':pricing-policies') && 'key' in recovery && typeof recovery.key === 'function' && 'length' in recovery && typeof recovery.length === 'number') {
      for (let index = recovery.length - 1; index >= 0; index--) {
        const child = recovery.key(index) as string | null;
        if (!child?.startsWith(`${key}:`) || !child.endsWith(':conditions')) continue;
        if (recovery.getItem(`${child}:pending`)) pending = true;
        else recovery.removeItem(child);
      }
    }
    if (!pending) recovery.removeItem(key);
  } catch { /* Mantiene la bozza in caso di esito incerto. */ }
}
export function companyAllows(company: Company | undefined, permission: string | null) {
  return !!permission && !!company?.permissions.includes(permission);
}
export function transitions(row: PriceList): Transition[] {
  if (row.status === 'ARCHIVED') return [];
  if (row.status === 'ACTIVE') return ['deactivate', 'archive'];
  return ['activate', 'archive'];
}
export function priceValues(values: PriceValues): PriceValues {
  const {company_id, name, code, description, direction, currency_code, price_basis} = values;
  return {company_id, name: name.trim(), code: code.trim(), description: description?.trim() || null, direction, currency_code, price_basis};
}
export function validPrice(values: PriceValues, currencies: Currency[], base: PriceList | null) {
  const value = priceValues(values);
  return !!value.company_id && !!value.name && value.name.length <= 150 && !!value.code && value.code.length <= 50 &&
    ![value.name, value.code, value.description].some(text => text?.includes('\0')) && directions.includes(value.direction) && bases.includes(value.price_basis) &&
    (base?.currency_code === value.currency_code || currencies.some(currency => currency.code === value.currency_code && currency.is_enabled)) &&
    (!base || base.company_id === value.company_id) && (!base?.first_activated_at ||
      (base.direction === value.direction && base.currency_code === value.currency_code && base.price_basis === value.price_basis));
}
export function defaultValues(settings: Defaults): Defaults {
  return {default_sale_price_list_id: settings.default_sale_price_list_id, default_purchase_price_list_id: settings.default_purchase_price_list_id};
}
export const listPath = (id: string) => `/pricing/price-lists/${encodeURIComponent(id)}`;
export const companyPath = (id: string) => `/pricing/companies/${encodeURIComponent(id)}`;
export function listQuery(filters: Filters, pageSize = 25) {
  const query = new URLSearchParams({page: String(filters.page), pageSize: String(pageSize)});
  for (const field of ['search', 'companyId', 'direction', 'currencyCode', 'status'] as const) if (filters[field]) query.set(field, filters[field]);
  return `/pricing/price-lists?${query}`;
}
export function pricingCommand(command: Pending): {path: string; method: 'POST' | 'PUT'; body: object} {
  switch (command.kind) {
    case 'create': return {path: '/pricing/price-lists', method: 'POST', body: priceValues(command.values)};
    case 'update': {
      const {company_id: _company, ...values} = priceValues(command.values);
      return {path: listPath(command.id), method: 'PUT', body: {...values, expectedVersion: command.expectedVersion}};
    }
    case 'settings': return {path: `${companyPath(command.companyId)}/settings`, method: 'PUT', body: {...defaultValues(command.values), expectedVersion: command.expectedVersion}};
    default: return {path: `${listPath(command.id)}/${command.kind}`, method: 'POST', body: {expectedVersion: command.expectedVersion}};
  }
}
export function verifiedPricing(command: Pending, accepted: PriceList | Settings, observed: PriceList | Settings, tenant: string) {
  const inTenant = (row: PriceList | Settings) => row.tenant_id === tenant;
  if (!inTenant(accepted) || !inTenant(observed) || accepted.company_id !== observed.company_id || accepted.version !== observed.version) return false;
  if (command.kind === 'settings') {
    return !('status' in accepted) && !('status' in observed) && observed.company_id === command.companyId && observed.version === command.expectedVersion + 1 &&
      ['default_sale_price_list_id', 'default_purchase_price_list_id'].every(key => {
        const field = key as keyof Defaults;
        return observed[field] === accepted[field] && observed[field] === command.values[field];
      });
  }
  if (!('status' in accepted) || !('status' in observed) || !accepted.id || accepted.id !== observed.id || observed.status !== accepted.status ||
      observed.first_activated_at !== accepted.first_activated_at || JSON.stringify(priceValues(observed)) !== JSON.stringify(priceValues(accepted))) return false;
  if (command.kind !== 'create' && (observed.id !== command.id || observed.version !== command.expectedVersion + 1)) return false;
  if (command.kind === 'create' || command.kind === 'update') {
    return (command.kind === 'update' || observed.status === 'DRAFT' && observed.version === 1 && observed.first_activated_at === null) &&
      JSON.stringify(priceValues(observed)) === JSON.stringify(priceValues(command.values));
  }
  return observed.company_id === command.companyId && observed.status === ({activate: 'ACTIVE', deactivate: 'INACTIVE', archive: 'ARCHIVED'} as const)[command.kind];
}
