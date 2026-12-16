"use client";

import {useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {ChevronLeft, Eye, Pencil, Plus, RefreshCw, Trash2, X} from 'lucide-react';
import {useLocale, useTranslations} from 'next-intl';
import {DocumentLanguageSelect} from '@/components/document-language-select';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter} from '@/components/ui/alert-dialog';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Checkbox} from '@/components/ui/checkbox';
import {Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter} from '@/components/ui/dialog';
import {FilterBar} from '@/components/ui/filter-bar';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {ServerSearch} from '@/components/ui/server-search';
import {Switch} from '@/components/ui/switch';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow, type TableKind} from '@/components/ui/table';
import {Textarea} from '@/components/ui/textarea';
import {ApiError, api} from '@/lib/api';
import {systemLocaleLabel} from '@/lib/locales';
import type {DocumentSection, Session} from '@/lib/model';
import {effectivePartyRoles, fixedPartyRoles} from '../lib/document-structure.ts';
import {blankDocumentEditor, companyLookup, documentCan, documentCommand, documentCustomizationFields, documentCustomizationModes, documentFields, documentKey, documentListPath,
  documentPageSize, documentPath, documentRequiredPartyRoles, documentRowEditor, freshCompany, initialDocumentState, invalidDocumentCustomization, isDocumentIdentity,
  localDocumentDate, optionsLookup, previewCommand, readDocumentRecovery, requireDocumentAuthority, sameDocumentCustomization, sameOrganizationIds,
  simulationCommand, validateDocument, type DocumentAction, type DocumentCompany, type DocumentCustomization, type DocumentCustomizationField, type DocumentCustomizationRule, type DocumentEditor, type DocumentPage,
  type DocumentRef, type DocumentRow, type DocumentScope, type DocumentState, type DocumentView, type OptionKind, type SimulationDraft} from '@/lib/documents';

const sections: Record<DocumentView, string[]> = {
  'document-types': ['code', 'name', 'domain', 'direction', 'commercialContextType', 'numberingMode', 'numberingNamespace', 'isActive'],
  'document-company-settings': ['documentTypeId', 'defaultSeriesId', 'numberingTrigger', 'isActive'],
  'document-sales-settings': ['documentTypeId', 'organizationName', 'defaultSeriesId', 'isActive'],
  'document-purchasing-settings': ['documentTypeId', 'organizationName', 'defaultSeriesId', 'isActive'],
  'document-series': ['code', 'name', 'documentTypeId', 'siteId', 'resetPolicy', 'validFrom', 'validTo', 'isActive'],
  'document-sequences': ['seriesId', 'documentTypeId', 'periodKey', 'lastNumber', 'updatedAt'],
  'document-allocations': ['formattedNumber', 'documentTypeId', 'seriesId', 'numberRole', 'sequenceNumber', 'periodKey', 'documentDate', 'organizationName', 'siteId', 'actorName', 'allocatedAt', 'documentId'],
};
const refFields: Record<string, OptionKind> = {documentTypeId: 'types', siteId: 'sites', companyDocumentSettingId: 'company-settings',
  salesOrganizationId: 'sales-organizations', purchasingOrganizationId: 'purchasing-organizations', defaultSeriesId: 'series'};
const nums = new Set(['numberPadding', 'startingNumber', 'incrementBy', 'lastNumber', 'sequenceNumber']);
const switches = new Set(['isActive', 'allowManualNumbering', 'internalRegistrationEnabled']);
const choices: Record<string,string[]> = {resetPolicy: ['NEVER', 'YEARLY', 'MONTHLY'], numberingTrigger: ['ON_CREATION', 'ON_CONFIRMATION', 'ON_ISSUE']};
const recordName = (row: DocumentRow) => String(row.name ?? row.organizationName ?? row.documentTypeName ?? row.code ?? '—');
const colKind = (field: string): TableKind => nums.has(field) ? 'number' : field === 'isActive' ? 'status' : 'text';
const getId = (row: DocumentRef) => row.id;
type Request = {search: string; page: number; pageSize: number; signal: AbortSignal};
type Loader<T extends DocumentRef> = (request: Request) => Promise<DocumentPage<T>>;
type Translator = ReturnType<typeof useTranslations>;
type LookupContext = {scope: DocumentScope; section: DocumentSection; companyId?: string};

function Lookup<T extends DocumentRef>({id, label, value, load, onChange, required, disabled, optionLabel}: {
  id: string; label: string; value?: T | null; load: Loader<T>; onChange: (value: T | null) => void; required?: boolean; disabled?: boolean; optionLabel?: (item: T) => string;
}) {
  const t = useTranslations('app'), d = useTranslations('documents');
  const [search, setSearch] = useState(''), [page, setPage] = useState(1);
  const getLabel = optionLabel ?? ((item: T) => [item.code, item.name].filter(Boolean).join(' · ') || '—');
  const fetch = useCallback(async (req: Request) => ({...await load(req), page: req.page, pageSize: req.pageSize}), [load]);
  return <ServerSearch id={id} label={label} labels={{placeholder:d('selectOption'),loading:t('loading'),empty:t('empty'),error:d('lookupError'),retry:d('retry'),previous:t('previous'),next:t('next'),page:t('page'),of:t('of')}}
    search={search} page={page} load={fetch} minSearchLength={0} required={required} disabled={disabled} getId={getId} getLabel={getLabel}
    value={value?.id} selectedLabel={value ? getLabel(value) : undefined} clearLabel={d('clear')}
    onSearchChange={text => {setSearch(text);setPage(1);}} onPageChange={setPage} onSelect={item => {setSearch('');setPage(1);onChange(item);}}
    onClear={() => {setSearch('');setPage(1);onChange(null);}}/>;
}

function Reference({lookup, field, kind, value, onChange, documentTypeId, siteId, required, disabled, initialize}: {
  lookup: LookupContext; field: string; kind: OptionKind; value?: DocumentRef | null; onChange:(value: DocumentRef|null)=>void;
  documentTypeId?: string; siteId?: string; required?: boolean; disabled?: boolean; initialize?: boolean;
}) {
  const {scope, section, companyId} = lookup;
  const d = useTranslations('documents');
  const load = useCallback((req:Request) => api<DocumentPage<DocumentRef>>(scope(optionsLookup(section, companyId!, kind, req, documentTypeId, siteId)), 'GET', undefined, {signal:req.signal}), [scope, section, companyId, kind, documentTypeId, siteId]);
  const select = useRef(onChange);
  useEffect(() => {select.current=onChange;}, [onChange]);
  useEffect(() => {
    if (!initialize || value !== undefined || !companyId || disabled) return;
    const ctl = new AbortController();
    void load({search:'',page:1,pageSize:1,signal:ctl.signal}).then(result => {if (!ctl.signal.aborted && result.items[0]) select.current(result.items[0]);}).catch(() => {});
    return () => ctl.abort();
  }, [initialize, value, companyId, disabled, load]);
  const label = (item:DocumentRef) => item.code && (kind === 'types' || kind === 'company-settings') && d.has(item.code) ? `${item.code} · ${d(item.code)}` : [item.code,item.name].filter(Boolean).join(' · ') || '—';
  return <Lookup id={`document-${field}`} label={d(field)} value={value} onChange={onChange} load={load} required={required} disabled={disabled || !companyId} optionLabel={label}/>;
}

function EnumField({id, label, value, options, optionLabel, onChange, required, disabled}: {
  id:string; label:string; value:string; options:string[]; optionLabel:(value:string)=>string; onChange:(value:string)=>void; required?:boolean; disabled?:boolean;
}) {
  return <div className="grid min-w-0 gap-1.5"><Label htmlFor={id} required={required}>{label}</Label><Select value={value} onValueChange={onChange} required={required} disabled={disabled}>
    <SelectTrigger id={id} className="w-full"><SelectValue/></SelectTrigger><SelectContent>{options.map(key => <SelectItem key={key} value={key}>{optionLabel(key)}</SelectItem>)}</SelectContent>
  </Select></div>;
}

function customizationFieldLabel(field: DocumentCustomizationField, d: Translator, s: Translator) {
  return field==='siteId' ? d(field) : s(field==='currencyCode' ? 'currency' : field);
}

function customizationReference(editor: DocumentEditor, field: 'siteId'|'currencyCode', value?: string) {
  if (!value) return null;
  const ref = editor.customizationReferences?.[field] ?? editor.row?.customizationReferences?.[field];
  return ref?.id===value ? ref : {id:value,name:field==='currencyCode'?value:''};
}

function CustomizationDefaultLookup({lookup, field, label, value, disabled, onChange}: {
  lookup:LookupContext;field:'siteId'|'currencyCode';label:string;value:DocumentRef|null;disabled:boolean;onChange:(ref:DocumentRef|null)=>void;
}) {
  const {scope,section,companyId}=lookup;
  const load=useCallback((req:Request)=>api<DocumentPage<DocumentRef>>(
    scope(optionsLookup(section,companyId!,field==='siteId'?'sites':'currencies',req)), 'GET', undefined, {signal:req.signal}
  ),[scope,section,companyId,field]);
  return <Lookup id={`document-customization-default-${field}`} label={label} load={load} value={value}
    disabled={disabled||!companyId} onChange={onChange}/>;
}

function CustomizationFields({lookup,editor,disabled,onChange}: {
  lookup:LookupContext;editor:DocumentEditor;disabled:boolean;onChange:(editor:DocumentEditor)=>void;
}) {
  const d=useTranslations('documents'), s=useTranslations('documentStructure');
  const customization=editor.customization??editor.row?.customization;
  const additionalRoles=customization?.requiredPartyRoles??[];
  const contextType=editor.refs.documentTypeId?.commercialContextType??editor.row?.commercialContextType;
  const fixedRoles=fixedPartyRoles(contextType), requiredRoles=effectivePartyRoles(contextType,additionalRoles);
  const fixedFields=['companyId','documentDate',...(contextType==='SALES'?['salesOrganizationId']:contextType==='PURCHASE'?['purchasingOrganizationId']:[])];
  function setRule(field:DocumentCustomizationField, rule:DocumentCustomizationRule, reference?:DocumentRef|null) {
    if (disabled) return;
    const refField=field==='siteId'||field==='currencyCode'?field:undefined;
    onChange({...editor,customization:{...customization,fields:{...customization?.fields,[field]:rule}},
      customizationReferences:refField&&reference!==undefined?{...editor.customizationReferences,[refField]:reference}:editor.customizationReferences});
  }
  return <>
    <fieldset className="min-w-0 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">{d('fixedFields')}</legend>
      <p className="mb-2 text-sm text-muted-foreground">{d('fixedFieldsHint')}</p>
      <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{fixedFields.map(field=><div key={field} className="flex flex-wrap items-center gap-2">
        <dt>{d(field)}</dt><dd><Badge variant="secondary">{d('REQUIRED')}</Badge></dd>
      </div>)}</dl>
    </fieldset>
    <div className="grid gap-3">
      {documentCustomizationFields.map(field=>{
        const label=customizationFieldLabel(field,d,s), rule=customization?.fields?.[field]??{mode:'OPTIONAL' as const};
        const showDefault=rule.mode!=='HIDDEN'&&field!=='externalDocumentNumber';
        const refField=field==='siteId'||field==='currencyCode'?field:undefined;
        const DefaultInput=field.endsWith('Notes')?Textarea:Input;
        const id=`document-customization-default-${field}`;
        return <fieldset key={field} className="grid min-w-0 gap-3 rounded-md border p-3 sm:grid-cols-[minmax(9rem,1fr)_minmax(0,2fr)]">
          <legend className="px-1 text-sm font-medium">{label}</legend>
          <EnumField id={`document-customization-mode-${field}`} label={d('fieldMode')} value={rule.mode} disabled={disabled}
            options={[...documentCustomizationModes]} optionLabel={d} onChange={mode=>{
              const next=documentCustomizationModes.find(option=>option===mode);
              if (next) setRule(field,next==='HIDDEN'?{mode:next}:{...rule,mode:next},next==='HIDDEN'?null:undefined);
            }}/>
          {showDefault&&(refField?<CustomizationDefaultLookup lookup={lookup} field={refField} label={d('defaultValue')} disabled={disabled}
            value={customizationReference(editor,refField,rule.defaultValue)} onChange={ref=>setRule(field,{mode:rule.mode,defaultValue:ref?.id},ref)}/>
            :field==='languageCode'?<DocumentLanguageSelect id={id} label={d('defaultValue')} disabled={disabled}
              value={rule.defaultValue} emptyLabel={d('followSystemLanguage')} onChange={value=>setRule(field,{mode:rule.mode,defaultValue:value||undefined})}/>
            :<div className="grid min-w-0 gap-1.5"><Label htmlFor={id}>{d('defaultValue')}</Label><DefaultInput id={id} disabled={disabled}
              value={rule.defaultValue??''} onChange={event=>setRule(field,{...rule,defaultValue:event.target.value})}/></div>)}
        </fieldset>;
      })}
    </div>
    <fieldset className="grid min-w-0 gap-2 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-3">
      <legend className="px-1 text-sm font-medium">{d('requiredParties')}</legend>
      {documentRequiredPartyRoles.map(role=>{
        const id=`document-required-party-${role}`, roleDisabled=disabled||fixedRoles.includes(role);
        return <div key={role} className="flex min-w-0 items-center gap-2"><Checkbox id={id} disabled={roleDisabled} checked={requiredRoles.includes(role)}
          onCheckedChange={checked=>{
            if (!roleDisabled&&checked!=='indeterminate') onChange({...editor,customization:{...customization,
              requiredPartyRoles:documentRequiredPartyRoles.filter(item=>item===role?checked:additionalRoles.includes(item))}});
          }}/><Label htmlFor={id}>{s(role)}</Label></div>;
      })}
    </fieldset>
  </>;
}

function CustomizationSummary({row}:{row:DocumentRow}) {
  const d=useTranslations('documents'), s=useTranslations('documentStructure');
  const rules=row.customization?.fields, roles=effectivePartyRoles(row.commercialContextType,row.customization?.requiredPartyRoles);
  return <section aria-label={d('customization')} className="grid gap-2">
    <p className="font-medium">{d('customization')}</p>
    <dl className="grid gap-2 sm:grid-cols-2">{documentCustomizationFields.map(field=>{
      const rule=rules?.[field];
      if (!rule) return null;
      const reference=field==='siteId'||field==='currencyCode'?row.customizationReferences?.[field]:undefined;
      if (field==='languageCode') return <div key={field}><dt>{s(field)}</dt><dd>{d(rule.mode)}{rule.mode!=='HIDDEN'&&` · ${systemLocaleLabel(rule.defaultValue) ?? d('followSystemLanguage')}`}</dd></div>;
      const defaultValue=reference&&reference.id===rule.defaultValue?[reference.code,reference.name].filter(Boolean).join(' · '):field==='siteId'?undefined:rule.defaultValue;
      return <div key={field}><dt>{customizationFieldLabel(field,d,s)}</dt><dd className="[overflow-wrap:anywhere]">{d(rule.mode)}{defaultValue&&` · ${defaultValue}`}</dd></div>;
    })}<div><dt>{d('requiredParties')}</dt><dd>{roles.map(role=>s(role)).join(', ')||'—'}</dd></div></dl>
  </section>;
}

export function DocumentWorkspace({section, session, tenant, scope, onError, heading}: {section:DocumentSection; session:Session; tenant:string; scope:DocumentScope; onError:(e:unknown)=>string; heading:ReactNode}) {
  const t = useTranslations('app'), d = useTranslations('documents'), s = useTranslations('documentStructure'), locale = useLocale();
  const [state,setState] = useState<DocumentState>(initialDocumentState), [ready,setReady] = useState(false);
  const [authority,setAuthority] = useState<DocumentCompany>(), [result,setResult] = useState<DocumentPage<DocumentRow>>();
  const [historyCompany,setHistoryCompany] = useState<string>();
  const [error,setError] = useState(''), [listError,setListError] = useState(''), [notice,setNotice] = useState('');
  const [revision,refresh] = useState(0), [busy,setBusy] = useState(false), [deleting,setDeleting] = useState<DocumentRow>();
  const [review,setReview] = useState<DocumentRow[]>([]), [reviewed,setReviewed] = useState(false);
  const running=useRef(false), key=documentKey(session.id,tenant,section);
  const simulation = section === 'document-simulation', types = section === 'document-types';
  const visibleColumns = simulation ? [] : sections[section];
  const hasStatus = visibleColumns.includes('isActive');
  const editable = !simulation && documentFields(section).length > 0;
  const companyId = state.company?.id;
  const edit = state.editor;
  const lookup = {scope,section,companyId};
  const exact = (action:string) => documentCan(session, authority, section, action);
  const translated = (value:string) => d.has(value) ? d(value) : value;
  const failure = (reason:unknown) => reason instanceof ApiError && d.has(reason.code) ? d(reason.code) : onError(reason);
  useEffect(() => {setState(readDocumentRecovery(sessionStorage,key));setReady(true);},[key]);
  useEffect(() => {if (ready) try {sessionStorage.setItem(key,JSON.stringify(state));} catch { /* Il salvataggio ha un controllo separato. */ }},[ready,key,state]);
  useEffect(() => {
    if (!ready || !state.company || types) return;
    const controller=new AbortController();
    void freshCompany(scope,section,state.company,controller.signal).then(company => {if (!controller.signal.aborted) setAuthority(company);})
      .catch(() => {if (!controller.signal.aborted) setAuthority(undefined);});
    return () => controller.abort();
  },[ready,state.company,scope,section,types,revision]);
  const authorizedCompany = authority?.id === companyId && !!authority;
  const canList = types || authorizedCompany && exact('read');
  const companyPage = section==='document-company-settings' && !!edit && canList && (!state.pending || busy);
  useEffect(() => {
    setHistoryCompany(undefined);
    if (section !== 'document-series' || !state.company || !edit?.row ||
        (!session.isSuperAdmin && !session.permissions.includes('document-sequences.read'))) return;
    const ctl=new AbortController();
    void freshCompany(scope,'document-sequences',state.company,ctl.signal).then(company => {
      if (!ctl.signal.aborted && company?.permissions.includes('document-sequences.read')) setHistoryCompany(company.id);
    }).catch(() => {});
    return () => ctl.abort();
  },[section,state.company,edit?.row?.id,scope,session,revision]);
  const path = simulation ? '' : documentListPath(section,state,companyId);
  useEffect(() => {
    setResult(undefined);setListError('');
    if (!ready || !path || !canList || companyPage) return;
    const controller=new AbortController();
    const timer=setTimeout(() => {
      void api<DocumentPage<DocumentRow>>(scope(path),'GET',undefined,{signal:controller.signal}).then(page => {
        if (!controller.signal.aborted) {
          const last=Math.max(1,Math.ceil(page.total/documentPageSize));
          if (state.page>last) setState(old=>({...old,page:last})); else setResult(page);
        }
      }).catch(() => {if (!controller.signal.aborted) setListError(d('lookupError'));});
    },180);
    return () => {clearTimeout(timer);controller.abort();};
  },[scope,path,canList,ready,revision,state.page,d,companyPage]);
  const companies=useCallback((req:Request)=>api<DocumentPage<DocumentCompany>>(scope(companyLookup(section,req.search,req.page,req.pageSize)),'GET',undefined,{signal:req.signal}),[scope,section]);
  function selectCompany(company:DocumentCompany|null) {
    setAuthority(company ?? undefined);setState(old=>({...old,company:company ?? undefined,page:1,editor:undefined,simulation:undefined,series:undefined}));setError('');
  }
  function setEditor(next:DocumentEditor|undefined) {setState(old=>({...old,editor:next}));setError('');}
  async function sameRecord(id:string) {return api<DocumentRow>(scope(documentPath(`${section}/${encodeURIComponent(id)}`,{companyId})));}
  function outcome(next: DocumentState) {sessionStorage.setItem(key,JSON.stringify(next));setState(next);}
  async function write(action:DocumentAction, draft:DocumentEditor, assignments=false) {
    if (simulation || !state.company || !authorizedCompany || !canList || !exact(action) || running.current || state.pending) return;
    if (action !== 'delete' && !assignments) {
      const field=validateDocument(section,draft.values);
      if (field) {setEditor({...draft,tab:'general'});setError(d('validation',{field:d(field)}));return;}
      const customField=section==='document-company-settings' && invalidDocumentCustomization(draft.customization);
      if (customField) {setEditor({...draft,tab:'customization'});setError(d('validation',{field:customizationFieldLabel(customField,d,s)}));return;}
    }
    running.current=true;setBusy(true);setError('');setNotice('');
    const command=documentCommand(section,state.company.id,draft,action,assignments);
    let pending:DocumentState = {...state,pending:{companyId:state.company.id,command,action,row:draft.row,assignments}};
    let tracked=false, accepted=false;
    try {
      await requireDocumentAuthority(session,tenant,scope,section,state.company,action);
      if (draft.row && (await sameRecord(draft.row.id)).version !== draft.row.version) {setError(d('stale'));return;}
      outcome(pending);tracked=true;
      const saved=await api<DocumentRow|undefined>(scope(command.path),command.method,command.body);
      accepted=true;
      if (saved) {pending={...pending,pending:{...pending.pending!,accepted:saved}};outcome(pending);}
      if (action==='delete') {
        try {await sameRecord(draft.row!.id);throw new Error('registration_not_verified');}
        catch (reason) {if (!(reason instanceof ApiError) || reason.status!==404) throw reason;}
      } else {
        if (!saved) throw new Error('registration_not_verified');
        const actual=await sameRecord(saved.id);
        if (actual.version!==saved.version || actual.id!==saved.id || (section==='document-series' && !sameOrganizationIds(actual.organizationIds as string[],saved.organizationIds as string[])))
          throw new Error('registration_not_verified');
        if (section==='document-company-settings' && (
          (action==='update' && (saved.id!==draft.row?.id || saved.version!==Number(draft.row?.version)+1)) ||
          !sameDocumentCustomization(actual.customization,saved.customization) ||
          !sameDocumentCustomization(actual.customization,(command.body?.customization as DocumentCustomization|undefined) ?? draft.row?.customization)
        )) throw new Error('registration_not_verified');
        if (assignments) draft={...draft,row:actual,organizations:documentRowEditor(section,actual,'update').organizations};
      }
      outcome({...state,pending:undefined,editor:assignments ? draft:undefined});setDeleting(undefined);setNotice(d(action==='delete'?'deleted':'saved'));refresh(x=>x+1);
    } catch (reason) {
      const definite=reason instanceof ApiError && reason.status>=400 && reason.status<500;
      let message=failure(reason);
      if (tracked && !accepted && definite) {
        const customizationError=section==='document-company-settings' && reason.field?.startsWith('customization');
        const tab=customizationError?'customization':section==='document-company-settings'&&documentFields(section).includes(reason.field??'')?'general':undefined;
        outcome({...state,pending:undefined,editor:tab ? {...draft,tab} : state.editor});
        if (customizationError) {
          const field=documentCustomizationFields.find(field=>reason.field?.split('.')[2]===field);
          if (field) message=d('validation',{field:customizationFieldLabel(field,d,s)});
          else if (reason.field?.startsWith('customization.requiredPartyRoles')) message=d('validation',{field:d('requiredParties')});
        }
      }
      setError(tracked && (accepted || !definite) ? d('pending') : message);
      if (tracked && (accepted || !definite)) {setDeleting(undefined);refresh(x=>x+1);}
    } finally {running.current=false;setBusy(false);}
  }
  async function checkOutcome() {
    if (!state.pending || simulation || !canList || !companyId || state.pending.companyId!==companyId) return;
    setReviewed(false);setReview([]);setError('');
    try {
      const id=state.pending.accepted?.id ?? state.pending.row?.id;
      if (id) {
        try {setReview([await sameRecord(id)]);} catch (reason) {if (!(reason instanceof ApiError) || reason.status!==404) throw reason;}
      } else {
        const match=String(state.pending.command.body?.code ?? '');
        const page=await api<DocumentPage<DocumentRow>>(scope(documentListPath(section,{...initialDocumentState,search:match},companyId)));
        const fields=state.pending.command.body ?? {};
        setReview(page.items.filter(row=>['code','documentTypeId','companyDocumentSettingId','salesOrganizationId','purchasingOrganizationId'].every(field=>!(field in fields) || row[field]===fields[field])));
      }
      setReviewed(true);
    } catch (reason) {setError(failure(reason));}
  }
  function display(row:DocumentRow, name:string):ReactNode {
    if (name==='isActive') return <Badge variant={row.isActive?'default':'secondary'}>{t(row.isActive?'enabled':'disabled')}</Badge>;
    const aliases:Record<string,string[]>={documentTypeId:['documentTypeCode','documentTypeName'],seriesId:['seriesCode','seriesName'],defaultSeriesId:['defaultSeriesCode','defaultSeriesName'],siteId:['siteName']};
    if (aliases[name]) return aliases[name].map(key=>key==='documentTypeName' ? translated(String(row.documentTypeCode || row[key] || '')) : row[key]).filter(Boolean).join(' · ') || '—';
    if (name==='name' && types) return translated(String(row.code));
    const value=row[name];
    if (typeof value==='number') return new Intl.NumberFormat(locale,{useGrouping:false}).format(value);
    if (typeof value!=='string' || !value) return '—';
    if (name.endsWith('At')) return new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'short'}).format(new Date(value));
    return name==='code' ? value : translated(value);
  }
  const title=<div className="page-heading">{heading}<div className="flex shrink-0 gap-2">
    <Button type="button" title={t('refresh')} aria-label={t('refresh')} variant="outline" size="icon" onClick={()=>refresh(x=>x+1)} disabled={busy}><RefreshCw size={16}/></Button>
    {editable && authorizedCompany && canList && exact('create') && <Button type="button" disabled={!!state.pending || busy} onClick={()=>setEditor(blankDocumentEditor(section))}><Plus size={16}/>{t('new')}</Button>}
  </div></div>;
  const actions=editable || types;
  const tableFilter = !simulation && <FilterBar id="document-filters" expanded={state.expanded} onExpandedChange={expanded=>setState(old=>({...old,expanded}))} fields={[
    {key:'search',minWidth:180,grow:true,content:<Input aria-label={t('search')} placeholder={t('search')} maxLength={150} value={state.search} onChange={event=>setState(old=>({...old,search:event.target.value,page:1}))}/>},
    ...(hasStatus ? [{key:'status',minWidth:155,content:<EnumField id="document-status" label={d('status')} value={state.status} options={['ALL','ACTIVE','INACTIVE']} optionLabel={status=>status==='ALL'?d('allStatuses'):t(status==='ACTIVE'?'enabled':'disabled')} onChange={status=>setState(old=>({...old,status,page:1}))}/>}]:[]),
    ...(['document-sequences','document-allocations'].includes(section) && authorizedCompany ? [{key:'series',minWidth:200,content:<Reference lookup={lookup} field="seriesId" kind="series" value={state.series} onChange={series=>setState(old=>({...old,series:series??undefined,page:1}))}/>}]:[]),
  ]}/>;
  return <div className="grid min-w-0 gap-4" data-document-workspace={section}>
    {!companyPage && <>{title}
    {!types && <div className="w-full max-w-sm"><Lookup id="document-company" label={d('companyId')} required value={state.company} load={companies} onChange={selectCompany} disabled={busy||!!state.pending}/></div>}</>}
    {error && (!edit || state.pending) && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {notice && <p role="status">{notice}</p>}
    {state.pending && <Alert><AlertDescription><p>{d('pending')}</p><div className="flex flex-wrap gap-2"><Button variant="outline" type="button" disabled={busy || !canList} onClick={()=>void checkOutcome()}>{d('checkOutcome')}</Button>
      {reviewed && <Button variant="outline" type="button" onClick={()=>{outcome({...state,pending:undefined,editor:undefined});setReviewed(false);setError('');refresh(x=>x+1);}}>{d('reviewed')}</Button>}</div>
      {reviewed && <div>{review.length===0?d('notFoundReview'):d('ambiguousReview')}{review.map(row=><div key={row.id} className="mt-2 grid min-w-0 gap-2"><dl className="grid grid-cols-2 gap-1">{documentFields(section).map(field=><div key={field}><dt>{d(field)}</dt><dd>{display(row,field)}</dd></div>)}</dl>
        {section==='document-company-settings' && <CustomizationSummary row={row}/>}</div>)}</div>}
    </AlertDescription></Alert>}
    {!companyPage && (simulation ? authorizedCompany && exact('simulate') ? <Simulation lookup={lookup} value={state.simulation} onChange={simulation=>setState(old=>({...old,simulation}))} onError={failure}/> : <p>{d('selectCompany')}</p> :
      !canList ? <Card className="p-6 text-center text-muted-foreground">{d('selectCompany')}</Card> : <Card className="min-w-0 gap-3 p-4">
        {tableFilter}
        <Table><TableHeader><TableRow>{visibleColumns.map(field=><TableHead key={field} kind={colKind(field)}>{d(field==='isActive'?'status':field)}</TableHead>)}{actions&&<TableHead kind="actions" className="w-28">{t('actions')}</TableHead>}</TableRow></TableHeader>
          <TableBody>{result?.items.map(row=><TableRow key={row.id}>{visibleColumns.map(field=><TableCell key={field} kind={colKind(field)}>{display(row,field)}</TableCell>)}{actions&&<TableCell kind="actions"><div className="flex justify-center gap-1">
            <RowButton label={`${t('details')} ${recordName(row)}`} icon={<Eye size={16}/>} disabled={section==='document-company-settings'&&!!state.pending} onClick={()=>{if(section!=='document-company-settings'||!state.pending)setEditor(documentRowEditor(section,row,'read'));}}/>
            {editable&&exact('update')&&<RowButton label={`${t('edit')} ${recordName(row)}`} icon={<Pencil size={16}/>} disabled={!!state.pending} onClick={()=>setEditor(documentRowEditor(section,row,'update'))}/>}
            {editable&&exact('delete')&&<RowButton label={`${t('delete')} ${recordName(row)}`} icon={<Trash2 size={16}/>} disabled={!!state.pending} onClick={()=>setDeleting(row)}/>}
          </div></TableCell>}</TableRow>)}{!result?.items.length&&<TableRow><TableCell colSpan={visibleColumns.length+(actions?1:0)}><div className="sticky left-0 w-[min(100%,calc(100vw-4.5rem))] text-center text-muted-foreground" role="status">{listError||t(result?'empty':'loading')}</div></TableCell></TableRow>}</TableBody></Table>
        {result && <Pager page={state.page} total={result.total} onPage={page=>setState(old=>({...old,page}))}/>}
      </Card>)}
    {edit && !simulation && canList && (!state.pending || busy) && <DocumentEditorView key={`${edit.mode}:${edit.row?.id??'new'}`} lookup={lookup} editor={edit} company={state.company} onChange={setEditor} onClose={()=>setEditor(undefined)} onSave={(draft,assignments)=>write(edit.mode==='create'?'create':'update',draft,assignments)} canEdit={edit.mode!=='read'&&exact(edit.mode)} canHistory={!!companyId && historyCompany===companyId} busy={busy} error={error} onError={failure}/>}
    {!companyPage && <AlertDialog open={!!deleting} onOpenChange={open=>{if(!open&&!busy)setDeleting(undefined);}}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{d('removeTitle')}</AlertDialogTitle><AlertDialogDescription>{d('removeDescription',{name:deleting?recordName(deleting):''})}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><Button type="button" variant="outline" disabled={busy} onClick={()=>setDeleting(undefined)}>{t('cancel')}</Button><Button type="button" variant="destructive" disabled={busy||!!state.pending} onClick={()=>{if(deleting)void write('delete',documentRowEditor(section,deleting,'read'));}}>{t('delete')}</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>}
  </div>;
}

function RowButton({label,icon,onClick,disabled}:{label:string;icon:ReactNode;onClick:()=>void;disabled?:boolean}) {
  return <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={label} disabled={disabled} onClick={onClick}>{icon}</Button>;
}
function Pager({page,total,onPage}:{page:number;total:number;onPage:(page:number)=>void}) {
  const t=useTranslations('app'), last=Math.max(1,Math.ceil(total/documentPageSize));
  return <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>{`${total} ${t('records', {count: total})}`}</span><div className="flex items-center gap-2"><Button type="button" variant="outline" size="sm" disabled={page<=1} onClick={()=>onPage(page-1)}>{t('previous')}</Button><span>{page} / {last}</span><Button type="button" variant="outline" size="sm" disabled={page>=last} onClick={()=>onPage(page+1)}>{t('next')}</Button></div></div>;
}

function DocumentEditorView({lookup,editor,company,onChange,onClose,onSave,canEdit,canHistory,busy,error,onError}: {
  lookup:LookupContext;editor:DocumentEditor;company?:DocumentCompany;onChange:(draft:DocumentEditor)=>void;onClose:()=>void;
  onSave:(draft:DocumentEditor,assignments?:boolean)=>Promise<void>;canEdit:boolean;canHistory:boolean;busy:boolean;error:string;onError:(e:unknown)=>string;
}) {
  const t=useTranslations('app'),d=useTranslations('documents'),r=useTranslations('resources');
  const {section,companyId,scope}=lookup;
  const [preview,setPreview]=useState<{value?:string;error?:string}>({}), [previewBusy,setPreviewBusy]=useState(false);
  const previewRequest=useRef<AbortController|null>(null);
  const [candidate,setCandidate]=useState<DocumentRef|null>(null);
  const series=section==='document-series', types=section==='document-types', companyPage=section==='document-company-settings', creating=editor.mode==='create';
  const row=editor.row, fields=documentFields(section), editDisabled=!canEdit||busy;
  const type=editor.refs.documentTypeId;
  const documentTypeId=type?.id??editor.refs.companyDocumentSettingId?.documentTypeId??(row?.documentTypeId as string|undefined);
  const contextType=type?.commercialContextType??row?.commercialContextType;
  const date=editor.previewDate??localDocumentDate();
  const assignedChanged=!sameOrganizationIds(editor.organizations.map(x=>x.id),(row?.organizationIds as string[]|undefined)??[]);
  useEffect(()=>()=>previewRequest.current?.abort(),[]);
  function invalidatePreview() {previewRequest.current?.abort();setPreview({});setPreviewBusy(false);}
  function setValue(field:string,value:unknown) {invalidatePreview();onChange({...editor,values:{...editor.values,[field]:value}});}
  function setReference(field:string,value:DocumentRef|null) {
    invalidatePreview();
    const values:Record<string,unknown>={...editor.values,[field]:value?.id??null}, refs={...editor.refs,[field]:value};
    if (field==='documentTypeId'||field==='companyDocumentSettingId') {values.defaultSeriesId=null;refs.defaultSeriesId=null;}
    if (field==='documentTypeId'&&section==='document-company-settings') {
      values.internalRegistrationEnabled=false;values.allowManualNumbering=false;
      values.numberingTrigger=value?.numberingMode==='INTERNAL'?'ON_CREATION':null;
    }
    if (field==='documentTypeId') setCandidate(null);
    onChange({...editor,values,refs,organizations:field==='documentTypeId'?[]:editor.organizations});
  }
  async function renderPreview() {
    if (!companyId || previewBusy) return;
    const command=previewCommand(companyId,editor.values,date), controller=new AbortController();
    previewRequest.current?.abort();previewRequest.current=controller;setPreviewBusy(true);
    try {const response=await api<{formattedNumber:string}>(scope(command.path),command.method,command.body,{signal:controller.signal});if(!controller.signal.aborted)setPreview({value:response.formattedNumber});}
    catch(reason){if(!controller.signal.aborted)setPreview({error:onError(reason)});}
    finally{if(!controller.signal.aborted)setPreviewBusy(false);}
  }
  const items:Array<DocumentEditor['tab']>=companyPage?['general','customization']:series?['general','organizations','preview',...(row&&canHistory?['history' as const]:[])]:['general'];
  const tab=items.includes(editor.tab)?editor.tab:'general';
  const formatReady=['code','numberFormat','numberPadding','resetPolicy','startingNumber'].every(field=>editor.values[field]);
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editDisabled && (companyPage || creating || tab==='general')) return onSave(editor);
  }
  const heading=<>{t(editor.mode==='create'?'new':editor.mode==='update'?'edit':'details')} · {row?(types&&typeof row.code==='string'&&d.has(row.code)?d(row.code):recordName(row)):r(section)}</>;
  const actions=<><Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t(canEdit?'cancel':'close')}</Button>
    {canEdit&&(companyPage||creating||tab==='general')&&<Button type="submit" disabled={busy}>{t('save')}</Button>}
    {canEdit&&!creating&&tab==='organizations'&&<Button type="button" disabled={busy||!assignedChanged} onClick={()=>void onSave(editor,true)}>{t('save')}</Button>}</>;
  const form=<form className="grid min-w-0 gap-4" noValidate onSubmit={submit}>
      {items.length>1&&<div role="tablist" className="flex flex-wrap gap-1 border-b" aria-label={r(section)}>{items.map((item,index)=><Button key={item} type="button" id={`document-tab-${item}`} role="tab" aria-controls={`document-panel-${item}`} aria-selected={tab===item} tabIndex={tab===item?0:-1} variant={tab===item?'secondary':'ghost'} size="sm" disabled={busy}
        onClick={()=>onChange({...editor,tab:item})} onKeyDown={event=>{const target=event.key==='Home'?0:event.key==='End'?items.length-1:event.key==='ArrowRight'?(index+1)%items.length:event.key==='ArrowLeft'?(index+items.length-1)%items.length:-1;if(target>=0){event.preventDefault();document.getElementById(`document-tab-${items[target]}`)?.focus();onChange({...editor,tab:items[target]});}}}>{d(item)}</Button>)}</div>}
      {error&&<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      <div id={`document-panel-${tab}`} role={items.length>1?'tabpanel':undefined} aria-labelledby={items.length>1?`document-tab-${tab}`:undefined} className="grid min-w-0 gap-3">
        {tab==='general' && (types&&row ? <dl className="grid gap-3 sm:grid-cols-2">{[...sections['document-types'],'description','isSystem'].map(field=><div key={field}><dt className="font-medium">{d(field)}</dt><dd>{typeof row[field]==='boolean'?t(row[field]?'enabled':'disabled'):field==='name'&&d.has(String(row.code))?d(String(row.code)):row[field]&&d.has(String(row[field]))&&field!=='code'?d(String(row[field])):String(row[field]??'—')}</dd></div>)}</dl> : <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {companyPage&&company&&<div className="grid gap-1.5"><Label htmlFor="document-setting-company" required>{d('companyId')}</Label><Input id="document-setting-company" value={[company.code,company.name].filter(Boolean).join(' · ')} disabled/></div>}
          {fields.map(field=>{
          const id=`document-${field}`, value=String(editor.values[field]??''), kind=refFields[field];
          const identity=isDocumentIdentity(section,field), numberingMode=type?.numberingMode??row?.numberingMode;
          const protocol=editor.values.internalRegistrationEnabled===true;
          const usesSeries=section!=='document-company-settings'||numberingMode==='INTERNAL'||numberingMode==='EXTERNAL'&&protocol;
          if (switches.has(field)) {
            const disabled=editDisabled||field==='internalRegistrationEnabled'&&numberingMode!=='EXTERNAL'||field==='allowManualNumbering'&&!usesSeries;
            return <div className="flex items-center justify-between gap-3 rounded-md border p-3 sm:col-span-2" key={field}><Label htmlFor={id}>{d(field)}</Label><Switch id={id} disabled={disabled} checked={editor.values[field]===true} onCheckedChange={value=>{
              if (disabled) return;
              if(field==='internalRegistrationEnabled'&&!value) {invalidatePreview();onChange({...editor,values:{...editor.values,internalRegistrationEnabled:false,defaultSeriesId:null,allowManualNumbering:false,numberingTrigger:null},refs:{...editor.refs,defaultSeriesId:null}});}
              else if(field==='internalRegistrationEnabled') {invalidatePreview();onChange({...editor,values:{...editor.values,internalRegistrationEnabled:true,numberingTrigger:'ON_CREATION'}});}
              else setValue(field,value);
            }}/></div>;
          }
          if(kind) return <Reference key={field} lookup={lookup} field={field} kind={kind} value={editor.refs[field]} required={identity}
            disabled={editDisabled||identity&&!creating||field==='defaultSeriesId'&&(!documentTypeId||!usesSeries)} initialize={identity&&creating}
            documentTypeId={field==='defaultSeriesId'?documentTypeId:undefined} onChange={value=>{if(!editDisabled&&(!identity||creating))setReference(field,value);}}/>;
          if(choices[field]) {
            const required=field==='resetPolicy'||field==='numberingTrigger'&&usesSeries;
            return <EnumField key={field} id={id} label={d(field)} value={value} required={required} disabled={editDisabled||!required} options={choices[field]} optionLabel={d} onChange={value=>setValue(field,value)}/>;
          }
          const required=!field.startsWith('valid'), numeric=nums.has(field);
          return <div key={field} className={`grid min-w-0 gap-1.5 ${field==='numberFormat'?'sm:col-span-2':''}`}><Label htmlFor={id} required={required}>{d(field)}</Label><Input id={id} type={field.startsWith('valid')?'date':'text'} inputMode={numeric?'numeric':undefined} className={numeric?'text-right':undefined}
            required={required} maxLength={field==='name'?150:field==='code'?50:field==='numberFormat'?255:undefined} value={value} disabled={editDisabled} onChange={event=>setValue(field,event.target.value)}/></div>;
        })}</div>)}
        {tab==='customization'&&companyPage&&<CustomizationFields lookup={lookup} editor={editor} disabled={editDisabled} onChange={onChange}/>}
        {tab==='organizations' && (contextType==='SALES'||contextType==='PURCHASE' ? <>
          {editor.organizations.length===0&&<p className="text-sm text-muted-foreground">{d('sharedSeries')}</p>}
          {editor.organizations.length>0&&<Table><TableHeader><TableRow><TableHead>{d('name')}</TableHead><TableHead>{d('code')}</TableHead>{canEdit&&<TableHead kind="actions">{t('actions')}</TableHead>}</TableRow></TableHeader><TableBody>{editor.organizations.map(item=><TableRow key={item.id}><TableCell>{item.name||'—'}</TableCell><TableCell>{item.code||'—'}</TableCell>{canEdit&&<TableCell kind="actions"><RowButton label={d('removeOrganization',{name:item.name})} icon={<X size={16}/>} disabled={busy} onClick={()=>onChange({...editor,organizations:editor.organizations.filter(org=>org.id!==item.id)})}/></TableCell>}</TableRow>)}</TableBody></Table>}
          {canEdit&&<div className="flex items-end gap-2"><div className="min-w-0 flex-1"><Reference lookup={lookup} field={contextType==='SALES'?'salesOrganizationId':'purchasingOrganizationId'} kind={contextType==='SALES'?'sales-organizations':'purchasing-organizations'} value={candidate} siteId={(creating?editor.values.siteId:row?.siteId) as string|undefined} onChange={setCandidate} disabled={busy}/></div><RowButton label={d('addOrganization')} icon={<Plus size={16}/>} disabled={!candidate||busy||editor.organizations.some(item=>item.id===candidate.id)} onClick={()=>{if(candidate){onChange({...editor,organizations:[...editor.organizations,candidate]});setCandidate(null);}}}/></div>}
        </>:<p className="text-sm text-muted-foreground">{d('noCommercialContext')}</p>)}
        {tab==='preview'&&<><div className="flex flex-wrap items-end gap-2"><div className="grid gap-1.5"><Label htmlFor="document-preview-date" required>{d('previewDate')}</Label><Input id="document-preview-date" type="date" required value={date} onChange={event=>{invalidatePreview();onChange({...editor,previewDate:event.target.value});}}/></div><Button type="button" variant="outline" disabled={!formatReady||!date||previewBusy||busy} onClick={()=>void renderPreview()}>{d('preview')}</Button></div>
          <div className="text-sm text-muted-foreground">{d('formatTokens')}: <code>{'{code} {yyyy} {MM} {seq}'}</code></div>{preview.value&&<p role="status" className="font-mono font-semibold">{preview.value}</p>}{preview.error&&<Alert variant="destructive"><AlertDescription>{preview.error}</AlertDescription></Alert>}</>}
        {tab==='history'&&row&&companyId&&<SeriesHistory key={row.id} scope={scope} companyId={companyId} id={row.id}/>}
      </div>
      {companyPage ? canEdit && <div className="flex flex-wrap justify-end gap-2">{actions}</div> : <DialogFooter>{actions}</DialogFooter>}
    </form>;
  if(companyPage) return <section data-document-company-settings-editor aria-labelledby="document-company-settings-title" className="grid min-w-0 gap-4">
    <Button type="button" variant="outline" className="justify-self-start" disabled={busy} onClick={onClose}><ChevronLeft aria-hidden="true"/>{r(section)}</Button>
    <h1 id="document-company-settings-title" className="break-words text-2xl font-semibold">{heading}</h1>
    <Card className="min-w-0 p-4">{form}</Card>
  </section>;
  return <Dialog open onOpenChange={open=>{if(!open&&!busy)onClose();}}><DialogContent className="w-[calc(100%-2rem)] sm:max-w-3xl" aria-describedby={undefined}>
    <DialogHeader><DialogTitle>{heading}</DialogTitle></DialogHeader>{form}
  </DialogContent></Dialog>;
}

function SeriesHistory({scope,companyId,id}:{scope:DocumentScope;companyId:string;id:string}) {
  const t=useTranslations('app'), d=useTranslations('documents');
  const [page,setPage]=useState(1),[data,setData]=useState<DocumentPage<DocumentRow>>(),[error,setError]=useState('');
  useEffect(()=>{const ctl=new AbortController();setData(undefined);setError('');
    void api<DocumentPage<DocumentRow>>(scope(documentPath('document-sequences',{companyId,seriesId:id,page,pageSize:documentPageSize})),'GET',undefined,{signal:ctl.signal})
      .then(result=>{if(!ctl.signal.aborted)setData(result);}).catch(()=>{if(!ctl.signal.aborted)setError(d('lookupError'));});return()=>ctl.abort();
  },[scope,companyId,id,page,d]);
  return <><Table><TableHeader><TableRow><TableHead>{d('periodKey')}</TableHead><TableHead kind="number">{d('lastNumber')}</TableHead></TableRow></TableHeader><TableBody>
    {data?.items.length?data.items.map(row=><TableRow key={row.id}><TableCell>{String(row.periodKey)}</TableCell><TableCell kind="number">{String(row.lastNumber)}</TableCell></TableRow>):<TableRow><TableCell colSpan={2}><div className="sticky left-0 w-[min(100%,calc(100vw-4.5rem))] text-center text-muted-foreground" role="status">{error||t(data?'empty':'loading')}</div></TableCell></TableRow>}
  </TableBody></Table>{data&&<Pager page={page} total={data.total} onPage={setPage}/>}</>;
}

type SimulationResult={seriesCode?:string;formattedNumber?:string;periodKey?:string;sequenceNumber?:number;source:string};
function Simulation({lookup,value,onChange,onError}:{lookup:LookupContext;value?:SimulationDraft;onChange:(value:SimulationDraft)=>void;onError:(reason:unknown)=>string}) {
  const d=useTranslations('documents');
  const draft=value??{date:localDocumentDate(),role:'DOCUMENT_NUMBER'};
  const [result,setResult]=useState<SimulationResult>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  function change(update:Partial<SimulationDraft>){request.current?.abort();setBusy(false);setResult(undefined);setError('');onChange({...draft,...update});}
  const sales=draft.type?.commercialContextType==='SALES', purchasing=draft.type?.commercialContextType==='PURCHASE';
  const allowed=!!draft.type&&!!draft.date&&(!sales||!!draft.sales)&&(!purchasing||!!draft.purchasing);
  async function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!allowed||busy||!lookup.companyId)return;
    const ctl=new AbortController();request.current?.abort();request.current=ctl;setBusy(true);setError('');setResult(undefined);
    const command=simulationCommand(lookup.companyId,draft);
    try{const response=await api<SimulationResult>(lookup.scope(command.path),command.method,command.body,{signal:ctl.signal});if(!ctl.signal.aborted)setResult(response);}
    catch(reason){if(!ctl.signal.aborted)setError(onError(reason));}finally{if(!ctl.signal.aborted)setBusy(false);}
  }
  return <><Card className="p-4"><form className="grid min-w-0 gap-3 sm:grid-cols-2" onSubmit={event=>void submit(event)}>
    <Reference lookup={lookup} kind="types" field="documentTypeId" value={draft.type} required initialize onChange={type=>change({type:type??undefined,sales:undefined,purchasing:undefined,site:undefined,series:undefined,role:'DOCUMENT_NUMBER'})}/>
    <div className="grid gap-1.5"><Label htmlFor="document-date" required>{d('documentDate')}</Label><Input id="document-date" type="date" required value={draft.date} onChange={event=>change({date:event.target.value})}/></div>
    <Reference lookup={lookup} kind="sites" field="siteId" value={draft.site} onChange={site=>change({site:site??undefined,purchasing:undefined,series:undefined})}/>
    {sales&&<Reference lookup={lookup} kind="sales-organizations" field="salesOrganizationId" value={draft.sales} required initialize onChange={sales=>change({sales:sales??undefined,series:undefined})}/>}
    {purchasing&&<Reference lookup={lookup} kind="purchasing-organizations" field="purchasingOrganizationId" value={draft.purchasing} siteId={draft.site?.id} required initialize onChange={purchasing=>change({purchasing:purchasing??undefined,series:undefined})}/>}
    <EnumField id="document-number-role" label={d('numberRole')} required value={draft.role} options={draft.type?.numberingMode==='EXTERNAL'?['DOCUMENT_NUMBER','INTERNAL_REGISTRATION']:['DOCUMENT_NUMBER']} optionLabel={d} onChange={role=>change({role,series:undefined})}/>
    {(draft.type?.numberingMode==='INTERNAL'||draft.role==='INTERNAL_REGISTRATION')&&<Reference lookup={lookup} kind="series" field="requestedSeriesId" value={draft.series} documentTypeId={draft.type?.id} siteId={draft.site?.id} onChange={series=>change({series:series??undefined})}/>}
    <div className="sm:col-span-2"><Button type="submit" disabled={!allowed||busy}>{d('simulate')}</Button></div>
  </form></Card>{error&&<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
  {result&&<Card className="p-4" role="status"><dl className="grid gap-2 sm:grid-cols-3">{([['source',d.has(result.source)?d(result.source):result.source],['seriesId',result.seriesCode],['periodKey',result.periodKey],['sequenceNumber',result.sequenceNumber],['formattedNumber',result.formattedNumber??d('noNumber')]] as const).map(([field,text])=>text!=null&&<div key={field}><dt className="text-sm text-muted-foreground">{d(field)}</dt><dd className="font-medium">{text}</dd></div>)}</dl></Card>}</>;
}
