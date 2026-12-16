import {ApiError, api} from './api.ts';
import {isSystemLocale} from './locales.ts';
import {can, type DocumentSection, type Session} from './model.ts';
import {customizableDocumentFields, partyRoles, type CompanyDocumentCustomization, type CompanyDocumentProfile, type CustomizableDocumentField, type DocumentFieldMode} from './document-structure.ts';

export {customizableDocumentFields as documentCustomizationFields, documentFieldModes as documentCustomizationModes, partyRoles as documentRequiredPartyRoles} from './document-structure.ts';

export type DocumentRef = {id: string; name: string; code?: string | null; documentTypeId?: string; siteId?: string | null; commercialContextType?: string; numberingMode?: string};
export type DocumentCompany = DocumentRef & {permissions: string[]};
export type DocumentRow = Partial<CompanyDocumentProfile> & {id: string; version?: number; organizationOptions?: DocumentRef[]; [key: string]: unknown};
export type DocumentPage<T> = {items: T[]; total: number; page?: number; pageSize?: number};
export type DocumentScope = (path: string) => string;
export type OptionKind = 'types' | 'sites' | 'sales-organizations' | 'purchasing-organizations' | 'series' | 'company-settings' | 'currencies';
export type DocumentAction = 'create' | 'update' | 'delete';
export type DocumentView = Exclude<DocumentSection, 'document-simulation'>;
export type DocumentCommand = {path: string; method: 'POST' | 'PUT' | 'DELETE'; body?: Record<string, unknown>};
export type DocumentCustomizationField = CustomizableDocumentField;
export type DocumentCustomizationRule = {mode: DocumentFieldMode; defaultValue?: string};
export type DocumentCustomization = CompanyDocumentCustomization;
type DocumentCustomizationReferences = Partial<Record<'siteId' | 'currencyCode', DocumentRef | null>>;
export type DocumentEditor = {mode: 'create' | 'update' | 'read'; row: DocumentRow | null; values: Record<string, unknown>; refs: Record<string, DocumentRef | null>; organizations: DocumentRef[];
  tab: 'general' | 'organizations' | 'preview' | 'history' | 'customization'; previewDate?: string;
  customization?: DocumentCustomization; customizationReferences?: DocumentCustomizationReferences};
export type SimulationDraft = {type?: DocumentRef; sales?: DocumentRef; purchasing?: DocumentRef; site?: DocumentRef; series?: DocumentRef; date: string; role: string};
export type DocumentState = {company?: DocumentCompany; search: string; status: string; page: number; expanded: boolean; series?: DocumentRef; editor?: DocumentEditor; simulation?: SimulationDraft; pending?: {companyId: string; command: DocumentCommand; action: DocumentAction; row?: DocumentRow | null; accepted?: DocumentRow; assignments?: boolean};};
export const documentPageSize = 25;
export const initialDocumentState: DocumentState = {search: '', status: 'ALL', page: 1, expanded: false};
const base = '/document';

export function documentKey(user: string, tenant: string, section: DocumentSection) {
  return `document-recovery:${encodeURIComponent(user)}:${encodeURIComponent(tenant)}:${section}`;
}
export function readDocumentRecovery(storage: Pick<Storage, 'getItem'>, key: string): DocumentState {
  try {return {...initialDocumentState, ...JSON.parse(storage.getItem(key) || 'null')};}
  catch {return initialDocumentState;}
}
export function resetDocumentRecovery(storage: Pick<Storage, 'getItem' | 'removeItem'>, key: string) {
  try {if (!readDocumentRecovery(storage, key).pending) storage.removeItem(key);} catch { /* Il recupero richiede memoria di sessione. */ }
}
export function documentPath(path: string, values: Record<string, string | number | undefined | null> = {}) {
  const query = new URLSearchParams();
  for (const [k,v] of Object.entries(values)) if (v !== undefined && v !== null && v !== '') query.set(k, String(v));
  return `${base}/${path}${query.size ? `?${query}` : ''}`;
}
export function documentListPath(section: DocumentView, filters: Pick<DocumentState, 'search' | 'page' | 'status' | 'series'>, companyId?: string, sectionCompany = section !== 'document-types') {
  return documentPath(section, {companyId: sectionCompany ? companyId : undefined, q: filters.search.trim(), page: filters.page, pageSize: documentPageSize,
    status: filters.status,
    seriesId: ['document-sequences', 'document-allocations'].includes(section) ? filters.series?.id : undefined});
}
export function companyLookup(section: DocumentSection, search: string, page: number, pageSize: number) {
  return documentPath('companies', {section, q: search.trim(), page, pageSize});
}
export function optionsLookup(section: DocumentSection, companyId: string, kind: OptionKind, request: {search: string; page: number; pageSize: number}, documentTypeId?: string, siteId?: string) {
  return documentPath('options', {section, companyId, kind, q: request.search.trim(), page: request.page, pageSize: request.pageSize, documentTypeId, siteId});
}
export function documentCan(session: Session, company: DocumentCompany | undefined, section: DocumentSection, action: string) {
  return !!company?.permissions.includes(`${section}.${action}`) && can(session, section, action);
}
export async function freshCompany(scope: DocumentScope, section: DocumentSection, selection: DocumentCompany, signal?: AbortSignal) {
  // Il nome serve solo per restringere la pagina: l'identità va confrontata esattamente.
  for (let page = 1; ; page++) {
    const result = await api<DocumentPage<DocumentCompany>>(scope(companyLookup(section, selection.name.slice(0, 150), page, documentPageSize)), 'GET', undefined, {signal});
    const match = result.items.find(item => item.id === selection.id);
    if (match || result.items.length === 0 || page * documentPageSize >= result.total) return match;
  }
}
export async function requireDocumentAuthority(session: Session, tenant: string, scope: DocumentScope, section: DocumentSection, company: DocumentCompany, action: string, signal?: AbortSignal) {
  const actions = section === 'document-company-settings' && action !== 'read' ? [action, 'read'] : [action];
  const fresh = await api<Session>(scope('/session'), 'GET', undefined, {signal});
  if (fresh.id !== session.id || fresh.isSuperAdmin !== session.isSuperAdmin || fresh.mustChangePassword || (!fresh.isSuperAdmin && fresh.tenantId !== tenant) || !actions.every(required => can(fresh, section, required))) throw new ApiError('forbidden', 403);
  const authority = await freshCompany(scope, section, company, signal);
  if (!actions.every(required => documentCan(fresh, authority, section, required))) throw new ApiError('forbidden', 403);
}

const identityFields: Record<string, string[]> = {
  'document-company-settings': ['documentTypeId'],
  'document-sales-settings': ['companyDocumentSettingId', 'salesOrganizationId'],
  'document-purchasing-settings': ['companyDocumentSettingId', 'purchasingOrganizationId'],
  'document-series': ['documentTypeId'],
};
const mutableFields: Record<string, string[]> = {
  'document-company-settings': ['defaultSeriesId', 'numberingTrigger', 'allowManualNumbering', 'internalRegistrationEnabled', 'isActive'],
  'document-sales-settings': ['defaultSeriesId', 'isActive'],
  'document-purchasing-settings': ['defaultSeriesId', 'isActive'],
  'document-series': ['name', 'code', 'siteId', 'numberFormat', 'numberPadding', 'resetPolicy', 'startingNumber', 'incrementBy', 'validFrom', 'validTo', 'isActive'],
};
const integerFields = new Set(['numberPadding', 'startingNumber', 'incrementBy']);
const textFields = new Set(['name', 'code', 'numberFormat']);
function valuesFor(fields: string[], values: Record<string, unknown>) {
  return Object.fromEntries(fields.map(key => {
    const raw = values[key];
    return [key, integerFields.has(key) ? Number(raw) : textFields.has(key) && typeof raw === 'string' ? raw.trim() : raw === '' ? null : raw ?? null];
  }));
}
export function documentFields(section: DocumentSection) {return [...(identityFields[section] ?? []), ...(mutableFields[section] ?? [])];}
export function isDocumentIdentity(section: DocumentSection, field: string) {return (identityFields[section] ?? []).includes(field);}

export function normalizeDocumentCustomization(value?: DocumentCustomization | null): DocumentCustomization {
  const fields: NonNullable<DocumentCustomization['fields']> = {};
  for (const field of customizableDocumentFields) {
    const rule = value?.fields?.[field];
    if (!rule) continue;
    const text = rule.mode !== 'HIDDEN' && field !== 'externalDocumentNumber' ? rule.defaultValue?.trim() : undefined;
    const defaultValue = field === 'languageCode' && !isSystemLocale(text) ? undefined : text;
    if (rule.mode !== 'OPTIONAL' || defaultValue) fields[field] = {mode: rule.mode, ...(defaultValue ? {defaultValue} : {})};
  }
  const roles = partyRoles.filter(role => value?.requiredPartyRoles?.includes(role));
  return {...(Object.keys(fields).length ? {fields} : {}), ...(roles.length ? {requiredPartyRoles: roles} : {})};
}

export function sameDocumentCustomization(a?: DocumentCustomization | null, b?: DocumentCustomization | null) {
  return JSON.stringify(normalizeDocumentCustomization(a)) === JSON.stringify(normalizeDocumentCustomization(b));
}

const customizationTextLimits: Partial<Record<DocumentCustomizationField, number>> = {
  externalReference: 255, publicNotes: 16_000, internalNotes: 16_000,
};

export function invalidDocumentCustomization(value?: DocumentCustomization) {
  return customizableDocumentFields.find(field => {
    const rule = value?.fields?.[field], limit = customizationTextLimits[field];
    const text = rule?.mode !== 'HIDDEN' ? rule?.defaultValue?.trim() : undefined;
    return !!(limit && text && (text.includes('\0') || [...text].length > limit));
  });
}

export function documentCommand(section: DocumentView, companyId: string, editor: DocumentEditor, action: DocumentAction, assignments = false): DocumentCommand {
  const row = editor.row;
  if (action === 'delete' && row) return {method: 'DELETE', path: documentPath(`${section}/${encodeURIComponent(row.id)}`, {companyId, expectedVersion: row.version})};
  if (assignments && row) return {method: 'PUT', path: documentPath(`${section}/${encodeURIComponent(row.id)}/organizations`, {companyId}), body: {expectedVersion: row.version, organizationIds: editor.organizations.map(item => item.id)}};
  const body = valuesFor(documentFields(section), editor.values);
  if (section === 'document-company-settings' && editor.customization !== undefined && !sameDocumentCustomization(editor.customization, row?.customization)) {
    body.customization = normalizeDocumentCustomization(editor.customization);
  }
  if (action === 'create') return {method: 'POST', path: documentPath(section), body: {companyId, ...body, ...(section === 'document-series' ? {organizationIds: editor.organizations.map(item => item.id)} : {})}};
  if (action !== 'update' || !row) throw new Error('Invalid document command');
  return {method: 'PUT', path: documentPath(`${section}/${encodeURIComponent(row.id)}`, {companyId}), body: {companyId, ...body, expectedVersion: row.version}};
}
export function blankDocumentEditor(section: DocumentSection): DocumentEditor {
  const values = {isActive: true, ...(section === 'document-company-settings' ? {allowManualNumbering: false, internalRegistrationEnabled: false} : {}),
    ...(section === 'document-series' ? {numberFormat: '{code}/{yyyy}/{seq}', resetPolicy: 'YEARLY', numberPadding: '5', startingNumber: '1', incrementBy: '1'} : {})};
  return {mode: 'create', row: null, values, refs: {}, organizations: [], tab: 'general'};
}
export function documentRowRef(row: DocumentRow, field: string): DocumentRef | null {
  const id = row[field];
  if (typeof id !== 'string' || !id) return null;
  const labelKey = field === 'salesOrganizationId' || field === 'purchasingOrganizationId' ? 'organization' : field.slice(0, -2);
  const name = row[`${labelKey}Name`] ?? (field === 'companyDocumentSettingId' ? row.documentTypeName : undefined);
  const code = row[`${labelKey}Code`] ?? (field === 'companyDocumentSettingId' ? row.documentTypeCode : undefined);
  return {id, name: typeof name === 'string' ? name : '', code: typeof code === 'string' ? code : undefined,
    ...(field === 'documentTypeId' ? {commercialContextType: typeof row.commercialContextType === 'string' ? row.commercialContextType : undefined, numberingMode: typeof row.numberingMode === 'string' ? row.numberingMode : undefined} : {}),
    ...(field === 'companyDocumentSettingId' && typeof row.documentTypeId === 'string' ? {documentTypeId: row.documentTypeId} : {})};
}
export function documentRowEditor(section: DocumentSection, row: DocumentRow, mode: 'read' | 'update'): DocumentEditor {
  const fields = documentFields(section);
  const refs = Object.fromEntries(fields.filter(key => key.endsWith('Id')).map(key => [key, documentRowRef(row, key)]));
  const assigned = Array.isArray(row.organizationIds) ? row.organizationIds.filter((id): id is string => typeof id === 'string') : [];
  return {mode, row, values: Object.fromEntries(fields.map(key => [key, row[key] ?? null])), refs,
    organizations: assigned.map(id => row.organizationOptions?.find(option => option.id === id) ?? {id, name: ''}), tab: 'general'};
}
export function sameOrganizationIds(a: readonly string[], b: readonly string[]) {
  const sorted = [...b].sort();
  return a.length === b.length && [...a].sort().every((id, i) => id === sorted[i]);
}
export function validateDocument(section: DocumentSection, values: Record<string, unknown>) {
  for (const field of documentFields(section)) {
    const raw = values[field];
    if ((isDocumentIdentity(section, field) || textFields.has(field) || field === 'resetPolicy') && (typeof raw !== 'string' || !raw.trim())) return field;
    if (textFields.has(field) && typeof raw === 'string' && ([...raw.trim()].length > (field === 'code' ? 50 : field === 'name' ? 150 : 255) || raw.includes('\0'))) return field;
    if (integerFields.has(field) && (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1 || Number(raw) > (field === 'numberPadding' ? 18 : field === 'incrementBy' ? 2_147_483_647 : Number.MAX_SAFE_INTEGER))) return field;
  }
  if (typeof values.validFrom === 'string' && typeof values.validTo === 'string' && values.validTo < values.validFrom) return 'validTo';
  return undefined;
}
export function localDocumentDate(date = new Date()) {return `${date.getFullYear().toString().padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;}
export function previewCommand(companyId: string, values: Record<string, unknown>, documentDate: string): DocumentCommand {
  return {method: 'POST', path: documentPath('format-preview', {companyId}), body: {...valuesFor(['numberFormat', 'code', 'resetPolicy', 'numberPadding', 'startingNumber'], values), documentDate}};
}
export function simulationCommand(companyId: string, draft: SimulationDraft): DocumentCommand {
  return {method: 'POST', path: documentPath('simulate', {companyId}), body: {documentTypeId: draft.type?.id, documentDate: draft.date, numberRole: draft.role,
    ...(draft.type?.commercialContextType === 'SALES' ? {salesOrganizationId: draft.sales?.id} : {}),
    ...(draft.type?.commercialContextType === 'PURCHASE' ? {purchasingOrganizationId: draft.purchasing?.id} : {}),
    ...(draft.site ? {siteId: draft.site.id} : {}), ...(draft.series ? {requestedSeriesId: draft.series.id} : {})}};
}
