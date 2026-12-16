"use client";

import {Children, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode} from 'react';
import {ArrowDown, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Eye, FileText, Info, List, MapPin, Pencil, Plus, Trash2} from 'lucide-react';
import {useLocale, useTranslations} from 'next-intl';
import {partnerSearchParams, type PartnerSearchOptions} from '@/components/business-partner-search';
import {DocumentLanguageSelect} from '@/components/document-language-select';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Item, ItemActions, ItemContent, ItemDescription, ItemTitle} from '@/components/ui/item';
import {Label} from '@/components/ui/label';
import {ResizableHandle, ResizablePanel, ResizablePanelGroup} from '@/components/ui/resizable';
import {ScrollArea} from '@/components/ui/scroll-area';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Separator} from '@/components/ui/separator';
import {ServerSearch} from '@/components/ui/server-search';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {Textarea} from '@/components/ui/textarea';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';
import {api, ApiError} from '@/lib/api';
import {documentPath, type DocumentCompany, type DocumentPage, type DocumentScope} from '@/lib/documents';
import {systemLocaleLabel} from '@/lib/locales';
import {can, type DocumentArea, type Session} from '@/lib/model';
import {
  applyStructureDefaults, blankStructure, blankStructureLine, completeSalesParties, effectivePartyRoles, headerFields, loadStructureTypes, mainPartyRoles, moveStructureLine, readStructureDraft, readStructureLayout,
  setStructureSite, structureCommand, structureFieldMode, structureKey, structureLimits, structurePermission, structureRequirements, structureSteps, validStructureQuantity,
  writeStructureLayout, type StructureLayout,
  type AddressSnapshot, type CompanyDocumentProfile, type CustomizableDocumentField, type OperationalStructure, type PartyRole, type PublicStructure, type StructureDraft,
  type StructureEditor, type StructureLine, type StructureOptions, type StructureParty, type StructureRecovery, type StructureRef, type StructureStep, type StructureView,
} from '@/lib/document-structure';

type LookupKind = StructureOptions | 'companies';
type LookupContext = {scope: DocumentScope; area: DocumentArea; companyId?: string; documentTypeId?: string; siteId?: string; itemId?: string};
type Result = {view: 'OPERATIONAL'; data: OperationalStructure} | {view: 'PUBLIC'; data: PublicStructure};
type PartyDetails = {legalName: string; code?: string; vatNumber?: string; taxCode?: string; address?: AddressSnapshot; email?: string; phone?: string};
const partyLabelKey = (role: PartyRole, area: DocumentArea) => role === 'SOLD_TO' && area === 'sales' ? 'salesCustomer' : role;
const partnerTabsId = 'document-partner-tabs';
const refId = (item: StructureRef) => item.id;
const refLabel = (item: StructureRef) => [item.code && item.code !== item.name ? item.code : '', item.name].filter(Boolean).join(' · ');
const hasCompanyGrant = (company: DocumentCompany) => company.permissions?.includes(structurePermission);
const companyPath = (q: string, page: number, pageSize: number) => documentPath('structure/companies', {q, page, pageSize});

function partyDetailsPath(party: StructureParty, context: LookupContext, documentDate: string, siteId?: string) {
  if (!context.companyId || !context.documentTypeId || !documentDate) return;
  const partner = party.sourceType === 'BUSINESS_PARTNER' ? party.partner : undefined;
  if (party.sourceType === 'BUSINESS_PARTNER' && !partner) return;
  return context.scope(documentPath(`structure/${context.area}/party-summary`, {
    companyId:context.companyId, documentTypeId:context.documentTypeId, documentDate,
    siteId:partner ? undefined : siteId, businessPartnerId:partner?.id, sourceAddressId:partner ? party.address?.id : undefined,
  }));
}

type StructureWorkspaceProps = {
  area: DocumentArea; session: Session; tenant: string; scope: DocumentScope; onError: (reason: unknown) => string;
};

type TypeCatalog = Awaited<ReturnType<typeof loadStructureTypes>>;

export function useDocumentTypeCatalog(area: DocumentArea | undefined, scope: DocumentScope, contextKey: string, onError: StructureWorkspaceProps['onError']) {
  const s = useTranslations('documentStructure'), d = useTranslations('documents');
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(()=>({area, scope, contextKey, attempt}), [area, scope, contextKey, attempt]);
  const [response, setResponse] = useState<{request: typeof request; catalog?: TypeCatalog; error?: string}>();
  useEffect(() => {
    if (!request.area) return;
    const controller = new AbortController();
    loadStructureTypes(request.area, path => api(request.scope(path), 'GET', undefined, {signal: controller.signal}))
      .then(catalog => {if (!controller.signal.aborted) setResponse({request, catalog});})
      .catch(reason => {
        if (controller.signal.aborted) return;
        const denied = reason instanceof ApiError && (reason.status === 401 || reason.status === 403);
        setResponse({request, error:denied ? onError(reason) : s('lookupError')});
      });
    return () => controller.abort();
  }, [request, s, onError]);
  const current = response?.request === request ? response : undefined;
  return {catalog:current?.catalog, error:current?.error, retry:()=>setAttempt(n=>n+1),
    typeLabel:(type: StructureRef) => type.code && d.has(type.code) ? d(type.code) : type.name};
}

export function DocumentTypePicker({catalog, error, retry, typeLabel, onSelect}: ReturnType<typeof useDocumentTypeCatalog> & {onSelect: (id: string) => void}) {
  const t = useTranslations('app'), s = useTranslations('documentStructure'), d = useTranslations('documents');
  if (error) return <Alert variant="destructive"><AlertDescription>{error} <Button type="button" size="sm" variant="outline" onClick={retry}>{d('retry')}</Button></AlertDescription></Alert>;
  if (!catalog) return <p role="status">{t('loading')}</p>;
  if (!catalog.hasCompany) return <p role="status">{s('noPreviewCompanies')}</p>;
  return <section aria-labelledby="document-type-title" className="grid gap-3">
    <h2 id="document-type-title" className="text-base font-semibold">{s('selectDocumentType')}</h2>
    {catalog.types.length === 0 ? <p role="status">{s('noDocumentTypes')}</p> :
      <div data-document-type-list className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {catalog.types.map(type => <button key={type.id} type="button" className="min-w-0 rounded-xl border bg-card p-5 text-left hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onSelect(type.id)}>
          <FileText aria-hidden="true" className="mb-3 size-7 text-primary"/><span className="break-words font-semibold">{typeLabel(type)}</span>
        </button>)}
      </div>}
  </section>;
}

function Lookup({kind, context, label, value, onChange, required, disabled}: {
  kind: LookupKind; context: LookupContext; label: string; value?: StructureRef; onChange: (choice?: StructureRef) => void; required?: boolean; disabled?: boolean;
}) {
  const t = useTranslations('app'), s = useTranslations('documentStructure'), d = useTranslations('documents');
  const [search, setSearch] = useState(''), [page, setPage] = useState(1);
  const {scope, area, companyId, documentTypeId, siteId, itemId} = context;
  const load = useCallback(async ({search: q, page, pageSize, signal}: {search: string; page: number; pageSize: number; signal: AbortSignal}) => {
    const path = kind === 'companies' ? companyPath(q, page, pageSize) : documentPath(`structure/${area}/options`, {kind, companyId, q, page, pageSize, documentTypeId, siteId, itemId});
    const data = await api<DocumentPage<StructureRef>>(scope(path), 'GET', undefined, {signal});
    return {...data, page, pageSize};
  }, [scope, area, kind, companyId, documentTypeId, siteId, itemId]);
  return <ServerSearch id={`structure-${kind}`} label={label} labels={{placeholder:d('selectOption'),loading:t('loading'),empty:t('empty'),error:s('lookupError'),retry:d('retry'),previous:t('previous'),next:t('next'),page:t('page'),of:t('of')}}
    search={search} page={page} load={load} minSearchLength={kind === 'items' ? 2 : 0} required={required}
    disabled={disabled || kind !== 'companies' && !companyId} getId={refId} getLabel={refLabel} value={value?.id} selectedLabel={value && refLabel(value)} clearLabel={d('clear')}
    isDisabled={kind === 'companies' ? item => !hasCompanyGrant(item as DocumentCompany) : undefined}
    onSearchChange={text => {setSearch(text);setPage(1);}} onPageChange={setPage} onSelect={item => {setSearch('');setPage(1);onChange(item);}}
    onClear={() => {setSearch('');setPage(1);onChange();}}/>;
}

type PartyChoice = {company: StructureRef} | {partner: StructureRef};
const partyChoiceId = (choice: PartyChoice) => 'company' in choice ? `company:${choice.company.id}` : choice.partner.id;
type PartyAddressRow = {fieldId: string; role: PartyRole; slot: number; partner: StructureRef};
type PartyAddressTarget = PartyAddressRow & {companyId: string; auto: boolean; page: number};
const partyAddressPageSize = 25;

function PartyLookup({id, context, label, company, value, required, disabled, onChange}: {
  id: string; context: LookupContext; label: string; company?: StructureRef; value?: PartyChoice;
  required: boolean; disabled: boolean; onChange: (choice?: PartyChoice) => void;
}) {
  const t = useTranslations('app'), s = useTranslations('documentStructure'), d = useTranslations('documents');
  const [search, setSearch] = useState(''), [page, setPage] = useState(1);
  const {scope, area, companyId, documentTypeId} = context;
  const loadPartners = useCallback(async (query: Record<string, string>, page: number, pageSize: number, signal: AbortSignal) => {
    const path = documentPath(`structure/${area}/options`, {...query, kind:'business-partners', companyId, documentTypeId, page, pageSize});
    const data = await api<DocumentPage<StructureRef>>(scope(path), 'GET', undefined, {signal});
    return {...data, items:data.items.map(partner=>({partner})), page, pageSize};
  }, [scope, area, companyId, documentTypeId]);
  const load = useCallback(async ({search: q, page, pageSize, signal}: {search: string; page: number; pageSize: number; signal: AbortSignal}) => {
    return loadPartners({q}, page, pageSize, signal);
  }, [loadPartners]);
  const loadAdvanced = useCallback<PartnerSearchOptions<PartyChoice>['load']>(({criteria, page, pageSize, signal}) =>
    loadPartners(partnerSearchParams(criteria), page, pageSize, signal), [loadPartners]);
  const companyLabel = (ref: StructureRef) => `${s('COMPANY')} · ${ref.name}`;
  const getLabel = (choice: PartyChoice) => 'company' in choice ? companyLabel(choice.company) : refLabel(choice.partner);
  const suggestion = company && companyLabel(company).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) ? {company} : undefined;
  const reset = (query: string) => {setSearch(query);setPage(1);};
  return <ServerSearch<PartyChoice> id={id} label={label} compact required={required} showRequiredIndicator={false} disabled={disabled || !companyId} suggestion={suggestion}
    labels={{placeholder:s('searchParty'),loading:t('loading'),empty:t('empty'),error:s('lookupError'),retry:d('retry'),previous:t('previous'),next:t('next'),page:t('page'),of:t('of')}}
    search={search} page={page} load={load} advanced={{load:loadAdvanced, profile:'geography', context:label, scope, geographyResource:'document-partner-search'}} getId={partyChoiceId} getLabel={getLabel}
    value={value && partyChoiceId(value)} selectedLabel={value && getLabel(value)} clearLabel={d('clear')}
    onSearchChange={reset} onPageChange={setPage} onSelect={choice=>{reset('');onChange(choice);}} onClear={()=>onChange()}/>;
}

function TextField({id, label, value, onChange, multiline, required, type, maxLength, decimal, disabled, help}: {
  id: string; label: string; value: string; onChange: (value: string) => void; multiline?: boolean; required?: boolean; type?: string; maxLength?: number; decimal?: boolean; disabled?: boolean; help?: ReactNode;
}) {
  const fieldLabel = <Label htmlFor={`structure-${id}`} required={required}>{label}</Label>;
  return <div className="grid min-w-0 gap-1">
    {help ? <div className="flex min-w-0 items-center gap-1">{fieldLabel}{help}</div> : fieldLabel}
    {multiline ? <Textarea className="min-h-16" id={`structure-${id}`} maxLength={maxLength} value={value} required={required} disabled={disabled} onChange={event => onChange(event.target.value)}/> :
      <Input className={`h-8 ${decimal ? 'text-right tabular-nums' : ''}`} id={`structure-${id}`} maxLength={maxLength} value={value} required={required} disabled={disabled} type={type} inputMode={decimal ? 'decimal' : undefined} onChange={event => onChange(event.target.value)}/>}
  </div>;
}

function Choice({id, label, value, choices, onChange}: {id:string; label:string; value:string; choices:readonly string[]; onChange:(value:string)=>void}) {
  const s = useTranslations('documentStructure');
  return <div className="grid min-w-0 gap-1"><Label htmlFor={`structure-${id}`} required>{label}</Label>
    <Select value={value} onValueChange={onChange} required><SelectTrigger className="w-full" id={`structure-${id}`}><SelectValue/></SelectTrigger>
      <SelectContent>{choices.map(choice => <SelectItem key={choice} value={choice}>{s(choice)}</SelectItem>)}</SelectContent>
    </Select></div>;
}

function IconAction({label, children, onClick, disabled}: {label:string; children:ReactNode; onClick:()=>void; disabled?:boolean}) {
  return <Button type="button" variant="ghost" size="icon-sm" className="size-7" title={label} aria-label={label} onClick={onClick} disabled={disabled}>{children}</Button>;
}


const documentSplitMedia = '(min-width: 64rem)';
const widgetsMinHeight = '4rem';
function subscribeDocumentSplit(onChange: () => void) {
  const media = window.matchMedia(documentSplitMedia);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export function DocumentStructureWorkspace({area, session, tenant, scope, onError, documentType}: StructureWorkspaceProps & {
  documentType: StructureRef;
}) {
  const s = useTranslations('documentStructure'), t = useTranslations('app'), d = useTranslations('documents');
  const locale = useLocale();
  const key = structureKey(session.id, tenant, area, documentType.id);
  const [recovery, setRecovery] = useState<StructureRecovery>();
  const [verifiedCompany, setVerifiedCompany] = useState<string>();
  const [result, setResult] = useState<Result>();
  const [view, setView] = useState<StructureView>('OPERATIONAL');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const [companyCheck, setCompanyCheck] = useState(0), [companyError, setCompanyError] = useState('');
  const [loadedProfile, setLoadedProfile] = useState<{companyId: string; profile: CompanyDocumentProfile}>();
  const [profileError, setProfileError] = useState('');
  const [addressTarget, setAddressTarget] = useState<PartyAddressTarget>();
  const [addressResponse, setAddressResponse] = useState<{target: PartyAddressTarget; data?: DocumentPage<StructureRef>}>();
  const draft = recovery?.draft, editor = recovery?.editor, wizard = recovery?.wizard;
  const isPublic = view === 'PUBLIC';
  const allowed = !!tenant && can(session, 'document-structure', 'preview');
  const companyId = draft?.company?.id;
  const companyName = draft?.company?.name;
  const companyVerified = !!companyId && companyId === verifiedCompany;
  const profile = loadedProfile?.companyId === companyId ? loadedProfile?.profile : undefined;
  const companyReady = companyVerified && !!profile && !recovery?.initializeCustomization;
  const missing = draft && structureRequirements(draft, profile);
  const headerReady = companyReady && !!missing && !missing.context.length && !missing.fields.length;
  const activeAddress = companyReady && addressTarget?.companyId === companyId ? addressTarget : undefined;
  const addressResult = activeAddress && addressResponse?.target === activeAddress ? addressResponse : undefined;
  const addressDialogOpen = !!activeAddress && (!activeAddress.auto || !!addressResult && (!addressResult.data || addressResult.data.total > 1));
  const rolesReady = companyReady && !!missing && !missing.parties.length && !activeAddress;
  const partiesReady = headerReady && rolesReady;
  const step = headerReady ? wizard?.step ?? 'header' : 'header';
  const stepIndicator = useRef<HTMLLIElement>(null);
  const wizardHeading = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  const desktop = useSyncExternalStore(subscribeDocumentSplit, () => window.matchMedia(documentSplitMedia).matches, () => false);
  const layout = useRef<StructureLayout>({});
  const [activeTab, setActiveTab] = useState<'lines' | 'partner'>('lines');
  const partnerTab = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (focusStep.current) {
      focusStep.current = false;
      stepIndicator.current?.focus();
    }
  }, [step]);

  useEffect(() => {
    if (!activeAddress) return;
    const controller = new AbortController();
    const path = documentPath(`structure/${area}/options`, {kind:'partner-addresses', companyId:activeAddress.companyId,
      businessPartnerId:activeAddress.partner.id, page:activeAddress.page, pageSize:partyAddressPageSize});
    void api<DocumentPage<StructureRef>>(scope(path), 'GET', undefined, {signal:controller.signal}).then(data => {
      if (!controller.signal.aborted) setAddressResponse({target:activeAddress, data});
    }).catch(() => {
      if (!controller.signal.aborted) setAddressResponse({target:activeAddress});
    });
    return () => controller.abort();
  }, [activeAddress, area, scope]);

  useEffect(() => {
    if (activeAddress?.auto && addressResult?.data && addressResult.data.total <= 1)
      selectPartyAddress(addressResult.data.items[0]);
  });

  useEffect(() => {
    if (!allowed) return;
    layout.current = readStructureLayout(sessionStorage, key);
    setActiveTab(layout.current.tab ?? 'lines');
    setRecovery(readStructureDraft(sessionStorage, key, documentType));
    return () => {request.current?.abort();};
  }, [key, allowed, documentType]);
  useEffect(() => {
    if (!allowed || !companyId || companyVerified) return;
    const controller = new AbortController();
    setCompanyError('');
    void (async () => {
      try {
        const pageSize = 25;
        for (let page = 1; !controller.signal.aborted; page++) {
          const response = await api<DocumentPage<DocumentCompany>>(scope(companyPath(companyName?.slice(0, 150) ?? '', page, pageSize)), 'GET', undefined, {signal: controller.signal});
          if (controller.signal.aborted) return;
          if (response.items.some(row => row.id === companyId && hasCompanyGrant(row))) {setVerifiedCompany(companyId);return;}
          if (page * pageSize >= response.total || !response.items.length) {setCompanyError(s('companyUnavailable'));return;}
        }
      } catch {
        if (!controller.signal.aborted) setCompanyError(s('lookupError'));
      }
    })();
    return () => controller.abort();
  }, [allowed, companyId, companyName, companyVerified, scope, companyCheck, s]);

  useEffect(() => {
    if (!allowed || !companyVerified || !companyId) return;
    const controller = new AbortController();
    setProfileError('');
    const path = documentPath(`structure/${area}/profile`, {companyId, documentTypeId:documentType.id});
    void api<CompanyDocumentProfile>(scope(path), 'GET', undefined, {signal:controller.signal})
      .then(profile => {if (!controller.signal.aborted) setLoadedProfile({companyId, profile});})
      .catch(reason => {
        if (!controller.signal.aborted) setProfileError(reason instanceof ApiError && reason.status === 401 ? onError(reason) : s('profileUnavailable'));
      });
    return () => controller.abort();
  }, [allowed, area, companyVerified, companyId, documentType.id, scope, companyCheck, s, onError]);

  useEffect(() => {
    if (!allowed || !companyVerified || !recovery?.initializeCustomization || !profile) return;
    const next = {...recovery, draft:applyStructureDefaults(recovery.draft, profile, locale), initializeCustomization:undefined};
    setRecovery(next);
    try {sessionStorage.setItem(key, JSON.stringify(next));} catch { /* La bozza resta utilizzabile nella scheda. */ }
  }, [allowed, companyVerified, recovery, profile, key, locale]);

  function update(next: StructureRecovery) {
    setRecovery(next);
    try {sessionStorage.setItem(key, JSON.stringify(next));} catch { /* La bozza resta utilizzabile nella scheda. */ }
  }
  function invalidate() {
    request.current?.abort(); request.current = null;
    setResult(undefined); setBusy(false); setError('');
  }
  function change(next: StructureDraft) {
    invalidate();
    update({draft:next, wizard});
  }
  function edit(next?: StructureEditor) {
    if (draft) update({draft, wizard, editor:next});
  }
  function goTo(next: StructureStep) {
    if (!draft || !wizard || next === 'parties' && !headerReady) return;
    focusStep.current = true;
    setAddressTarget(undefined);
    update({draft, wizard:{...wizard, step:next}});
  }
  function closeWizard(apply: boolean) {
    if (!draft || !wizard || apply && !partiesReady) return;
    setAddressTarget(undefined);
    invalidate();
    update({draft:apply ? draft : wizard.original});
  }
  function chooseCompany(choice?: StructureRef) {
    if (!choice || !hasCompanyGrant(choice as DocumentCompany)) return;
    setCompanyError(''); setVerifiedCompany(choice.id);
    if (choice.id !== companyId) {
      setAddressTarget(undefined);
      invalidate();
      setLoadedProfile(undefined); setProfileError('');
      update({draft:{...blankStructure(), type:documentType, company:choice}, wizard:wizard && {...wizard,step:'header'}, initializeCustomization:true});
    }
  }
  function operationalView() {
    if (!isPublic) return;
    invalidate(); setView('OPERATIONAL');
  }
  function rememberLayout(change: StructureLayout) {
    layout.current = {...layout.current, ...change};
    writeStructureLayout(sessionStorage, key, layout.current);
  }
  function selectTab(tab: 'lines' | 'partner') {
    setActiveTab(tab);
    rememberLayout({tab});
  }
  async function preview(nextView: StructureView) {
    if (!allowed || wizard || !partiesReady || !draft?.type || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    selectTab('lines'); setView(nextView); setResult(undefined); setError(''); setBusy(true);
    const command = structureCommand(area, draft, nextView, profile);
    try {
      const fresh = await api<Session>('/session', 'GET', undefined, {signal: controller.signal});
      if (controller.signal.aborted) return;
      if (fresh.id !== session.id || fresh.isSuperAdmin !== session.isSuperAdmin || fresh.mustChangePassword ||
          (!fresh.isSuperAdmin && fresh.tenantId !== tenant) || !can(fresh, 'document-structure', 'preview')) {
        throw new ApiError('forbidden',403);
      }
      if (nextView === 'PUBLIC') {
        const data = await api<PublicStructure>(scope(command.path), 'POST', command.body, {signal: controller.signal});
        if (!controller.signal.aborted) setResult({view:nextView,data});
      } else {
        const data = await api<OperationalStructure>(scope(command.path), 'POST', command.body, {signal: controller.signal});
        if (!controller.signal.aborted) setResult({view:nextView,data});
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        const detail = reason instanceof ApiError && reason.status === 400 ? reason.field : undefined;
        const row = detail && /^(lines|parties)\[(\d+)\](?:\.(.+))?$/.exec(detail);
        const field = row ? row[3] : detail;
        const labels: Record<string,string> = {companyId:d('companyId'), documentTypeId:d('documentTypeId'), documentDate:d('documentDate'), siteId:d('siteId'), salesOrganizationId:d('salesOrganizationId'), purchasingOrganizationId:d('purchasingOrganizationId'), itemId:s('item'), uomId:s('uom'), businessPartnerId:s('BUSINESS_PARTNER'), sourceAddressId:s('address'), currencyCode:s('currency')};
        const role = field?.startsWith('requiredPartyRoles.') ? field.split('.')[1] : undefined;
        const name = role && s.has(role) ? s(partyLabelKey(role as PartyRole, area)) : field ? labels[field] ?? (s.has(field) ? s(field) : '') : '';
        const message = reason instanceof ApiError && s.has(reason.code) ? s(reason.code) : reason instanceof ApiError && d.has(reason.code) ? d(reason.code) : onError(reason);
        setError(row ? s(row[1] === 'lines' ? 'lineError' : 'partyError', {number:(Number(row[2])+1)*(row[1] === 'lines' ? 10 : 1), message:name ? `${name} — ${message}` : message}) : name ? `${name} — ${message}` : message);
      }
    } finally {
      if (request.current === controller) {request.current = null;setBusy(false);}
    }
  }

  if (!allowed) return null;
  if (!draft || !missing) return <p role="status">{t('loading')}</p>;
  const context = draft.type?.commercialContextType;
  const requiredRoles = effectivePartyRoles(context, profile?.customization.requiredPartyRoles);
  const mainRoles = mainPartyRoles(context);
  const otherRoles = requiredRoles.filter(role => !mainRoles.includes(role));
  const organizationField = context === 'SALES' ? 'salesOrganizationId' : context === 'PURCHASE' ? 'purchasingOrganizationId' : undefined;
  const visible = (field: CustomizableDocumentField) => structureFieldMode(profile, field) !== 'HIDDEN';
  const required = (field: CustomizableDocumentField) => structureFieldMode(profile, field) === 'REQUIRED';
  const fieldLabel = (field: CustomizableDocumentField) => field === 'siteId' ? d('siteId') : field === 'currencyCode' ? s('currency') : s(field);
  const configurableDetails = (['currencyCode', ...headerFields] as const).filter(visible);
  const companyLookupContext = {scope, area, companyId:companyReady ? companyId : undefined};
  const typedContext = {...companyLookupContext, documentTypeId:draft.type?.id};
  const operational = result?.view === 'OPERATIONAL' ? result.data : undefined;
  const customer = result?.view === 'PUBLIC' ? result.data : undefined;
  const workspaceReady = !wizard && companyReady;
  const canPreview = !wizard && partiesReady;
  const canAddLine = !wizard && workspaceReady && draft.lines.length < structureLimits.lines;
  const startLine = (lineType: StructureLine['lineType']) => edit({kind:'line', draft:blankStructureLine(crypto.randomUUID(), lineType)});
  const showError = companyError || profileError || error;
  const rows = isPublic ? customer?.lines.length : workspaceReady ? draft.lines.length : undefined;
  const currency = isPublic ? customer?.header.currencyCode : workspaceReady && visible('currencyCode') ? operational?.header.currencyCode ?? draft.currency?.id : undefined;
  const stepLabels = {header:s('wizardHeader'), parties:s('partnerRoles')};
  const currentStep = structureSteps.indexOf(step);
  function detail(field: CustomizableDocumentField) {
    if (field === 'siteId') return <Lookup key={field} kind="sites" context={companyLookupContext} label={fieldLabel(field)} required={required(field)} disabled={!companyReady} value={draft?.site} onChange={site=>draft && change(setStructureSite(draft,site))}/>;
    if (field === 'currencyCode') return <Lookup key={field} kind="currencies" context={companyLookupContext} label={fieldLabel(field)} required={required(field)} disabled={!companyReady} value={draft?.currency} onChange={currency=>draft && change({...draft,currency})}/>;
    if (field === 'languageCode') return <DocumentLanguageSelect key={field} id="structure-header-languageCode" label={fieldLabel(field)}
      required={required(field)} disabled={!companyReady} emptyLabel={required(field) || !companyReady ? d('selectOption') : s('noLanguage')} value={draft?.languageCode}
      onChange={languageCode=>draft && change({...draft,languageCode})}/>;
    const label = fieldLabel(field);
    const help = field === 'externalReference' || field === 'externalDocumentNumber'
      ? <DocumentInfo label={s('fieldHelp',{field:label})} description={s(`${field}Help`)}/>
      : undefined;
    return <TextField key={field} id={`header-${field}`} label={label} help={help} required={required(field)} disabled={!companyReady} value={draft?.[field] ?? ''}
      multiline={field.endsWith('Notes')} maxLength={field === 'externalDocumentNumber' ? 100 : field === 'externalReference' ? 255 : 16000}
      onChange={value=>draft && change({...draft,[field]:value})}/>;
  }

  const alert = showError && <Alert variant="destructive"><AlertDescription>{showError}{(companyError || profileError) && <Button type="button" size="sm" variant="outline" onClick={()=>setCompanyCheck(n=>n+1)}>{d('retry')}</Button>}</AlertDescription></Alert>;
  const headerForm = (inWizard: boolean) => {
    const fields = inWizard ? 'grid min-w-0 items-start gap-x-4 gap-y-3 sm:grid-cols-2' : 'grid min-w-0 gap-2';
    const mainControls = [
      <Lookup key="company" kind="companies" context={{scope,area}} label={d('companyId')} required value={draft.company} onChange={chooseCompany}/>,
      (inWizard || companyReady) && organizationField && <Lookup key={`${draft.type?.id}:${draft.site?.id ?? ''}`} kind={context === 'SALES' ? 'sales-organizations' : 'purchasing-organizations'}
        context={{...typedContext,siteId:context === 'PURCHASE' && visible('siteId') ? draft.site?.id : undefined}} label={d(organizationField)} required disabled={!companyReady} value={draft.organization} onChange={organization=>change({...draft,organization})}/>,
      (inWizard || companyReady) && visible('siteId') && detail('siteId'),
      (inWizard || companyReady) && <TextField key="date" id="date" label={d('documentDate')} value={draft.documentDate} type="date" required disabled={!companyReady} onChange={documentDate => change({...draft,documentDate})}/>,
    ];
    const renderFields = (controls: ReactNode) => inWizard ? controls : Children.map(controls, control => control &&
      <Item size="sm" className="min-w-0 border-0 px-0 py-1.5"><ItemContent className="min-w-0">{control}</ItemContent></Item>);
    return <div className="grid min-w-0 gap-2">
        {inWizard && alert}
        <div className={fields}>
          {renderFields(mainControls)}
        </div>
        {(inWizard || companyReady) && configurableDetails.length > 0 && <div className="mt-1 grid min-w-0 gap-3">
          <Separator data-document-header-separator/>
          <TooltipProvider><div className={fields}>{renderFields(configurableDetails.map(detail))}</div></TooltipProvider>
        </div>}
        {companyId && !companyReady && !companyError && !profileError && <p role="status" className="text-sm text-muted-foreground">{t('loading')}</p>}
      </div>;
  };
  function confirmEditor() {
    if (!editor || !draft || !companyReady) return;
    const lines = [...draft.lines], index = lines.findIndex(line=>line.id===editor.draft.id);
    lines[index < 0 ? lines.length : index] = editor.draft;
    change({...draft,lines});
  }
  function replaceParty(index: number, party?: StructureParty) {
    if (!draft) return;
    const parties = [...draft.parties];
    if (index >= 0) {
      if (party) parties[index] = party;
      else parties.splice(index, 1);
    } else if (party && parties.length < structureLimits.parties) parties.push(party);
    else return;
    change({...draft,parties:context === 'SALES' ? completeSalesParties(parties) : parties});
  }
  function selectPartyAddress(address?: StructureRef) {
    if (!activeAddress || !draft) return;
    const index = draft.parties.map((party,index)=>({party,index})).filter(({party})=>party.role === activeAddress.role)[activeAddress.slot]?.index;
    const party = index === undefined ? undefined : draft.parties[index];
    if (index !== undefined && party?.sourceType === 'BUSINESS_PARTNER' && party.partner?.id === activeAddress.partner.id)
      replaceParty(index, {...party,address,inherited:undefined});
    setAddressTarget(undefined);
  }
  const roleTable = (id: string, title: string, roles: readonly PartyRole[]) =>
    <PartyRoleTable id={id} title={title} roles={roles} parties={draft.parties} company={draft.company} context={typedContext}
      documentDate={draft.documentDate} siteId={visible('siteId') ? draft.site?.id : undefined} onChange={replaceParty}
      onAddresses={(row,auto)=>{if (companyId) setAddressTarget({...row,companyId,auto,page:1});}}
      loadingAddress={activeAddress?.auto ? activeAddress.fieldId : undefined} busy={!!activeAddress}/>;
  const partyEditor = (id: string, inWizard = false) => <div className="grid min-w-0 gap-4">
    {inWizard ? <>
      {mainRoles.length > 0 && roleTable(id,s('partnerRoles'),mainRoles)}
      {otherRoles.length > 0 && <details data-partner-roles-accordion className="group w-full min-w-0 rounded-md border">
        <summary className="flex w-full cursor-pointer list-none items-center justify-between gap-2 rounded-md px-3 py-2.5 text-sm font-semibold hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">{s('otherPartnerRoles')}
          <ChevronDown aria-hidden="true" size={16} className="shrink-0 transition-transform group-open:rotate-180"/>
        </summary>
        <div className="min-w-0 px-3 pb-3">{roleTable(id,s('otherPartnerRoles'),otherRoles)}</div>
      </details>}
    </> : requiredRoles.length > 0 && roleTable(id,s('partnerTab'),[...mainRoles,...otherRoles])}
    {!requiredRoles.length && <p className="text-sm text-muted-foreground">{s('noParties')}</p>}
    {activeAddress && addressDialogOpen && <PartyAddressDialog target={activeAddress} result={addressResult?.data}
      failed={!!addressResult && !addressResult.data} onPage={page=>setAddressTarget({...activeAddress,page,auto:false})}
      onRetry={()=>setAddressTarget({...activeAddress})}
      selectedId={draft.parties.filter(party=>party.role === activeAddress.role)[activeAddress.slot]?.address?.id}
      onClose={()=>setAddressTarget(undefined)} onSelect={selectPartyAddress}/>}
  </div>;
  const headerPane = <ScrollArea className="min-h-0 min-w-0 overflow-hidden lg:h-full" viewportClassName="h-auto [&>div]:block! lg:h-full lg:pr-2.5">
    <section data-document-header aria-label={s('header')} className="min-w-0">
      {isPublic ? customer && <Summary values={[
        [s('documentNumber'),customer.header.documentNumber], [s('externalDocumentNumber'),customer.header.externalDocumentNumber],
        [d('documentDate'),customer.header.documentDate], [s('externalReference'),customer.header.externalReference],
        [s('languageCode'),systemLocaleLabel(customer.header.languageCode)], [s('publicNotes'),customer.header.publicNotes],
      ]}/> : wizard ? <Summary values={[[d('companyId'),wizard.original.company?.name]]}/> : headerForm(false)}
    </section>
  </ScrollArea>;
  const widgetRole = context === 'SALES' ? 'SOLD_TO' : context === 'PURCHASE' ? 'SUPPLIER' : undefined;
  const widgetParty = widgetRole && workspaceReady && !isPublic ? draft.parties.find(party=>party.role === widgetRole) : undefined;
  const widgetRef = widgetParty?.sourceType === 'COMPANY' ? draft.company : widgetParty?.partner;
  const widgetPath = widgetParty && widgetRef && !(activeAddress?.auto && activeAddress.role === widgetRole && activeAddress.slot === 0)
    ? partyDetailsPath(widgetParty, typedContext, draft.documentDate, visible('siteId') ? draft.site?.id : undefined) : undefined;
  const widgetLabel = widgetRole && s(partyLabelKey(widgetRole, area));
  const widgetsPane = <div data-structure-widgets className="h-full min-w-0">
    {!wizard && !isPublic && widgetLabel && <ScrollArea className="lg:h-full" viewportClassName="[&>div]:block!">
      <div className="p-1">
        <PartyOverview key={widgetPath ?? widgetRef?.id} path={widgetPath} name={widgetRef?.name ?? '—'} code={widgetRef?.code ?? undefined}
          widget={{label:widgetLabel, actionLabel:s('openPartnerTab',{role:widgetLabel}), disabled:!!activeAddress, onOpen:()=>{
            if (activeAddress) return;
            selectTab('partner');
            partnerTab.current?.focus();
          }}}/>
      </div>
    </ScrollArea>}
  </div>;
  const linesPane = <Tabs value={activeTab} onValueChange={tab=>{if (!activeAddress) selectTab(tab === 'partner' ? 'partner' : 'lines');}}
    className="h-full min-w-0 gap-0 rounded-lg border bg-card">
    <div id={partnerTabsId} className="shrink-0 border-b px-3 pt-1">
      <TabsList variant="line" aria-label={s('documentSections')}>
        <TabsTrigger value="lines">{s('linesTab')}</TabsTrigger>
        <TabsTrigger ref={partnerTab} value="partner">{s('partnerTab')}</TabsTrigger>
      </TabsList>
    </div>
    <TabsContent value="lines" className="min-h-0 min-w-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      <ScrollArea className="h-full overflow-hidden" viewportClassName="[&>div]:block!">
        {!isPublic && <div className="flex flex-wrap justify-end gap-1 border-b bg-card px-3 py-2">
          <Button type="button" variant="outline" size="sm" disabled={!canAddLine} onClick={()=>startLine('ITEM')}><Plus size={15}/>{s('addItem')}</Button>
          <Button type="button" variant="outline" size="sm" disabled={!canAddLine} onClick={()=>startLine('TEXT')}><FileText size={15}/>{s('addText')}</Button>
        </div>}
        {isPublic ? customer && <Lines locale={locale} customer={customer}/> : <Lines locale={locale} draft={workspaceReady ? draft : undefined} preview={operational}
          onEdit={line=>edit({kind:'line',draft:line})} onRemove={index=>change({...draft,lines:draft.lines.filter((_,i)=>i!==index)})}
          onMove={(index, direction)=>change({...draft,lines:moveStructureLine(draft.lines,index,direction)})}/>}
      </ScrollArea>
    </TabsContent>
    <TabsContent value="partner" className="min-h-0 min-w-0 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      <ScrollArea className="h-full overflow-hidden" viewportClassName="[&>div]:block!">
        {isPublic ? customer && <PartySummary area={area} parties={customer.parties}/> : workspaceReady ?
          <div className="p-2 sm:p-3">{partyEditor('workspace-party')}</div> : <PartySummary area={area} parties={[]}/>}
      </ScrollArea>
    </TabsContent>
  </Tabs>;
  const headerWidth = layout.current.headerWidth ?? 17;
  const widgetsHeight = layout.current.widgetsHeight;
  return <div data-document-structure className="flex min-w-0 flex-1 flex-col gap-2">
    {!wizard && alert}
    <div data-structure-layout className={desktop ? 'min-w-0 h-[clamp(24rem,calc(100dvh_-_13rem),68rem)]' : 'grid min-w-0 gap-2'}>
      {desktop ? <ResizablePanelGroup orientation="horizontal" defaultLayout={{'document-header-pane':headerWidth,'document-detail-pane':100-headerWidth}}
        onLayoutChanged={(sizes, meta)=>{if (meta.isUserInteraction) rememberLayout({headerWidth:sizes['document-header-pane']});}}>
        <ResizablePanel id="document-header-pane" minSize="16rem" maxSize="48%" className="pr-2">{headerPane}</ResizablePanel>
        <ResizableHandle withHandle aria-label={s('resizeHeader')}/>
        <ResizablePanel id="document-detail-pane" minSize="50%" className="pl-2">
          <ResizablePanelGroup orientation="vertical" defaultLayout={widgetsHeight === undefined ? undefined : {'document-widgets-pane':widgetsHeight,'document-lines-pane':100-widgetsHeight}}
            onLayoutChanged={(sizes, meta)=>{if (meta.isUserInteraction) rememberLayout({widgetsHeight:sizes['document-widgets-pane']});}}>
            <ResizablePanel id="document-widgets-pane" defaultSize={widgetsMinHeight} minSize={widgetsMinHeight} maxSize="50%">{widgetsPane}</ResizablePanel>
            <ResizableHandle withHandle aria-label={s('resizeWidgets')}/>
            <ResizablePanel id="document-lines-pane" minSize="12rem" className="pt-2">{linesPane}</ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
      </ResizablePanelGroup> : <>{headerPane}{widgetsPane}{linesPane}</>}
    </div>
    <footer aria-label={s('summary')} className="sticky bottom-0 z-10 flex min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg border bg-card px-3 py-2 text-sm shadow-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="font-semibold">{s('summary')}</h2>
        <Badge variant="secondary">{s(isPublic ? 'publicPreview' : 'draft')}</Badge>
        {rows !== undefined && <span>{s('lineCount',{count:rows})}</span>}
        {!isPublic && workspaceReady && <><span>{s('itemCount',{count:draft.lines.filter(line=>line.lineType==='ITEM').length})}</span><span>{s('textCount',{count:draft.lines.filter(line=>line.lineType==='TEXT').length})}</span></>}
        {visible('currencyCode') && <span>{s('currency')}: <strong>{currency ?? '—'}</strong></span>}
        {busy && <span className="text-xs text-muted-foreground" role="status">{t('loading')}</span>}
      </div>
      <div className="flex min-w-0 flex-wrap gap-1" role="group" aria-label={s('view')}>
        {!wizard && !companyId && <Button type="button" size="sm" variant="outline" onClick={()=>update({draft,wizard:{step:'header',original:draft}})}>{s('wizardTitle')}</Button>}
        <Button type="button" variant={isPublic ? 'ghost' : 'secondary'} size="sm" aria-pressed={!isPublic} onClick={operationalView}><List size={16}/>{s('operationalView')}</Button>
        <Button type="button" variant={isPublic ? 'secondary' : 'ghost'} size="sm" aria-pressed={isPublic} disabled={!canPreview || busy} onClick={()=>void preview('PUBLIC')}><Eye size={16}/>{s('customerView')}</Button>
        {!isPublic && <Button type="button" size="sm" disabled={!canPreview || busy} onClick={()=>void preview('OPERATIONAL')}>{d('preview')}</Button>}
      </div>
    </footer>
    {wizard && <Dialog open onOpenChange={open=>{if (!open) closeWizard(false);}}>
      <DialogContent data-document-wizard="" aria-describedby={undefined}
        className={`max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-xl p-0 ${step === 'parties' ? 'sm:max-w-[56rem]' : 'sm:max-w-[38rem]'}`}
        onOpenAutoFocus={step === 'header' ? event=>{event.preventDefault();wizardHeading.current?.focus();} : undefined}
        onInteractOutside={event=>event.preventDefault()}>
        <DialogHeader className="border-b py-4 pl-4 pr-11 text-left sm:pl-5">
            <DialogTitle className="sr-only">{s('wizardTitle')}</DialogTitle>
            <ol aria-label={s('wizardSteps')} className="flex items-center gap-2 sm:gap-3">
              {structureSteps.map((name,index) => <li key={name} ref={name === step ? stepIndicator : undefined}
                aria-current={name === step ? 'step' : undefined} tabIndex={name === step ? -1 : undefined}
                className={`flex min-w-0 items-center gap-1.5 rounded-sm text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:gap-2 ${index > currentStep ? 'text-muted-foreground' : 'font-medium'}`}>
                <span aria-hidden="true" className={`grid size-6 shrink-0 place-items-center rounded-full border text-xs ${
                  index < currentStep ? 'border-primary bg-primary text-primary-foreground' : name === step ? 'border-dashed border-foreground/60 bg-muted' : 'border-transparent bg-muted/60'
                }`}>
                  {index < currentStep ? <Check size={14}/> : index + 1}
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{stepLabels[name]}</span>
                {index < structureSteps.length - 1 && <span aria-hidden="true" className={`ml-1 h-px w-8 shrink-0 sm:w-16 ${index < currentStep ? 'bg-primary' : 'bg-border'}`}/>}
              </li>)}
            </ol>
        </DialogHeader>
        <ScrollArea className="min-h-0 min-w-0 overflow-hidden" viewportClassName="[&>div]:block!">
          <div role="group" aria-labelledby="document-wizard-step"
            className="grid min-w-0 gap-3 px-4 py-4 sm:px-5">
            <h2 ref={wizardHeading} id="document-wizard-step" tabIndex={-1} className="text-base font-semibold leading-tight">{stepLabels[step]}</h2>
            {step === 'header' ? headerForm(true) : companyReady ? partyEditor('wizard-party', true) : alert || <p role="status">{t('loading')}</p>}
          </div>
        </ScrollArea>
        <DialogFooter className="flex-row flex-wrap justify-end border-t bg-muted/45 px-4 py-3 sm:px-5">
          {step === 'header' ? <Button type="button" variant="outline" onClick={()=>closeWizard(false)}>{t('cancel')}</Button> :
            <Button type="button" variant="outline" disabled={!!activeAddress} onClick={()=>goTo('header')}><ChevronLeft size={16}/>{s('wizardBack')}</Button>}
          {step === 'header' ? <Button type="button" disabled={!headerReady} onClick={()=>goTo('parties')}>{s('wizardNext')}<ChevronRight size={16}/></Button> :
            <Button type="button" disabled={!partiesReady} onClick={()=>closeWizard(true)}>{s('apply')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
    {!isPublic && !wizard && editor && companyReady && <LineDialog row={editor.draft} context={companyLookupContext} onChange={edit} onConfirm={confirmEditor}/>}
  </div>;
}

function Summary({values}: {values:[string,string|undefined|null][]}) {
  return <dl className="grid gap-2">{values.filter(([,value])=>!!value).map(([label,value])=><Item key={label} size="sm" asChild>
    <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
      <dt className="text-xs text-muted-foreground">{label}</dt><dd className="whitespace-pre-wrap">{value}</dd>
    </div>
  </Item>)}</dl>;
}
function Address({address}: {address?:AddressSnapshot|null}) {
  const text = address && [address.addressLine1,address.addressLine2,[address.postalCode,address.city,address.province].filter(Boolean).join(' '),address.countryCode].filter(Boolean).join(', ');
  return text && <p className="text-xs text-muted-foreground">{text}</p>;
}
function PartySummary({area, parties}: {area:DocumentArea; parties:PublicStructure['parties']}) {
  const s = useTranslations('documentStructure');
  return parties.length ? <ul className="divide-y">{parties.map((party,index)=><li className="break-words px-3 py-2" key={index}>
    <p className="text-xs font-medium">{s(partyLabelKey(party.role, area))}</p><p className="text-sm">{party.legalName}</p><Address address={party.address}/>
  </li>)}</ul> : <p className="px-3 py-2 text-sm text-muted-foreground">{s('noParties')}</p>;
}

const compactHead = 'h-8 px-2 text-xs';
const compactCell = 'px-2 py-1 text-xs';
function Lines({locale, draft, preview, customer, onEdit, onRemove, onMove}: {
  locale:string; draft?:StructureDraft; preview?:OperationalStructure; customer?:PublicStructure; onEdit?:(line:StructureLine)=>void; onRemove?:(index:number)=>void; onMove?:(index:number,direction:-1|1)=>void;
}) {
  const s = useTranslations('documentStructure'), t = useTranslations('app');
  const formatDecimal = (value:string) => locale === 'it' ? value.replace('.', ',') : value;
  const rows = customer ? customer.lines : draft?.lines ?? [];
  return <Table aria-label={s('lines')} className="text-xs [&_tbody_tr:nth-child(even)]:bg-muted/35">
    <TableHeader className="bg-muted/35"><TableRow>
      {!customer && <><TableHead scope="col" kind="number" className={compactHead}>{s('row')}</TableHead><TableHead scope="col" kind="status" className={compactHead}>{s('type')}</TableHead><TableHead scope="col" className={compactHead}>{s('item')}</TableHead></>}
      <TableHead scope="col" className={compactHead}>{s('displayItemCode')}</TableHead>
      <TableHead scope="col" className={`${compactHead} min-w-36`}>{s('description')}</TableHead>
      <TableHead scope="col" kind="number" className={compactHead}>{s('quantity')}</TableHead><TableHead scope="col" className={compactHead}>{s('uom')}</TableHead>
      {!customer && <><TableHead scope="col" kind="number" className={compactHead}>{s('baseQuantity')}</TableHead><TableHead scope="col" kind="actions" className={`${compactHead} w-32`}>{t('actions')}</TableHead></>}
    </TableRow></TableHeader>
    <TableBody>
      {customer ? customer.lines.map((line,index)=><TableRow key={index}>
        <TableCell className={compactCell}>{line.lineType==='ITEM' ? line.displayItemCode ?? '—' : '—'}</TableCell>
        <TableCell className={`${compactCell} whitespace-normal [overflow-wrap:anywhere]`}>{line.description}{line.publicNotes && <p className="text-muted-foreground">{line.publicNotes}</p>}</TableCell>
        <TableCell kind="number" className={compactCell}>{line.quantity != null ? formatDecimal(line.quantity) : '—'}</TableCell>
        <TableCell className={compactCell}>{line.uomCode ?? '—'}</TableCell>
      </TableRow>) : draft?.lines.map((line,index)=>{
        const item = line.lineType==='ITEM', actual = preview?.lines[index];
        const number = actual?.lineNumber ?? (index+1)*10;
        const itemCode = actual?.itemSnapshot?.itemCode ?? line.item?.code;
        return <TableRow key={line.id} data-structure-line={line.lineType}>
          <TableCell kind="number" className={compactCell}>{number}</TableCell>
          <TableCell kind="status" className={compactCell}><Badge variant={item?'secondary':'outline'}>{s(item ? 'ITEM' : line.textVisibility)}</Badge></TableCell>
          <TableCell className={compactCell}>{item ? itemCode ?? line.item?.name ?? '—' : '—'}</TableCell>
          <TableCell className={compactCell}>{item ? actual?.displayItemCode ?? (line.displayItemCode || itemCode || '—') : '—'}</TableCell>
          <TableCell className={`${compactCell} whitespace-normal [overflow-wrap:anywhere]`}>
            {actual?.description ?? (line.description || line.item?.name || '—')}
            {item && actual?.itemSnapshot?.description && actual.description !== actual.itemSnapshot.description && <p className="text-muted-foreground">{actual.itemSnapshot.description}</p>}
            {item && (actual?.publicNotes || line.publicNotes) && <p className="text-muted-foreground">{s('publicNotes')}: {actual?.publicNotes ?? line.publicNotes}</p>}
            {item && (actual?.internalNotes || line.internalNotes) && <p className="text-muted-foreground">{s('internalNotes')}: {actual?.internalNotes ?? line.internalNotes}</p>}
          </TableCell>
          <TableCell kind="number" className={compactCell}>{item ? formatDecimal(actual?.quantity?.quantity ?? line.quantity) : '—'}</TableCell>
          <TableCell className={compactCell}>{item ? actual?.quantity?.uomCode ?? line.unit?.code ?? line.item?.baseUomCode ?? '—' : '—'}</TableCell>
          <TableCell kind="number" className={compactCell} title={actual?.quantity ? s('conversionFactorLabel',{value:formatDecimal(actual.quantity.conversionFactor)}) : undefined}>{actual?.quantity ? `${formatDecimal(actual.quantity.baseQuantity)} ${actual.quantity.baseUomCode}` : '—'}</TableCell>
          <TableCell kind="actions" className="p-0"><div className="flex">
            <IconAction label={s('moveUp',{number})} disabled={index===0} onClick={()=>onMove?.(index,-1)}><ArrowUp size={14}/></IconAction>
            <IconAction label={s('moveDown',{number})} disabled={index===draft.lines.length-1} onClick={()=>onMove?.(index,1)}><ArrowDown size={14}/></IconAction>
            <IconAction label={s('editLine',{number})} onClick={()=>onEdit?.(line)}><Pencil size={14}/></IconAction>
            <IconAction label={s('removeLine',{number})} onClick={()=>onRemove?.(index)}><Trash2 size={14}/></IconAction>
          </div></TableCell>
        </TableRow>;
      })}
      {!rows.length && <TableRow><TableCell colSpan={customer ? 4 : 9} className="p-0"><p className="sticky left-0 max-w-[calc(100vw-4rem)] px-3 py-4 text-sm text-muted-foreground" role="status">{s(draft || customer ? 'noLines' : 'selectCompany')}</p></TableCell></TableRow>}
    </TableBody>
  </Table>;
}

function PartyRoleTable({id, title, roles, parties, company, context, documentDate, siteId, onChange, onAddresses, loadingAddress, busy}: {
  id: string; title: string; roles: readonly PartyRole[]; parties: StructureParty[]; company?: StructureRef; context: LookupContext;
  documentDate: string; siteId?: string;
  onChange: (index: number, party?: StructureParty) => void;
  onAddresses: (row: PartyAddressRow, auto: boolean) => void; loadingAddress?: string; busy: boolean;
}) {
  const s = useTranslations('documentStructure'), t = useTranslations('app');

  const indexed = parties.map((party, index) => ({party, index}));
  return <TooltipProvider><div className="@container min-w-0 overflow-hidden rounded-md border">
    <table data-party-role-table role="table" aria-label={title} className="block w-full text-sm @[42rem]:table @[42rem]:table-fixed">
    <colgroup className="hidden @[42rem]:table-column-group"><col className="w-1/4"/><col className="w-1/3"/><col/></colgroup>
    <thead role="rowgroup" className="block border-b bg-muted/50 text-xs font-medium text-muted-foreground @[42rem]:table-header-group">
      <tr role="row" className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @[42rem]:table-row">
        <th role="columnheader" scope="col" className="px-2.5 py-2 text-left font-medium">{s('role')}</th>
        <th role="columnheader" scope="col" className="px-2.5 py-2 text-left font-medium @[42rem]:border-l">{s('partySelection')}</th>
        <th role="columnheader" scope="col" className="sr-only px-2.5 py-2 text-left font-medium @[42rem]:not-sr-only @[42rem]:border-l">{s('partyOverview')}</th>
      </tr>
    </thead>
    <tbody role="rowgroup" className="block @[42rem]:table-row-group">{roles.flatMap(role => {
      const assigned = indexed.filter(({party}) => party.role === role);
      const rows = assigned.length ? assigned : [{party:undefined, index:-1}];
      return rows.map(({party, index}, slot) => {
        const required = slot === 0;
        const fieldId = `${id}-${role}${slot ? `-${slot}` : ''}`;
        const partner = party?.sourceType === 'BUSINESS_PARTNER' ? party.partner : undefined;
        const selected = party?.sourceType === 'COMPANY' ? company : partner;
        const label = s(partyLabelKey(role, context.area));
        const loading = loadingAddress === fieldId;
        const path = !loading && selected && party ? partyDetailsPath(party, context, documentDate, siteId) : undefined;
        return <tr key={fieldId} role="row" className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center border-b last:border-b-0 @[42rem]:table-row">
          <th role="rowheader" scope="row" aria-labelledby={`${fieldId}-label`} className="px-2.5 py-2 text-left text-sm font-medium leading-tight [overflow-wrap:anywhere]">
            <div className="flex items-center gap-1"><span id={`${fieldId}-label`}>{label}</span>
              <DocumentInfo label={s('partyRoleHelp',{role:label})} description={s(`partyRoleExamples.${role}`)}/></div>
          </th>
          <td role="cell" className="px-2.5 py-2 align-top @[42rem]:border-l">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
              <PartyLookup id={fieldId} context={context} label={label} required={required} company={company}
                value={party?.sourceType === 'COMPANY' && company ? {company} : partner ? {partner} : undefined}
                disabled={busy || index < 0 && parties.length >= structureLimits.parties}
                onChange={choice => {
                  if (!choice || 'company' in choice) {onChange(index,choice ? {role,sourceType:'COMPANY'} : undefined); return;}
                  const samePartner = choice.partner.id === partner?.id;
                  if (!samePartner || party?.inherited) onChange(index,{role,sourceType:'BUSINESS_PARTNER',partner:choice.partner,address:samePartner ? party?.address : undefined});
                  if (!samePartner || !party?.address) onAddresses({fieldId,role,slot,partner:choice.partner},true);
                }}/>
              {partner && <Button type="button" id={`${fieldId}-addresses`} size="icon-sm" variant="outline"
                className="size-7" title={s('partyAddresses')} aria-label={s('partyAddressesForRole',{role:label})}
                aria-haspopup="dialog" disabled={busy} onClick={()=>onAddresses({fieldId,role,slot,partner},false)}>
                <MapPin aria-hidden="true" size={14}/>
              </Button>}
            </div>
          </td>
          <td role="cell" data-party-details className={`col-span-2 min-w-0 px-2.5 text-xs align-top @[42rem]:table-cell @[42rem]:border-l ${selected ? 'border-t border-border/60 bg-muted/25 py-2 @[42rem]:border-t-0 @[42rem]:bg-transparent' : 'sr-only @[42rem]:not-sr-only @[42rem]:py-2'}`}>
            {loading ? <span role="status" className="text-muted-foreground">{t('loading')}</span> : selected ?
              <PartyOverview key={path ?? selected.id} path={path} name={selected.name}/> : <span className="text-muted-foreground">—</span>}
          </td>
        </tr>;
      });
    })}</tbody>
  </table></div></TooltipProvider>;
}

function PartyAddressDialog({target, result, failed, selectedId, onPage, onRetry, onClose, onSelect}: {
  target: PartyAddressTarget; result?: DocumentPage<StructureRef>; failed: boolean; selectedId?: string;
  onPage: (page: number) => void; onRetry: () => void; onClose: () => void; onSelect: (address: StructureRef) => void;
}) {
  const s = useTranslations('documentStructure'), t = useTranslations('app'), d = useTranslations('documents');
  const pages = Math.max(1, Math.ceil((result?.total ?? 0) / partyAddressPageSize));
  return <Dialog open onOpenChange={open=>{if (!open) onClose();}}>
    <DialogContent data-party-address-dialog className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden"
      onInteractOutside={event=>event.preventDefault()}
      onCloseAutoFocus={event=>{event.preventDefault();document.getElementById(`${target.fieldId}-addresses`)?.focus();}}>
      <DialogHeader className="pr-6 text-left">
        <DialogTitle>{s('partyAddresses')}</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">{refLabel(target.partner)}</DialogDescription>
      </DialogHeader>
      <ScrollArea className="min-h-0 overflow-hidden" viewportClassName="p-0.5 [&>div]:block!">
        {failed ? <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm text-destructive">{s('lookupError')}</p>
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>{d('retry')}</Button>
        </div> : !result ? <p role="status" className="text-sm text-muted-foreground">{t('loading')}</p> : !result.items.length ?
          <p role="status" className="text-sm text-muted-foreground">{s('noPartyAddresses')}</p> :
          <ul className="grid gap-1.5">{result.items.map(address => <li key={address.id}>
            <Button type="button" variant={address.id === selectedId ? 'secondary' : 'outline'} className="h-auto w-full justify-start py-2 text-left"
              aria-current={address.id === selectedId ? 'true' : undefined} onClick={()=>onSelect(address)}>
              <MapPin aria-hidden="true" size={15}/><span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]">{address.name}</span>
              {address.id === selectedId && <Check aria-hidden="true" size={15}/>}
            </Button>
          </li>)}</ul>}
      </ScrollArea>
      <DialogFooter className="gap-2 border-t pt-3 sm:justify-between">
        {result && (pages > 1 || target.page > 1) && <div className="flex flex-wrap items-center gap-2 text-sm">
          <Button type="button" size="sm" variant="outline" disabled={target.page <= 1} onClick={()=>onPage(Math.min(target.page - 1,pages))}>{t('previous')}</Button>
          <span>{t('page')} {target.page} {t('of')} {pages}</span>
          <Button type="button" size="sm" variant="outline" disabled={target.page >= pages} onClick={()=>onPage(target.page + 1)}>{t('next')}</Button>
        </div>}
        <Button type="button" variant="outline" className="sm:ml-auto" onClick={onClose}>{t('close')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function DocumentInfo({label, description}: {label: string; description: string}) {
  const [open, setOpen] = useState(false);
  return <Tooltip open={open} onOpenChange={setOpen}>
    <TooltipTrigger asChild><button type="button" aria-label={label}
      className="grid size-7 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      onTouchEnd={event=>{event.preventDefault();setOpen(!open);}}><Info aria-hidden="true" size={14}/></button></TooltipTrigger>
    <TooltipContent sideOffset={4} className="max-w-[min(17rem,calc(100vw-2rem))] leading-relaxed">{description}</TooltipContent>
  </Tooltip>;
}

function PartyOverview({path, name, code, widget}: {
  path?: string; name: string; code?: string;
  widget?: {label: string; actionLabel: string; disabled: boolean; onOpen: () => void};
}) {
  const s = useTranslations('documentStructure'), t = useTranslations('app'), d = useTranslations('documents');
  const [details, setDetails] = useState<PartyDetails>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!path) return;
    const request = new AbortController();
    void api<PartyDetails>(path, 'GET', undefined, {signal:request.signal}).then(value => {
      if (!request.signal.aborted) setDetails(value);
    }).catch(() => {
      if (!request.signal.aborted) setFailed(true);
    });
    return () => request.abort();
  }, [path, attempt]);
  const partyCode = details?.code ?? code;
  const partyName = details?.legalName ?? name;
  const facts = [
    partyCode && `${s('partyCode')}: ${partyCode}`,
    details?.vatNumber && `${s('partyVat')}: ${details.vatNumber}`,
    details?.taxCode && `${s('partyTaxCode')}: ${details.taxCode}`,
  ].filter(Boolean).join(' · ');
  const contacts = <>
    {details?.address && <Address address={details.address}/>}
    {details?.email && <p><span className="font-medium">{s('partyEmail')}: </span>{details.email}</p>}
    {details?.phone && <p><span className="font-medium">{s('partyPhone')}: </span>{details.phone}</p>}
  </>;
  const status = <>
    {path && !details && !failed && <p role="status">{t('loading')}</p>}
    {failed && <p role="status">{s('partyOverviewUnavailable')} <Button type="button" variant="link" size="xs" className="h-auto p-0" onClick={()=>{setFailed(false);setAttempt(n=>n+1);}}>{d('retry')}</Button></p>}
  </>;
  if (widget) return <div data-document-partner-widget className="min-w-0 text-xs text-muted-foreground">
    <Item asChild variant="muted" size="sm" className="w-full flex-nowrap gap-2 border-border px-3.5 py-2 hover:bg-accent/50">
      <a href={`#${partnerTabsId}`} aria-label={widget.actionLabel} aria-disabled={widget.disabled || undefined}
        onClick={event=>{event.preventDefault(); if (!widget.disabled) widget.onOpen();}}>
        <ItemContent className="min-w-0 gap-0.5">
          <ItemTitle className="text-xs">{widget.label}</ItemTitle>
          <ItemDescription data-partner-widget-compact className="min-w-0 items-baseline gap-1 text-xs" title={[partyName,partyCode].filter(Boolean).join(' · ')}>
            <span className="min-w-0 truncate text-sm font-medium text-foreground">{partyName}</span>
            {partyCode && <span className="max-w-[40%] shrink-0 truncate">· {partyCode}</span>}
          </ItemDescription>
          <div data-partner-widget-full className="gap-0.5 text-xs leading-4 [overflow-wrap:anywhere]">
            <p className="text-sm font-medium leading-5 text-foreground">{partyName}</p>
            {facts && <p>{facts}</p>}
            {contacts}
          </div>
        </ItemContent>
        <ItemActions><ExternalLink className="size-4" aria-hidden="true"/></ItemActions>
      </a>
    </Item>
    {status}
  </div>;
  return <div className="grid gap-1 text-muted-foreground [overflow-wrap:anywhere]">
    <p className="font-medium text-foreground">{partyName}</p>
    {facts && <p>{facts}</p>}
    {contacts}
    {status}
  </div>;
}

function LineDialog({row, context, onChange, onConfirm}: {row:StructureLine; context:LookupContext; onChange:(editor?:StructureEditor)=>void; onConfirm:()=>void}) {
  const s = useTranslations('documentStructure'), t = useTranslations('app');
  const valid = row.lineType === 'ITEM' ? !!row.item && validStructureQuantity(row.quantity) : !!row.description.trim();
  const changeLine = (changes: Partial<StructureLine>) => onChange({kind:'line',draft:{...row,...changes}});

  return <Dialog open onOpenChange={open=>{if (!open) onChange();}}><DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl" aria-describedby={undefined}>
    <DialogHeader><DialogTitle>{s(row.lineType==='ITEM'?'itemDetails':'textDetails')}</DialogTitle></DialogHeader>
    <form className="grid min-w-0 gap-3" onSubmit={event=>{event.preventDefault();if(valid) onConfirm();}}>
      {row.lineType==='ITEM' && <>
        <Lookup kind="items" context={context} label={s('item')} value={row.item} required onChange={item=>changeLine({item,unit:undefined,displayItemCode:'',description:''})}/>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField id="quantity" label={s('quantity')} value={row.quantity} required decimal onChange={quantity=>changeLine({quantity:quantity.replace(',', '.')})}/>
          <Lookup key={row.item?.id} kind="item-uoms" context={{...context,itemId:row.item?.id}} label={s('uom')} value={row.unit} disabled={!row.item} onChange={unit=>changeLine({unit})}/>
        </div>
        {row.item?.baseUomCode && !row.unit && <p className="text-xs text-muted-foreground">{s('baseUom')}: {row.item.baseUomCode}</p>}
        {row.quantity && !validStructureQuantity(row.quantity) && <p role="alert" className="text-sm text-destructive">{s('quantityInvalid')}</p>}
        <TextField id="display-code" label={s('displayItemCode')} value={row.displayItemCode} maxLength={100} onChange={displayItemCode=>changeLine({displayItemCode})}/>
      </>}
      {row.lineType==='TEXT' && <Choice id="visibility" label={s('visibility')} value={row.textVisibility} choices={['PUBLIC','INTERNAL']} onChange={textVisibility=>changeLine({textVisibility:textVisibility as StructureLine['textVisibility']})}/>}
      <TextField id="line-description" label={s('description')} value={row.description} multiline required={row.lineType==='TEXT'} onChange={description=>changeLine({description})}/>
      {row.lineType==='ITEM' && <div className="grid gap-3 sm:grid-cols-2">
        <TextField id="line-public-notes" label={s('publicNotes')} value={row.publicNotes} multiline onChange={publicNotes=>changeLine({publicNotes})}/>
        <TextField id="line-internal-notes" label={s('internalNotes')} value={row.internalNotes} multiline onChange={internalNotes=>changeLine({internalNotes})}/>
      </div>}
      <DialogFooter><Button type="button" variant="outline" onClick={()=>onChange()}>{t('cancel')}</Button><Button type="submit" disabled={!valid}>{s('apply')}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
