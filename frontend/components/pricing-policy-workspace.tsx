"use client";

import {useId, useState, type ReactNode} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {AuditChangeDetails, AuditChangesTitle, type AuditChange} from '@/components/audit-change-details';
import {Archive, ChevronLeft, CircleCheck, CircleMinus, Eye, Pencil, Plus, RefreshCw, Trash2} from 'lucide-react';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {FilterBar} from '@/components/ui/filter-bar';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {api} from '@/lib/api';
import {can, pricingPermission, type Session} from '@/lib/model';
import {companyAllows, directions, priceStatuses, pricingKey, type Lookups, type Page, type PriceStatus} from '@/lib/pricing';
import {at, conditions, parameters, policies, policiesPath, referenceLabel, type RecordRow} from '@/lib/pricing-policy';
import {Choice, EditorDialog, Field, Paging, PendingReview, useCommand, useRead, useRecovery, type Command, type Scope} from './pricing-policy-controls';
import {PricingConditions} from './pricing-conditions';

type Draft = {kind: 'record' | 'group'; base?: RecordRow; values: Record<string, string>; action?: string};
type State = {search: string; company: string; status?: PriceStatus | ''; page: number; expanded: boolean; selected?: string; mode?: 'view' | 'edit'; tab?: 'general' | 'groups' | 'conditions' | 'audit'; draft?: Draft; generalDraft?: Draft; groupPage?: number; auditPage?: number};
type Audit = {id: string; action: string; actor_name: string | null; created_at: string; object_name?: string | null; object_code?: string | null; changes?: AuditChange[] | null};
type Props = {heading: ReactNode; parentBack: ReactNode; session: Session; tenant: string; scope: Scope; onError: (error: unknown) => string};

export function PricingPolicyWorkspace({heading, parentBack, session, tenant, scope, onError}: Props) {
  const t = useTranslations('pricingPolicy'), r = useTranslations('resources'), a = useTranslations('app'), locale = useLocale(), descriptionId = useId();
  const pricing = useTranslations('pricing');
  const key = pricingKey(session.id, tenant, policies);
  const [state, patch] = useRecovery<State>(key, {search: '', company: '', page: 1, expanded: false});
  const [revision, setRevision] = useState(0);
  const write = useCommand(scope, `${key}:pending`, onError);
  const listRoot = policiesPath;
  const lookups = useRead<Lookups>(scope, tenant ? '/pricing/lookups' : undefined, revision);
  const companyAllowsAction = (actor: Session, refs: Lookups | undefined, resource: string, action: string, company?: string) => can(actor, resource, action) && companyAllows(refs?.companies.find(row => row.id === company), pricingPermission(resource, action));
  const grant = (resource: string, action: string, company?: string) => companyAllowsAction(session, lookups?.data, resource, action, company);
  const readable = (company?: string) => grant(policies, 'read', company) || grant(conditions, 'read', company);
  const companies = (lookups?.data?.companies ?? []).filter(row => readable(row.id));
  const eligible = !!tenant && !!lookups?.data && (!state.company || readable(state.company)) && companies.length > 0;
  const root = state.selected ? at(listRoot, state.selected) : undefined;
  const createDraft = state.draft?.kind === 'record' && !state.draft.base && !state.draft.action ? state.draft : undefined;
  const policyPage = !!state.selected || !!createDraft;
  const status = state.status ?? '';
  const page = useRead<Page<RecordRow>>(scope, eligible && !policyPage ? `${listRoot}?${parameters({search: state.search.trim(), companyId: state.company, status, page: state.status === undefined ? 1 : state.page, pageSize: 25})}` : undefined, revision, true);
  const detail = useRead<RecordRow>(scope, eligible ? root : undefined, revision);
  const record = detail?.data;
  const canGeneral = !!record && grant(policies, 'read', record.company_id);
  const canConditions = !!record && grant(conditions, 'read', record.company_id);
  const canViewGroups = !!record && (canGeneral || canConditions);
  const editMode = state.mode !== 'view' && record?.status !== 'ARCHIVED';
  const canEditGeneral = canGeneral && editMode && grant(policies, 'update', record?.company_id);
  const canEdit = (row: RecordRow) => row.status !== 'ARCHIVED' && (grant(policies, 'read', row.company_id) && grant(policies, 'update', row.company_id) || grant(conditions, 'read', row.company_id) && ['create','update','delete','publish','close','cancel'].some(action => grant(conditions, action, row.company_id)));
  const tabs = [...(canGeneral ? ['general'] as const : []), ...(canViewGroups ? ['groups'] as const : []), ...(canConditions ? ['conditions'] as const : []), ...(canGeneral ? ['audit'] as const : [])];
  const tab = tabs.includes(state.tab!) ? state.tab : tabs[0];
  const groups = useRead<Page<RecordRow>>(scope, root && canViewGroups && (tab === 'groups' || tab === 'conditions') ? `${root}/groups?${parameters({page: tab === 'groups' ? state.groupPage ?? 1 : 1, pageSize: 25})}` : undefined, revision);
  const audit = useRead<Page<Audit>>(scope, root && canGeneral && tab === 'audit' ? `${root}/audit?${parameters({page: state.auditPage ?? 1, pageSize: 25})}` : undefined, revision);
  const editor = state.draft;
  const bump = () => setRevision(value => value + 1);
  const canWrite = can(session, policies, 'create');
  const newCompanies = companies.filter(row => grant(policies, 'read', row.id) && grant(policies, 'create', row.id));
  const actions = (row: RecordRow) => row.status === 'ARCHIVED' ? [] : row.status === 'ACTIVE' ? ['deactivate', 'archive'] : ['activate', 'archive'];
  const icons = {activate: CircleCheck, deactivate: CircleMinus, archive: Archive};
  const busy = write.busy || write.pending;
  const launch = (kind: Draft['kind'], base?: RecordRow, action?: string) => {
    if (busy || editor) return;
    write.clear();
    const values = kind === 'group' ? {name: base?.name ?? '', code: base?.code ?? '', sequence: base?.sequence === undefined ? '' : String(base.sequence), selection_strategy: base?.selection_strategy ?? 'EXCLUSIVE', calculation_base: base?.calculation_base ?? 'BASE_PRICE'} : {name: base?.name ?? '', code: base?.code ?? '', description: base?.description ?? '', company_id: base?.company_id ?? (newCompanies.find(row => row.id === state.company) ?? newCompanies[0])?.id ?? '', direction: base?.direction ?? directions[0]};
    patch({draft: {kind, base, values: Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), action}});
  };
  function update(values: Record<string, string>) {
    if (!editor || busy) return;
    patch({draft: {...editor, values: {...editor.values, ...values}}});
  }
  const close = () => {if (!busy) {patch({draft: undefined}); write.clear();}};
  const policyDraft = (row: RecordRow): Draft => ({kind: 'record', base: row, values: {name: row.name, code: row.code ?? '', description: row.description ?? '', company_id: row.company_id ?? '', direction: row.direction ?? directions[0]}});
  const general = state.generalDraft?.base?.id === record?.id ? state.generalDraft : undefined;
  const generalValues = general?.values ?? (record ? policyDraft(record).values : undefined);
  const generalStale = !!general && !!record && general.base?.version !== record.version;
  const openPolicy = (row: RecordRow, mode: 'view' | 'edit') => {
    if (busy) return;
    write.clear();
    patch({selected: row.id, mode, tab: undefined, groupPage: 1, auditPage: 1, draft: undefined, generalDraft: undefined});
  };
  const closePolicy = () => {if (!busy && !editor) {patch({selected: undefined, mode: undefined, tab: undefined, generalDraft: undefined}); write.clear();}};
  const updateGeneral = (values: Record<string, string>) => {
    if (!record || !canEditGeneral || busy || generalStale || write.stale) return;
    const draft = general ?? policyDraft(record);
    patch({generalDraft: {...draft, values: {...draft.values, ...values}}});
  };
  const editCompany = editor?.kind === 'group' ? record?.company_id : editor?.values.company_id;
  const operation = editor?.kind === 'group' ? 'update' : editor?.action || (editor?.base ? 'update' : 'create');
  const authorized = !!editor && grant(policies, 'read', editCompany) && grant(policies, operation, editCompany) && (editor.kind !== 'group' || !!record && record.status !== 'ARCHIVED');
  const archive = editor?.base?.status === 'ARCHIVED';
  const baseline = editor?.kind === 'group' ? groups?.data?.items.find(row => row.id === editor?.base?.id) : state.selected ? record : page?.data?.items.find(row => row.id === editor?.base?.id);
  const staleDraft = !!editor?.base && !!baseline && baseline.version !== editor.base.version;
  const writable = authorized && !archive && !write.stale && !staleDraft;
  async function fresh(resource: string, action: string, company?: string) {
    const actor = await api<Session>('/session');
    if (actor.id !== session.id || actor.mustChangePassword || actor.isSuperAdmin !== session.isSuperAdmin || !actor.isSuperAdmin && actor.tenantId !== tenant) return false;
    const refs = await api<Lookups>(scope('/pricing/lookups'));
    const read = companyAllowsAction(actor, refs, resource, 'read', company);
    return read && companyAllowsAction(actor, refs, resource, action, company);
  }
  function submit(draft = editor, main = false) {
    if (!draft || (main ? !canEditGeneral || generalStale || write.stale : !writable)) return;
    const {base, values, action, kind} = draft;
    const group = kind === 'group';
    if (group && !root) return;
    const collection = group ? `${root}/groups` : listRoot;
    const target = base ? at(collection, base.id) : collection;
    const version = base ? {expected_version: base.version} : {};
    let command: Command;
    if (action === 'delete') command = {path: `${target}?${parameters({expected_version: base!.version})}`, method: 'DELETE', read: `${collection}?${parameters({search: base?.code ?? '', page: 1, pageSize: 100})}`, verify: value => Array.isArray((value as {items?: RecordRow[]})?.items) && !(value as {items: RecordRow[]}).items.some(row => row.id === base?.id)};
    else if (action) command = {path: `${target}/${action}`, method: 'POST', body: version, read: target, verify: (value, accepted) => {const row = value as RecordRow; return row?.id === base?.id && row.version === base!.version + 1 && row.status === (accepted as RecordRow)?.status && row.status === ({activate: 'ACTIVE', deactivate: 'INACTIVE', archive: 'ARCHIVED'} as Record<string, string>)[action];}};
    else {
      if (!values.name.trim() || !values.code.trim()) return;
      const names = {name: values.name.trim(), code: values.code.trim()};
      const description = values.description?.trim() || null;
      const sequence = Number(values.sequence);
      if (group && (!/^-?\d+$/.test(values.sequence) || !Number.isInteger(sequence) || sequence < -2147483648 || sequence > 2147483647)) return;
      const fields = group ? {...names, sequence, selection_strategy: values.selection_strategy, calculation_base: values.calculation_base} : {...names, description, direction: values.direction, ...(!base ? {company_id: values.company_id} : {})};
      command = {path: target, method: base ? 'PUT' : 'POST', body: {...fields, ...version}, read: group ? `${collection}?${parameters({search: names.code, page: 1, pageSize: 100})}` : base ? target : undefined, verify: (value, accepted) => {
        const result = accepted as RecordRow;
        const observed = group ? (value as {items?: RecordRow[]})?.items?.find(row => row.id === result?.id) : value as RecordRow;
        return !!result?.id && observed?.id === result.id && observed.version === (base ? base.version + 1 : 1) && observed.code === names.code && observed.name === names.name;
      }};
    }
    return write.execute(command, () => fresh(policies, main ? 'update' : operation, main ? base?.company_id : editCompany), () => {patch(main ? {generalDraft: undefined} : {draft: undefined}); bump();});
  }
  const option = (value: string) => ({id: value, label: t(value)});
  const actionButton = (label: string, Icon: typeof Eye, onClick: () => void) => <Button type="button" variant="ghost" size="icon" className="size-8" title={label} aria-label={label} disabled={busy} onClick={onClick}><Icon aria-hidden="true"/></Button>;
  const statuses = (row: RecordRow) => row.status ? <Badge variant={row.status === 'ACTIVE' ? 'default' : 'secondary'}>{t(row.status)}</Badge> : '—';
  const issue = write.error || (write.pending && !write.busy ? write.pendingMessage : '');
  const resultError = [lookups, page, detail, groups, audit].find(result => result && result.error)?.error;
  const columnCount = 6;
  function generalForm(values: Record<string, string>, change: (values: Record<string, string>) => void, disabled: boolean, create: boolean) {
    return <form id="pricing-policy-general" className="grid min-w-0 gap-4" onSubmit={event => {event.preventDefault(); if (!disabled) void (create ? submit() : submit(general, true));}}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('name')} required value={values.name} maxLength={150} disabled={disabled} onChange={name => change({name})}/>
        <Field label={t('code')} required value={values.code} maxLength={50} disabled={disabled} onChange={code => change({code})}/>
        <Choice label={t('company')} required value={values.company_id} disabled={!create || disabled} options={(create ? newCompanies : companies).map(row => ({id: row.id, label: row.name}))} onChange={company_id => change({company_id})}/>
        <Choice label={t('direction')} required value={values.direction} disabled={disabled || !!record?.first_activated_at} options={directions.map(option)} onChange={direction => change({direction})}/>
      </div>
      <div className="grid gap-1.5"><Label htmlFor={descriptionId}>{t('description')}</Label><Textarea id={descriptionId} value={values.description} readOnly={disabled} onChange={event => change({description: event.target.value})}/></div>
      {(create || canEditGeneral) && <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy || (!create && !!editor)} onClick={create ? close : closePolicy}>{a('cancel')}</Button>
        <Button type="submit" disabled={disabled || !values.name.trim() || !values.code.trim() || (!create && !general)}>{a('save')}</Button>
      </div>}
    </form>;
  }
  return <div className="grid min-w-0 gap-4" data-pricing-phase-three={policies}>
    {!policyPage && <>
    <div>{parentBack}</div>
    <div className="page-heading">{heading}<div className="flex shrink-0 flex-wrap justify-end gap-2"><Button type="button" variant="outline" size="icon" aria-label={a('refresh')} title={a('refresh')} disabled={busy} onClick={bump}><RefreshCw aria-hidden="true"/></Button>{canWrite && newCompanies.length > 0 && <Button type="button" onClick={() => launch('record')} disabled={busy}><Plus aria-hidden="true"/>{a('new')}</Button>}</div></div>
    {!state.selected && !editor && <PendingReview write={write} refresh={bump} done={bump}/>}
    {issue && !state.selected && !editor && <Alert variant="destructive"><AlertDescription>{issue}</AlertDescription></Alert>}
    {resultError !== undefined && !state.selected && <Alert variant="destructive"><AlertDescription>{t('loadError')}</AlertDescription></Alert>}
    <Card className="min-w-0 gap-0 overflow-hidden py-0">
      <FilterBar id="pricing-phase-three-filters" expanded={state.expanded} onExpandedChange={expanded => patch({expanded})} fields={[
        {key: 'search', minWidth: 155, grow: true, content: <Field label={a('search')} value={state.search} maxLength={150} onChange={search => patch({search, page: 1})}/>},
        {key: 'company', minWidth: 160, content: <Choice label={t('company')} value={state.company || '__all__'} options={[{id: '__all__', label: t('allCompanies')}, ...companies.map(row => ({id: row.id, label: row.name}))]} onChange={company => patch({company: company === '__all__' ? '' : company, page: 1})}/>},
        {key: 'status', minWidth: 135, content: <Choice label={t('status')} value={status || '__all__'} options={[{id: '__all__', label: pricing('allStatuses')}, ...priceStatuses.map(id => ({id, label: t(id)}))]} onChange={value => patch({status: priceStatuses.find(id => id === value) ?? '', page: 1})}/>},
      ]}/>
      <div className="table-scroll"><Table aria-busy={eligible && !page}><TableHeader><TableRow><TableHead>{t('code')}</TableHead><TableHead>{t('name')}</TableHead><TableHead>{t('company')}</TableHead><TableHead>{t('direction')}</TableHead><TableHead kind="status">{t('status')}</TableHead><TableHead kind="actions" className="w-36">{a('actions')}</TableHead></TableRow></TableHeader><TableBody>{!page?.data?.items.length && <TableRow><TableCell colSpan={columnCount}><p className="table-empty" role="status">{resultError !== undefined ? '—' : !eligible || page?.data ? a('empty') : a('loading')}</p></TableCell></TableRow>}{page?.data?.items.map(row => <TableRow key={row.id}><TableCell>{row.code}</TableCell><TableCell className="primary-cell">{row.name}</TableCell><TableCell>{companies.find(company => company.id === row.company_id)?.name ?? '—'}</TableCell><TableCell>{t(row.direction ?? 'unavailable')}</TableCell><TableCell kind="status">{statuses(row)}</TableCell><TableCell kind="actions" className="w-36"><div className="flex justify-center">{actionButton(`${a('details')} ${referenceLabel(row)}`, Eye, () => openPolicy(row, 'view'))}{canEdit(row) && actionButton(`${t('edit')} ${referenceLabel(row)}`, Pencil, () => openPolicy(row, 'edit'))}{actions(row).map(action => (grant(policies, 'read', row.company_id) && grant(policies, action, row.company_id)) && <span key={action}>{actionButton(`${t(action)} ${referenceLabel(row)}`, icons[action as keyof typeof icons], () => launch('record', row, action))}</span>)}</div></TableCell></TableRow>)}</TableBody></Table></div>
      <div className="border-t p-4 empty:hidden"><Paging data={page?.data} onPage={page => patch({page, status})}/></div>
    </Card>
    </>}
    {policyPage && <section data-pricing-policy-editor aria-labelledby="pricing-policy-page-title" className="min-w-0 space-y-4">
      <Button type="button" variant="outline" disabled={busy || (!createDraft && !!editor)} onClick={createDraft ? close : closePolicy}><ChevronLeft aria-hidden="true"/>{t('backToPolicies')}</Button>
      <h2 id="pricing-policy-page-title" className="text-2xl font-semibold">{createDraft ? t('newPolicy') : record?.name ?? r(policies)}</h2>
      {!createDraft && <div className="flex flex-wrap items-center gap-2">{record ? <><span>{record.code} · {t(record.direction ?? 'unavailable')}</span>{statuses(record)}</> : <p role="status">{resultError !== undefined ? t('loadError') : a('loading')}</p>}</div>}
      {(createDraft || !editor) && <PendingReview write={write} refresh={bump} done={() => {patch(createDraft ? {draft: undefined} : {generalDraft: undefined}); bump();}}/>}
      {(createDraft || !editor) && (issue || generalStale || (createDraft && resultError !== undefined)) && <Alert variant="destructive"><AlertDescription>{issue || (generalStale ? t('stale') : t('loadError'))}</AlertDescription></Alert>}
      {createDraft && generalForm(createDraft.values, update, busy || !writable, true)}
      {record && canViewGroups && <>
      <div role="tablist" aria-label={record.name} className="flex flex-wrap gap-2 border-b pb-2">{tabs.map((value, index) => <Button key={value} type="button" role="tab" id={`pricing-policy-tab-${value}`} aria-selected={tab === value} aria-controls={`pricing-policy-panel-${value}`} tabIndex={value === tab ? 0 : -1} variant={tab === value ? 'default' : 'ghost'} onClick={() => patch({tab: value})} onKeyDown={event => {const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : event.key === 'ArrowRight' ? tabs[(index+1)%tabs.length] : event.key === 'ArrowLeft' ? tabs[(index+tabs.length-1)%tabs.length] : undefined; if (next) {event.preventDefault(); patch({tab: next}); document.getElementById(`pricing-policy-tab-${next}`)?.focus();}}}>{t(value)}</Button>)}</div>
      {tab && <div role="tabpanel" id={`pricing-policy-panel-${tab}`} aria-labelledby={`pricing-policy-tab-${tab}`} className="grid min-w-0 gap-4">
        {tab === 'general' && generalValues && generalForm(generalValues, updateGeneral, !canEditGeneral || busy || generalStale || write.stale, false)}
        {tab === 'groups' && <>
          {canEditGeneral && <Button type="button" variant="outline" className="justify-self-end" disabled={busy} onClick={() => launch('group')}><Plus aria-hidden="true"/>{t('newGroup')}</Button>}
          <Card className="min-w-0 gap-0 overflow-hidden py-0">
            <Table><TableHeader><TableRow><TableHead>{t('code')}</TableHead><TableHead>{t('name')}</TableHead><TableHead kind="number">{t('sequence')}</TableHead><TableHead>{t('strategy')}</TableHead><TableHead>{t('base')}</TableHead>{canEditGeneral && <TableHead kind="actions" className="w-24">{a('actions')}</TableHead>}</TableRow></TableHeader>
              <TableBody>{!groups?.data?.items.length && <TableRow><TableCell colSpan={canEditGeneral ? 6 : 5} className="py-4 text-center text-muted-foreground">{groups?.data ? a('empty') : groups?.error ? t('loadError') : a('loading')}</TableCell></TableRow>}
              {groups?.data?.items.map(group => <TableRow key={group.id}><TableCell>{group.code}</TableCell><TableCell>{group.name}</TableCell><TableCell kind="number">{group.sequence}</TableCell><TableCell>{t(group.selection_strategy ?? 'EXCLUSIVE')}</TableCell><TableCell>{t(group.calculation_base ?? 'BASE_PRICE')}</TableCell>{canEditGeneral && <TableCell kind="actions"><div className="flex justify-center">{actionButton(`${t('edit')} ${referenceLabel(group)}`, Pencil, () => launch('group', group))}{!group.first_published_at && actionButton(`${t('delete')} ${referenceLabel(group)}`, Trash2, () => launch('group', group, 'delete'))}</div></TableCell>}</TableRow>)}</TableBody>
            </Table>
            <div className="border-t p-3 empty:hidden"><Paging data={groups?.data} onPage={groupPage => patch({groupPage})}/></div>
          </Card>
        </>}
        {tab === 'conditions' && root && (groups?.data ? <PricingConditions key={`${record.id}:${editMode}`} policy={record} root={root} groups={groups.data.items} scope={scope} storageKey={`${key}:${record.id}:conditions${editMode ? '' : ':view'}`} grant={action => (action === 'read' || editMode) && grant(conditions, action, record.company_id)} fresh={action => editMode ? fresh(conditions, action, record.company_id) : Promise.resolve(false)} onError={onError}/> : <p role="status">{groups?.error ? t('loadError') : a('loading')}</p>)}
        {tab === 'audit' && <><div className="overflow-x-auto"><Table><TableHeader><TableRow>{['when', 'action', 'actor', 'object'].map(field => <TableHead key={field}>{t(field)}</TableHead>)}<TableHead><AuditChangesTitle/></TableHead></TableRow></TableHeader><TableBody>{!audit?.data?.items.length && <TableRow><TableCell colSpan={5}>{audit?.data ? a('empty') : audit?.error ? '—' : a('loading')}</TableCell></TableRow>}{audit?.data?.items.map(row => <TableRow key={row.id}><TableCell>{new Intl.DateTimeFormat(locale, {dateStyle: 'short', timeStyle: 'short'}).format(new Date(row.created_at))}</TableCell><TableCell>{t.has(`audit_${row.action}`) ? t(`audit_${row.action}`) : t('audit_other')}</TableCell><TableCell>{row.actor_name || t('unavailable')}</TableCell><TableCell>{[row.object_code, row.object_name].filter(Boolean).join(' · ') || t('unavailable')}</TableCell><TableCell><AuditChangeDetails changes={row.changes} fieldLabel={field => t.has(field) ? t(field) : ''} formatValue={(field, value) => field === 'value' && typeof value === 'string' ? `${locale === 'it' ? value.replace('.', ',') : value}%` : typeof value === 'string' && /^[A-Z_]+$/.test(value) && ['status','condition_type','direction','selection_strategy','calculation_base'].includes(field) && t.has(value) ? t(value) : undefined}/></TableCell></TableRow>)}</TableBody></Table></div><Paging data={audit?.data} onPage={auditPage => patch({auditPage})}/></>}
      </div>}
      </>}
    </section>}
    {editor && !createDraft && <EditorDialog title={t(editor.action || (editor.base ? 'edit' : 'newGroup'))} description={editor.action ? t('confirm', {name: editor.base ? referenceLabel(editor.base) : ''}) : undefined} close={close} busy={busy} onSubmit={writable ? () => submit() : undefined} submit={editor.action ? t(editor.action) : undefined}>
      <PendingReview write={write} refresh={bump} done={() => {patch({draft: undefined}); bump();}}/>
      {(issue || staleDraft) && <Alert variant="destructive"><AlertDescription>{issue || t('stale')}</AlertDescription></Alert>}
      {editor.kind === 'group' && !editor.action && <>
        <div className="grid gap-3 sm:grid-cols-2"><Field required label={t('name')} value={editor.values.name} maxLength={150} disabled={busy || !writable} onChange={name => update({name})}/><Field required label={t('code')} value={editor.values.code} maxLength={50} disabled={busy || !writable} onChange={code => update({code})}/></div>
        <div className="grid gap-3 sm:grid-cols-3"><Field required label={t('sequence')} value={editor.values.sequence} inputMode="numeric" disabled={busy || !writable || !!editor.base?.first_published_at} onChange={sequence => update({sequence})}/><Choice required label={t('strategy')} value={editor.values.selection_strategy} options={[option('EXCLUSIVE')]} disabled onChange={() => {}}/><Choice required label={t('base')} value={editor.values.calculation_base} options={['BASE_PRICE','RUNNING_PRICE'].map(option)} disabled={busy || !writable || !!editor.base?.first_published_at} onChange={calculation_base => update({calculation_base})}/></div>
      </>}
    </EditorDialog>}
  </div>;
}
