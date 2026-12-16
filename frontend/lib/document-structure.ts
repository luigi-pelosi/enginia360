import {documentPath, localDocumentDate, type DocumentCompany, type DocumentPage, type DocumentRef} from './documents.ts';
import {isSystemLocale, resolveSystemLocale} from './locales.ts';
import type {DocumentArea} from './model.ts';

export const structurePermission = 'document-structure.preview';
export const structureLimits = {parties: 30, lines: 100};
export const partyRoles = ['ISSUER', 'RECIPIENT', 'SOLD_TO', 'SHIP_TO', 'BILL_TO', 'PAYER', 'SUPPLIER', 'PAYEE', 'CARRIER'] as const;
export type PartyRole = typeof partyRoles[number];
export type StructureRef = DocumentRef & {baseUomCode?: string};
export type StructureParty = {role: PartyRole; sourceType: 'COMPANY' | 'BUSINESS_PARTNER'; partner?: StructureRef; address?: StructureRef; inherited?: true};
const salesPartyRoles = ['SOLD_TO', 'SHIP_TO', 'BILL_TO', 'PAYER'] as const;
const salesMainRoles = ['SOLD_TO', 'SHIP_TO'] as const;
const purchasePartyRoles = ['SUPPLIER'] as const;

export function fixedPartyRoles(context: unknown): readonly PartyRole[] {
  return context === 'SALES' ? ['ISSUER', ...salesPartyRoles] : context === 'PURCHASE' ? ['ISSUER', ...purchasePartyRoles] : [];
}

export function mainPartyRoles(context: unknown): readonly PartyRole[] {
  return context === 'SALES' ? salesMainRoles : context === 'PURCHASE' ? purchasePartyRoles : [];
}

export function effectivePartyRoles(context: unknown, additional: readonly PartyRole[] = []): PartyRole[] {
  const fixed = fixedPartyRoles(context);
  return [...fixed, ...partyRoles.filter(role => !fixed.includes(role) && additional.includes(role))];
}

export function completeSalesParties(parties: readonly StructureParty[]): StructureParty[] {
  const manual = parties.filter(party => !party.inherited);
  const source = manual.find(party => party.role === 'SOLD_TO') ?? manual.find(party => party.role === 'SHIP_TO');
  if (!source) return manual;
  return [...manual, ...salesPartyRoles.filter(role => !manual.some(party => party.role === role))
    .map((role): StructureParty => ({...source, role, inherited:true}))];
}
export type StructureLine = {
  id: string; lineType: 'ITEM' | 'TEXT'; textVisibility: 'PUBLIC' | 'INTERNAL'; item?: StructureRef; unit?: StructureRef;
  quantity: string; displayItemCode: string; description: string; publicNotes: string; internalNotes: string;
};
export const headerFields = ['languageCode', 'externalReference', 'externalDocumentNumber', 'publicNotes', 'internalNotes'] as const;
export const customizableDocumentFields = ['siteId', 'currencyCode', ...headerFields] as const;
export const documentFieldModes = ['OPTIONAL', 'REQUIRED', 'HIDDEN'] as const;
export type CustomizableDocumentField = typeof customizableDocumentFields[number];
export type DocumentFieldMode = typeof documentFieldModes[number];
export type CompanyDocumentCustomization = {
  fields?: Partial<Record<CustomizableDocumentField, {mode: DocumentFieldMode; defaultValue?: string}>>;
  requiredPartyRoles?: PartyRole[];
};
export type CompanyDocumentProfile = {
  customization: CompanyDocumentCustomization;
  customizationReferences?: Partial<Record<'siteId' | 'currencyCode', StructureRef>>;
};
export type StructureDraft = {
  company?: StructureRef; type?: StructureRef; site?: StructureRef; organization?: StructureRef; currency?: StructureRef;
  documentDate: string; parties: StructureParty[]; lines: StructureLine[];
} & Record<typeof headerFields[number], string>;
export type StructureEditor = {kind: 'line'; draft: StructureLine};
export const structureSteps = ['header', 'parties'] as const;
export type StructureStep = typeof structureSteps[number];
export type StructureRecovery = {
  draft: StructureDraft;
  wizard?: {step: StructureStep; original: StructureDraft};
  editor?: StructureEditor;
  initializeCustomization?: true;
};
export type StructureView = 'OPERATIONAL' | 'PUBLIC';
export type StructureOptions = 'sites' | 'sales-organizations' | 'purchasing-organizations' | 'items' | 'item-uoms' | 'currencies';
export type AddressSnapshot = {name?: string; addressLine1?: string; addressLine2?: string; postalCode?: string; city?: string; province?: string; countryCode?: string};
type PublicHeader = {documentNumber?: string; externalDocumentNumber?: string; documentDate: string; currencyCode?: string; languageCode?: string; externalReference?: string; publicNotes?: string};
type PublicParty = {role: PartyRole; legalName: string; address?: AddressSnapshot};
type PublicLine = {lineType: 'ITEM' | 'TEXT'; displayItemCode?: string; description: string; quantity: string | null; uomCode?: string; publicNotes?: string};
export type PublicStructure = {header: PublicHeader; parties: PublicParty[]; lines: PublicLine[]};
export type OperationalStructure = {
  header: Omit<PublicHeader, 'documentNumber' | 'externalDocumentNumber' | 'documentDate'> & {identity: {documentNumber?: string; externalDocumentNumber?: string}; internalNotes?: string};
  parties: {role: PartyRole; snapshot: {legalName: string; address?: AddressSnapshot}}[];
  lines: (Omit<PublicLine, 'quantity' | 'uomCode'> & {lineNumber: number; textVisibility?: 'PUBLIC' | 'INTERNAL'; itemSnapshot?: {itemCode: string; description: string}; quantity?: {quantity: string; uomCode: string; baseQuantity: string; baseUomCode: string; conversionFactor: string}; internalNotes?: string})[];
};

export function blankStructure(): StructureDraft {
  return {documentDate: localDocumentDate(), externalReference: '', externalDocumentNumber: '', languageCode: '', publicNotes: '', internalNotes: '', parties: [], lines: []};
}
export function blankStructureLine(id: string, lineType: StructureLine['lineType']): StructureLine {
  return {id, lineType, textVisibility: 'PUBLIC', quantity: '1', description: '', displayItemCode: '', publicNotes: '', internalNotes: ''};
}
export function moveStructureLine(lines: StructureLine[], index: number, direction: -1 | 1) {
  const target = index + direction;
  if (!lines[index] || !lines[target]) return lines;
  const ordered = [...lines];
  [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
  return ordered;
}
export function setStructureSite(draft: StructureDraft, site?: StructureRef): StructureDraft {
  return {...draft, site, organization: draft.type?.commercialContextType === 'PURCHASE' ? undefined : draft.organization};
}
export function validStructureQuantity(value: string) {
  return /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,8})?$/.test(value);
}
export function structureFieldMode(profile: CompanyDocumentProfile | undefined, field: CustomizableDocumentField): DocumentFieldMode {
  return profile?.customization?.fields?.[field]?.mode ?? 'OPTIONAL';
}

function withDefaultIssuer(draft: StructureDraft): StructureDraft {
  if (!draft.company?.id || !fixedPartyRoles(draft.type?.commercialContextType).includes('ISSUER') ||
      draft.parties.some(party => party.role === 'ISSUER')) return draft;
  return {...draft,parties:[{role:'ISSUER',sourceType:'COMPANY'}, ...draft.parties]};
}

export function applyStructureDefaults(draft: StructureDraft, profile: CompanyDocumentProfile, locale: string): StructureDraft {
  const next = {...draft};
  for (const field of headerFields) {
    const rule = profile.customization.fields?.[field];
    if (field === 'languageCode') {
      next.languageCode = rule?.mode === 'HIDDEN' ? '' : resolveSystemLocale(isSystemLocale(rule?.defaultValue) ? rule.defaultValue : locale);
    } else if (rule?.mode !== 'HIDDEN' && rule?.defaultValue !== undefined) next[field] = rule.defaultValue;
  }
  for (const [field, property] of [['siteId', 'site'], ['currencyCode', 'currency']] as const) {
    const rule = profile.customization.fields?.[field];
    const item = profile.customizationReferences?.[field];
    if (item && rule?.mode !== 'HIDDEN' && item.id === rule?.defaultValue) next[property] = item;
  }
  return withDefaultIssuer(next);
}

export function structureRequirements(draft: StructureDraft, profile: CompanyDocumentProfile | undefined) {
  const context = draft.type?.commercialContextType;
  const organizationField = context === 'SALES' ? 'salesOrganizationId' : context === 'PURCHASE' ? 'purchasingOrganizationId' : undefined;
  return {
    context: [
      ...(!draft.documentDate ? ['documentDate' as const] : []),
      ...(organizationField && !draft.organization?.id ? [organizationField] : []),
    ],
    fields: customizableDocumentFields.filter(field => structureFieldMode(profile, field) === 'REQUIRED' &&
      !(field === 'siteId' ? draft.site?.id : field === 'currencyCode' ? draft.currency?.id : draft[field].trim())),
    parties: effectivePartyRoles(context, profile?.customization?.requiredPartyRoles).filter(role =>
      !draft.parties.some(party => party.role === role && (party.sourceType === 'COMPANY' || !!party.partner?.id))),
  };
}

export function structureCommand(area: DocumentArea, draft: StructureDraft, view: StructureView, profile?: CompanyDocumentProfile) {
  const optional = (value: string) => value.trim() || undefined;
  const exposed = (field: CustomizableDocumentField, value?: string) => structureFieldMode(profile, field) === 'HIDDEN' ? undefined : value;
  const context = draft.type?.commercialContextType;
  const allowedRoles = effectivePartyRoles(context, profile?.customization.requiredPartyRoles);
  return {
    path: documentPath(`structure/${area}/preview`, {companyId: draft.company?.id}),
    body: {
      documentTypeId: draft.type?.id, documentDate: draft.documentDate, siteId: exposed('siteId', draft.site?.id),
      salesOrganizationId: context === 'SALES' ? draft.organization?.id : undefined,
      purchasingOrganizationId: context === 'PURCHASE' ? draft.organization?.id : undefined,
      currencyCode: exposed('currencyCode', draft.currency?.id), languageCode: exposed('languageCode', optional(draft.languageCode)),
      externalReference: exposed('externalReference', optional(draft.externalReference)), externalDocumentNumber: exposed('externalDocumentNumber', optional(draft.externalDocumentNumber)),
      publicNotes: exposed('publicNotes', optional(draft.publicNotes)), internalNotes: exposed('internalNotes', optional(draft.internalNotes)),
      parties: draft.parties.filter(party => allowedRoles.includes(party.role))
        .map(({role, sourceType, partner, address}) => sourceType === 'COMPANY' ? {role, sourceType} : {
        role, sourceType, businessPartnerId: partner?.id, sourceAddressId: address?.id,
      }),
      lines: draft.lines.map(line => line.lineType === 'TEXT' ? {
        lineType: line.lineType, textVisibility: line.textVisibility, description: optional(line.description),
      } : {
        lineType: line.lineType, itemId: line.item?.id, uomId: line.unit?.id, quantity: line.quantity.trim(),
        displayItemCode: optional(line.displayItemCode), description: optional(line.description),
        publicNotes: optional(line.publicNotes), internalNotes: optional(line.internalNotes),
      }),
      view,
    },
  };
}

const structurePrefix = (user: string) => `document-structure:v1:${encodeURIComponent(user)}:`;
export const structureKey = (user: string, tenant: string, area: DocumentArea, typeId?: string) =>
  `${structurePrefix(user)}${encodeURIComponent(tenant)}:${area}${typeId ? `:${encodeURIComponent(typeId)}` : ''}`;
export type StructureLayout = {headerWidth?: number; widgetsHeight?: number; tab?: 'lines' | 'partner'};
const layoutKey = (key: string) => `${key}:layout`;
export function readStructureLayout(storage: Pick<Storage, 'getItem'>, key: string): StructureLayout {
  try {
    const saved: StructureLayout | null = JSON.parse(storage.getItem(layoutKey(key)) ?? 'null');
    const percentage = (value: unknown) => typeof value === 'number' && value > 0 && value < 100 ? value : undefined;
    return {headerWidth:percentage(saved?.headerWidth), widgetsHeight:percentage(saved?.widgetsHeight), tab:saved?.tab === 'partner' ? 'partner' : 'lines'};
  } catch {return {};}
}
export function writeStructureLayout(storage: Pick<Storage, 'setItem'>, key: string, layout: StructureLayout) {
  try {storage.setItem(layoutKey(key), JSON.stringify(layout));} catch { /* Il layout resta utilizzabile nella scheda. */ }
}
export function resetStructureDraft(storage: Pick<Storage, 'removeItem'>, key: string) {
  try {storage.removeItem(key);storage.removeItem(layoutKey(key));} catch { /* Il recupero richiede memoria di sessione. */ }
}
type StructureStorage = Pick<Storage, 'length' | 'key' | 'removeItem'>;
function removeStructureDrafts(storage: StructureStorage, prefix: string) {
  try {
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  } catch { /* Il recupero richiede memoria di sessione. */ }
}
export function resetStructureArea(storage: StructureStorage, user: string, tenant: string, area: DocumentArea) {
  const key = structureKey(user, tenant, area);
  resetStructureDraft(storage, key);
  removeStructureDrafts(storage, `${key}:`);
}
export function clearUserStructureDrafts(storage: StructureStorage, user: string) {
  removeStructureDrafts(storage, structurePrefix(user));
}

export function structureTypeFromSearch(search: string): string {
  const values = new URLSearchParams(search).getAll('documentType');
  return values.length === 1 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(values[0]) ? values[0] : '';
}

export async function loadStructureTypes(area: DocumentArea, read: <T>(path: string) => Promise<DocumentPage<T>>) {
  // Il catalogo è di sistema; un'azienda attiva autorizzata abilita il lookup senza preselezionare l'azienda nel documento.
  const companies = await read<DocumentCompany>(documentPath('structure/companies', {page: 1, pageSize: 1}));
  const company = companies.items.find(row => row.permissions?.includes(structurePermission));
  if (!company) return {types: [], hasCompany: false};
  const types = new Map<string, StructureRef>();
  const pageSize = 100;
  for (let page = 1; page <= 100; page++) {
    const result = await read<StructureRef>(documentPath(`structure/${area}/options`, {kind: 'types', companyId: company.id, page, pageSize}));
    for (const type of result.items) types.set(type.id, type);
    if (types.size === result.total) return {types: [...types.values()], hasCompany: true};
    if (!result.items.length || page * pageSize >= result.total) break;
  }
  throw new Error('Catalogo tipologie incompleto');
}
const isRef = (x: StructureRef | undefined) => x === undefined || (x && typeof x.id === 'string' && typeof x.name === 'string');
const isParty = (x: StructureParty) => x && partyRoles.includes(x.role) && ['COMPANY', 'BUSINESS_PARTNER'].includes(x.sourceType) && isRef(x.partner) && isRef(x.address);
const isLine = (x: StructureLine) => x && ['ITEM', 'TEXT'].includes(x.lineType) && ['PUBLIC', 'INTERNAL'].includes(x.textVisibility)
  && [x.id, x.quantity, x.description, x.displayItemCode, x.publicNotes, x.internalNotes].every(field => typeof field === 'string') && isRef(x.item) && isRef(x.unit);
function recoverDraft(draft: StructureDraft | undefined, type?: StructureRef): StructureDraft | undefined {
  if (!draft || (type && draft.type?.id !== type.id) || typeof draft.documentDate !== 'string' ||
    !headerFields.every(field => typeof draft[field] === 'string') || ![draft.company, draft.type, draft.site, draft.organization, draft.currency].every(isRef) ||
    !Array.isArray(draft.lines) || !draft.lines.every(isLine) || !Array.isArray(draft.parties) || !draft.parties.every(isParty)) return;
  const {subject: _retired, ...current} = draft as StructureDraft & {subject?: string};
  if (!isSystemLocale(current.languageCode)) current.languageCode = '';
  const restored = withDefaultIssuer(type ? {...current, type} : current);
  return restored.type?.commercialContextType === 'SALES' ? {...restored,parties:completeSalesParties(restored.parties)} : restored;
}
export function readStructureDraft(storage: Pick<Storage, 'getItem'>, key: string, type?: StructureRef): StructureRecovery {
  try {
    const parsed: StructureRecovery & {step?: unknown; wizard?: {partiesOnly?: unknown}} = JSON.parse(storage.getItem(key) ?? 'null');
    const draft = recoverDraft(parsed?.draft, type), editor = parsed?.editor;
    if (draft) {
      const step = structureSteps.find(value => value === parsed.wizard?.step);
      const original = step && recoverDraft(parsed.wizard?.original, type);
      if (step === 'parties' && original?.company && parsed.wizard?.partiesOnly === true) {
        return {draft:{...original, parties:draft.parties}};
      }
      const legacyStep = structureSteps.find(value => value === parsed.step);
      const wizard = step && original ? {step, original} : legacyStep ? {step:legacyStep, original:draft} : undefined;
      return {draft, ...(wizard ? {wizard} : {}),
        ...(parsed.initializeCustomization === true ? {initializeCustomization: true as const} : {}),
        editor: editor?.kind === 'line' && isLine(editor.draft) ? editor : undefined};
    }
  } catch { /* Una bozza non leggibile non impedisce di aprire il documento. */ }
  const draft = {...blankStructure(), type};
  return {draft, wizard:{step:'header', original:draft}};
}
