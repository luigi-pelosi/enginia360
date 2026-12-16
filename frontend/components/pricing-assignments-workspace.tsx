"use client";

import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {CalendarX, CircleCheck, CircleX, Copy, Eye, Pencil, Plus, RefreshCw, Replace, Trash2} from 'lucide-react';
import {AuditChangeDetails, AuditChangesTitle, type AuditChange} from '@/components/audit-change-details';
import {Choice, EditorDialog, Field, Paging, RemoteChoice, useRead, useRecovery, type Scope} from '@/components/pricing-policy-controls';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {FilterBar} from '@/components/ui/filter-bar';
import {Label} from '@/components/ui/label';
import {PublishOnSave} from '@/components/ui/publish-on-save';
import {Switch} from '@/components/ui/switch';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {api, ApiError} from '@/lib/api';
import {catalogKinds} from '@/lib/catalog';
import {can, pricingPermission, type Session} from '@/lib/model';
import {companyAllows, directions, pricingKey, readPricing, savePricing, type Company, type Direction, type Page} from '@/lib/pricing';
import {shiftPriceDate} from '@/lib/pricing-items';
import {
  assignmentActions, assignmentCompanies, assignmentDetail, assignmentFilters, assignmentGrants, assignmentInvalid, assignmentModes,
  assignmentOptions, assignmentPayload, assignmentQuery, assignmentRoot, assignmentStatuses, assignmentValues, policyAssignments,
  priceListAssignments, referenceLabel, sameAssignment, type Assignment, type AssignmentAction, type AssignmentFilters,
  type AssignmentResource, type AssignmentValues, type Reference,
} from '@/lib/pricing-assignments';

type Editor = {action: AssignmentAction | 'view'; base?: Assignment; values: AssignmentValues; closeThrough?: string; replacement?: Assignment; tab?: 'general' | 'audit'; auditPage?: number};
type State = {filters: AssignmentFilters; editor?: Editor};
type Audit = {id: string; created_at: string; action: string; actor_name: string | null; object_code?: string; object_name?: string; changes?: AuditChange[] | null};
type Props = {session: Session; tenant: string; resource: AssignmentResource; scope: Scope; heading: ReactNode; parentBack: ReactNode; onError: (reason: unknown) => string};
type Marker = {action: AssignmentAction; editor: Editor; read?: string; command: {path: string; method: string; body?: object}};
const inFlight = new Set<string>();
const icons = {view: Eye, update: Pencil, publish: CircleCheck, close: CalendarX, cancel: CircleX, delete: Trash2, clone: Copy, replace: Replace};

export function PricingAssignmentsWorkspace({session, tenant, resource, scope, heading, parentBack, onError}: Props) {
  const a = useTranslations('app'), t = useTranslations('pricingAssignments'), p = useTranslations('pricingPolicy'), locale = useLocale();
  const publishText = useTranslations('publishOnSave'), errors = useTranslations('errors');
  const storage = pricingKey(session.id, tenant, resource), pendingKey = `${storage}:pending`;
  const [state, patch] = useRecovery<State>(storage, {filters: assignmentFilters});
  const [revision, bump] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState(''), [stale, setStale] = useState(false);
  const [pending, setPending] = useState(() => readPricing<Marker>(pendingKey));
  const [review, setReview] = useState<{rows: Assignment[]}>();
  const [reviewing, setReviewing] = useState(false);
  const [confirmation, setConfirmation] = useState<Editor>();
  const confirmationRef = useRef<Editor | undefined>(undefined);
  const [publishFeedback, setPublishFeedback] = useState<{published: boolean; reason?: string}>();
  const mounted = useRef(true);
  const defaultFreshTarget = useRef(false);
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const listFamily = resource === priceListAssignments;
  const editor = state.editor, filters = state.filters;
  const allowed = !!tenant && can(session, resource, 'read');
  const companies = useRead<Company[]>(scope, allowed ? assignmentCompanies(resource, 'read') : undefined, revision);
  const companyCan = (refs: Company[] | undefined, actor: Session, companyId: string, actions: string[]) => actions.every(action =>
    can(actor, resource, action) && companyAllows(refs?.find(row => row.id === companyId), pricingPermission(resource, action)));
  const grants = (companyId: string, action: AssignmentAction | 'read') => companyCan(companies?.data, session, companyId, action === 'read' ? ['read'] : ['read', ...assignmentGrants(action)]);
  const createCompanies = (companies?.data ?? []).filter(row => grants(row.id, 'create'));
  const rows = useRead<Page<Assignment>>(scope, allowed && !!companies?.data?.length && (!filters.companyId || grants(filters.companyId, 'read'))
    ? assignmentQuery(resource, filters) : undefined, revision, true);
  const editorCompany = editor?.base?.company_id ?? editor?.values.company;
  const editorReadable = !!editorCompany && grants(editorCompany, 'read');
  const recordPath = editor?.base && editorReadable ? assignmentDetail(resource, editor.base.id) : undefined;
  const detail = useRead<Assignment>(scope, recordPath, revision);
  const audit = useRead<Page<Audit>>(scope, recordPath && editor?.tab === 'audit' ? `${recordPath}/audit?page=${editor.auditPage ?? 1}&pageSize=25` : undefined, revision);
  const outdated = !!editor?.base && !!detail?.data && detail.data.version !== editor.base.version;
  const locked = busy || !!pending;
  const today = new Date().toISOString().slice(0, 10); // Matches the pricing lifecycle clock.
  const current = detail?.data;
  const editorValues = editor?.action === 'view' && current ? assignmentValues(current) : editor?.values;
  const editAction = editor?.action === 'create' || editor?.action === 'update' ? editor.action : undefined;
  const canPublish = !!editorCompany && grants(editorCompany, 'publish');
  const editorAction = editor?.action;
  const commandAvailable = !!editorAction && editorAction !== 'view' && !!editorCompany && grants(editorCompany, editorAction) &&
    (editorAction === 'create' ? !editor?.base : !!current && !outdated && assignmentActions(current, today).includes(editorAction));
  const editable = !!editAction && commandAvailable && !locked && !stale;
  const targetNeeded = listFamily || editorValues?.mode === 'APPLY_POLICY';
  const targetPath = editable && editorValues && targetNeeded && editAction ? assignmentOptions(resource, editorValues.company, editorValues.direction, 'target', editAction) : undefined;
  // Only an untouched new draft may acquire a default from the bounded authorized option page.
  const defaultTarget = useRead<Page<Reference>>(scope, defaultFreshTarget.current && editor?.action === 'create' && !editor.values.target && targetPath ? `${targetPath}&page=1&pageSize=1` : undefined, revision);
  const editRef = useRef(editor); editRef.current = editor;
  useEffect(() => {
    const first = defaultTarget?.data?.items[0], saved = editRef.current;
    if (first && !confirmationRef.current && saved?.action === 'create' && saved.values === editorValues && !saved.values.target && saved.values.company) {
      patch({editor: {...saved, values: {...saved.values, target: first}}});
    }
  }, [defaultTarget, editorValues, patch]);

  function refresh() {bump(n => n + 1);}
  function changeFilters(change: Partial<AssignmentFilters>) {
    patch({filters: {...filters, page: 1, ...change}});
  }
  function launch(action: Editor['action'], row?: Assignment) {
    if (locked || editor || (row ? !grants(row.company_id, action === 'view' ? 'read' : action) : !createCompanies.length)) return;
    const values = assignmentValues(row);
    if (!row) values.company = (createCompanies.find(company => company.id === filters.companyId) ?? createCompanies[0]).id;
    if (action === 'clone') {values.name = ''; values.code = '';}
    defaultFreshTarget.current = action === 'create';
    setError(''); setStale(false);
    patch({editor: {action, base: row, values, tab: 'general'}});
  }
  function dismiss() {if (!locked && !confirmationRef.current) {defaultFreshTarget.current = false; patch({editor: undefined}); setError(''); setStale(false);}}
  function change(change: Partial<AssignmentValues>) {
    if (!editor || !editable || confirmationRef.current) return;
    patch({editor: {...editor, values: {...editor.values, ...change}}});
  }
  function selectReplacement(ref: Reference | null) {
    if (!ref || !editor || locked || editor.action !== 'replace') return;
    // The paged replacement search returns full assignment summaries, including the original revision.
    patch({editor: {...editor, replacement: ref as Assignment}});
  }
  function assignmentError(reason: unknown) {
    if (reason instanceof ApiError && t.has(reason.code)) return t(reason.code, {field: reason.field && t.has(reason.field) ? t(reason.field) : t('record')});
    return onError(reason);
  }
  async function freshAuthority(companyId: string, action: AssignmentAction | 'read') {
    const fresh = await api<Session>('/session');
    if (fresh.id !== session.id || fresh.mustChangePassword || (!fresh.isSuperAdmin && fresh.tenantId !== tenant) || !can(fresh, resource, 'read')) throw new ApiError('forbidden', 403);
    const actionCodes = action === 'read' ? ['read'] : ['read', ...assignmentGrants(action)];
    const refs = await api<Company[]>(scope(assignmentCompanies(resource, 'read')));
    if (!companyCan(refs, fresh, companyId, actionCodes)) throw new ApiError('forbidden', 403);
  }
  async function byCode(values: AssignmentValues, direction: Direction | '' = '') {
    const items: Assignment[] = [];
    const search = values.code.trim();
    for (let page = 1; ; page++) {
      const result = await api<Page<Assignment>>(scope(assignmentQuery(resource, {companyId: values.company, direction, status: '', search, page}, 100)));
      items.push(...result.items.filter(row => row.code === search));
      if (page !== result.page || result.pageSize <= 0) throw new Error('Invalid assignment readback page');
      if (page * result.pageSize >= result.total) return items;
      if (!result.items.length) throw new Error('Incomplete assignment readback');
    }
  }
  function cancelConfirmation() {
    confirmationRef.current = undefined;
    setConfirmation(undefined);
  }
  async function submit(decision?: boolean) {
    if (!editor || !commandAvailable || locked || stale || inFlight.has(pendingKey) || readPricing(pendingKey)) return;
    const {action, base, values, replacement} = editor;
    if (action === 'view') return;
    const closeEnd = editor.closeThrough ? shiftPriceDate(editor.closeThrough, 1) : null;
    const field = editAction ? assignmentInvalid(resource, values) : action === 'clone' ? !values.name.trim() || values.name.trim().length > 150 || values.name.includes('\0') ? 'name' : !values.code.trim() || values.code.trim().length > 50 || values.code.includes('\0') ? 'code' : null : null;
    if (field) {setError(t('pricing_invalid_field', {field: t(field)})); return;}
    if (editAction || action === 'clone') {
      if (decision === undefined) {
        if (confirmationRef.current) return;
        setError('');
        confirmationRef.current = editor;
        setConfirmation(editor);
        return;
      }
      if (confirmationRef.current !== editor || editRef.current !== editor || editor.tab === 'audit' || decision && !canPublish) return;
      cancelConfirmation();
    }
    if (action === 'close' && (!closeEnd || closeEnd <= today || base?.valid_to && closeEnd >= base.valid_to)) {setError(t('pricing_invalid_close_date')); return;}
    if (action === 'replace' && (!replacement || replacement.status !== 'DRAFT' || replacement.company_id !== base?.company_id ||
        replacement.direction !== base.direction || replacement.valid_from <= today || base.valid_to && replacement.valid_from >= base.valid_to)) {setError(t('replacementRequired')); return;}
    if (action !== 'create' && !base) return;
    const root = assignmentRoot(resource), entity = base ? assignmentDetail(resource, base.id) : root;
    const body = assignmentPayload(resource, values);

    const version = base ? {expectedVersion: base.version} : {};
    const command: Marker['command'] = action === 'create' ? {path: root, method: 'POST', body} : action === 'update' ? {path: entity, method: 'PUT', body: {...body, ...version}} :
      action === 'delete' ? {path: `${entity}?version=${base!.version}`, method: 'DELETE'} : {path: `${entity}/${action}`, method: 'POST', body: {...version,
        ...(action === 'close' ? {valid_to: closeEnd} : action === 'clone' ? {name: body.name, code: body.code} : action === 'replace' ? {replacement_id: replacement!.id, replacement_version: replacement!.version} : {})}};
    let marker: Marker = {action, editor, command, read: action !== 'create' && action !== 'clone' && action !== 'delete' ? entity : undefined};
    let sent = false, accepted = false, draftVerified = false;
    inFlight.add(pendingKey); setBusy(true); setError(''); setPublishFeedback(undefined);
    try {
      await freshAuthority(values.company, action);
      if (!mounted.current) return;
      if (!savePricing(pendingKey, marker)) {setError(t('storageUnavailable')); return;}
      setPending(marker); sent = true;
      const result = await api<Assignment | {previous: Assignment; replacement: Assignment} | undefined>(scope(command.path), command.method, command.body);
      accepted = true;
      if (action === 'delete') {
        if ((await byCode(assignmentValues(base))).some(row => row.id === base!.id)) throw new Error('Assignment remains visible');
      } else if (action === 'replace') {
        if (!result || !('previous' in result) || !replacement || !base) throw new Error('Missing replacement result');
        const [closed, published] = await Promise.all([api<Assignment>(scope(entity)), api<Assignment>(scope(assignmentDetail(resource, replacement.id)))]);
        if (!sameAssignment(resource, result.previous, closed) || !sameAssignment(resource, result.replacement, published) || closed.id !== base.id || published.id !== replacement.id ||
            closed.tenant_id !== tenant || published.tenant_id !== tenant || closed.company_id !== base.company_id || published.company_id !== base.company_id ||
            closed.valid_to !== replacement.valid_from || closed.status !== 'PUBLISHED' || published.status !== 'PUBLISHED' ||
            closed.version !== base.version + 1 || published.version !== replacement.version + 1 ||
            !sameAssignment(resource, {...base, version: closed.version, valid_to: published.valid_from}, closed) ||
            !sameAssignment(resource, {...replacement, version: published.version, status: 'PUBLISHED', published_at: published.published_at, published_by: published.published_by}, published)) throw new Error('Unconfirmed replacement');
      } else {
        if (!result || !('id' in result) || !result.id) throw new Error('Missing assignment result');
        marker = {...marker, read: assignmentDetail(resource, result.id)}; savePricing(pendingKey, marker);
        const observed = await api<Assignment>(scope(marker.read!));
        if (!sameAssignment(resource, result, observed) || observed.company_id !== values.company || observed.tenant_id !== tenant || observed.direction !== values.direction) throw new Error('Unconfirmed assignment');
        const makesDraft = action === 'create' || action === 'clone';
        if (makesDraft ? observed.version !== 1 : observed.id !== base!.id || observed.version !== base!.version + 1) throw new Error('Unexpected assignment revision');
        const expectedStatus = action === 'publish' || action === 'close' ? 'PUBLISHED' : action === 'cancel' ? 'CANCELLED' : 'DRAFT';
        const expectedValues = ['create', 'update'].includes(action) ? values : action === 'clone' ? {...assignmentValues(base), name: values.name, code: values.code} :
          {...assignmentValues(base), ...(action === 'close' ? {through: editor.closeThrough!} : {})};
        if (observed.status !== expectedStatus || JSON.stringify(assignmentPayload(resource, expectedValues)) !== JSON.stringify(assignmentPayload(resource, assignmentValues(observed)))) throw new Error('Unexpected assignment values');
        if (decision) {
          draftVerified = true;
          sent = false; accepted = false;
          if (!mounted.current) return;
          await freshAuthority(observed.company_id, 'publish');
          if (!mounted.current) return;
          const read = assignmentDetail(resource, observed.id);
          const publishCommand = {path: `${read}/publish`, method: 'POST', body: {expectedVersion: observed.version}};
          marker = {action: 'publish', editor: {action: 'publish', base: observed, values: assignmentValues(observed)}, command: publishCommand, read};
          if (!savePricing(pendingKey, marker)) throw new Error(t('storageUnavailable'));
          setPending(marker); sent = true;
          const published = await api<Assignment>(scope(publishCommand.path), publishCommand.method, publishCommand.body);
          accepted = true;
          const confirmed = await api<Assignment>(scope(read));
          if (!sameAssignment(resource, published, confirmed) || !sameAssignment(resource, {...observed, status: 'PUBLISHED', version: observed.version + 1,
            published_at: confirmed.published_at, published_by: confirmed.published_by}, confirmed)) throw new Error('Unconfirmed publication');
        }
      }
      if (mounted.current && savePricing(pendingKey, undefined)) {
        setPending(undefined); patch({editor: undefined}); refresh();
        if (decision) setPublishFeedback({published: true});
      }
    } catch (reason) {
      const refused = !sent || !accepted && reason instanceof ApiError && reason.status >= 400 && reason.status < 500 && reason.status !== 408;
      if (draftVerified && refused) {
        // The draft already committed. Never return to the original create/update/clone command.
        if (mounted.current && savePricing(pendingKey, undefined)) {
          setPending(undefined); patch({editor: undefined}); refresh();
          setPublishFeedback({published: false, reason: assignmentError(reason)});
        }
      } else if (refused) {
        if (sent && savePricing(pendingKey, undefined) && mounted.current) setPending(undefined);
        if (mounted.current) {
          const isStale = reason instanceof ApiError && reason.code === 'stale_version';
          setStale(isStale);
          setError(assignmentError(reason)); if (isStale) refresh();
        }
      } else if (mounted.current && reason instanceof ApiError && reason.status === 401) onError(reason);
    } finally {inFlight.delete(pendingKey); if (mounted.current) setBusy(false);}
  }
  async function reviewPending() {
    const marker = readPricing<Marker>(pendingKey);
    if (!marker || inFlight.has(pendingKey)) return;
    inFlight.add(pendingKey); setBusy(true); setReviewing(true); setError(''); setReview(undefined);
    try {
      await freshAuthority(marker.editor.values.company, 'read');
      const result = marker.read ? [await api<Assignment>(scope(marker.read))] : await byCode(marker.editor.values);
      if (marker.action === 'replace' && marker.editor.replacement) result.push(await api<Assignment>(scope(assignmentDetail(resource, marker.editor.replacement.id))));
      if (result.some(row => row.tenant_id !== tenant || row.company_id !== marker.editor.values.company)) throw new Error('Unexpected review scope');
      if (mounted.current) {setReview({rows: result}); refresh();}
    } catch (reason) {if (mounted.current) setError(assignmentError(reason));}
    finally {inFlight.delete(pendingKey); if (mounted.current) {setReviewing(false); setBusy(false);}}
  }
  function acknowledge() {
    if (!review || busy || !savePricing(pendingKey, undefined)) return;
    setPending(undefined); setReview(undefined); setError(''); setStale(false); patch({editor: undefined}); refresh();
  }
  const notice = (message: string) => <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>;
  const any = 'ALL', option = (id: string, label = t(id)) => ({id, label});
  const companyOptions = (companies?.data ?? []).map(row => option(row.id, row.name));
  const filteredCompanyOptions = filters.companyId && !companyOptions.some(row => row.id === filters.companyId) ? [...companyOptions, option(filters.companyId, t('unavailable'))] : companyOptions;
  const targetText = (row: Assignment) => row.assignment_mode === 'NO_POLICY' ? t('NO_POLICY') : [row.target_code, row.target_name].filter(Boolean).join(' · ') || '—';
  const contextText = (row: Assignment) => [[row.business_partner_code, row.business_partner_name].filter(Boolean).join(' · '), row.brand_name, row.item_category_name, [row.item_code, row.item_name].filter(Boolean).join(' · '), row.item_nature ? t(row.item_nature) : ''].filter(Boolean).join(' · ') || t('companyContext');
  const date = (value?: string | null) => value ? new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeZone: 'UTC'}).format(new Date(`${value}T00:00:00Z`)) : '—';
  const summary = (row: Assignment) => <dl className="grid grid-cols-2 gap-2 rounded-md border p-3 text-sm">
    {([[t('code'), row.code], [t('name'), row.name], [t('company_id'), row.company_name], [t('direction'), t(row.direction)], [t('status'), <Badge variant="secondary">{t(row.status)}</Badge>], [t('target'), targetText(row)], [t('context'), contextText(row)], [t('priority'), row.priority], [t('valid_from'), date(row.valid_from)], [t('valid_to'), date(row.valid_to ? shiftPriceDate(row.valid_to, -1) : null)],
      ...(listFamily ? [[t('fallback_allowed'), a(row.fallback_allowed ? 'yes' : 'no')]] : row.assignment_mode ? [[t('assignment_mode'), t(row.assignment_mode)]] : [])] as [string, ReactNode][]).map(([label, value]) => <div key={label} className="min-w-0 break-words"><dt className="font-medium">{label}</dt><dd>{value}</dd></div>)}
  </dl>;

  return <div className="grid min-w-0 gap-4">
    <div>{parentBack}</div>
    <div className="page-heading">{heading}<div className="flex gap-2"><Button type="button" variant="outline" size="icon" aria-label={a('refresh')} title={a('refresh')} disabled={busy} onClick={refresh}><RefreshCw size={17}/></Button>
      {!!createCompanies.length && <Button type="button" size="icon" aria-label={t('create')} title={t('create')} disabled={locked || !!editor} onClick={() => launch('create')}><Plus size={17}/></Button>}</div></div>
    {!!companies?.error && notice(assignmentError(companies.error))}
    {!!rows?.error && notice(assignmentError(rows.error))}
    {publishFeedback && <Alert role={publishFeedback.published ? 'status' : 'alert'} variant={publishFeedback.published ? 'default' : 'destructive'}>
      <AlertDescription><p>{publishText(publishFeedback.published ? 'published' : 'savedNotPublished')}</p>{publishFeedback.reason && <p>{publishFeedback.reason}</p>}</AlertDescription>
    </Alert>}
    {pending && (!busy || reviewing) && <Card className="gap-3 p-4" role="status">{notice(t('uncertain'))}{error && notice(error)}
      <Button type="button" variant="outline" className="justify-self-start self-start" disabled={busy} onClick={reviewPending}>{t('review')}</Button>
      {review && <><div className="grid gap-2">{review.rows.length ? review.rows.map(row => <div key={row.id}>{summary(row)}</div>) : <p>{t('reviewEmpty')}</p>}</div>
        <Button type="button" variant="outline" className="self-start" onClick={acknowledge}>{t('acknowledge')}</Button></>}
    </Card>}
    <Card className="gap-0 overflow-hidden py-0">
      <FilterBar id="pricing-assignment-filters" expanded={filters.expanded} onExpandedChange={expanded => changeFilters({expanded, page: filters.page})} fields={[
        {key: 'search', minWidth: 200, grow: true, content: <Field label={a('search')} value={filters.search} maxLength={150} onChange={search => changeFilters({search})}/>},
        {key: 'company', minWidth: 180, content: <Choice label={t('company_id')} value={filters.companyId || any} options={[option(any, p('allCompanies')), ...filteredCompanyOptions]} onChange={companyId => changeFilters({companyId: companyId === any ? '' : companyId})}/>},
        {key: 'direction', content: <Choice label={t('direction')} value={filters.direction || any} options={[option(any, t('allDirections')), ...directions.map(id => option(id))]} onChange={direction => changeFilters({direction: direction === any ? '' : direction as Direction})}/>},
        {key: 'status', content: <Choice label={t('status')} value={filters.status || any} options={[option(any, t('allStatuses')), ...assignmentStatuses.map(id => option(id))]} onChange={status => changeFilters({status: status === any ? '' : status as AssignmentFilters['status']})}/>},
      ]}/>
      <Table><TableHeader><TableRow>{['code','name','company_id', listFamily ? 'price_list_id' : 'pricing_policy_id','context','direction'].map(field => <TableHead key={field}>{t(field)}</TableHead>)}
        <TableHead kind="number">{t('priority')}</TableHead><TableHead kind="status">{t('status')}</TableHead><TableHead kind="actions" className="w-56">{a('actions')}</TableHead></TableRow></TableHeader>
        <TableBody>{rows?.data?.items.map(row => <TableRow key={row.id} data-assignment-id={row.id}>
          <TableCell>{row.code}</TableCell><TableCell>{row.name}</TableCell><TableCell>{row.company_name}</TableCell><TableCell>{targetText(row)}</TableCell><TableCell>{contextText(row)}</TableCell><TableCell>{t(row.direction)}</TableCell>
          <TableCell kind="number">{row.priority}</TableCell><TableCell kind="status"><Badge variant="secondary">{t(row.status)}</Badge></TableCell>
          <TableCell kind="actions"><div className="flex min-w-52 justify-center gap-0.5">
            {(['view', ...assignmentActions(row, today).filter(action => grants(row.company_id, action))] as const).map(action => {
              const Icon = icons[action as keyof typeof icons], label = `${t(action)} — ${row.code}`;
              return <Tooltip key={action}><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={label} disabled={locked || !!editor} onClick={() => launch(action, row)}><Icon size={16}/></Button></TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
            })}
          </div></TableCell>
        </TableRow>)}</TableBody>
      </Table>
      {!rows?.data?.items.length && <div className="empty-state" role="status">{(!companies || companies.data?.length && (!filters.companyId || grants(filters.companyId, 'read')) && !rows) ? a('loading') : a('empty')}</div>}
      {rows?.data && (rows.data.total > rows.data.pageSize || filters.page > 1) && <div className="p-4"><Paging data={rows.data} onPage={page => changeFilters({page})}/></div>}
    </Card>
    {editor && !editorReadable && !pending && <EditorDialog title={t(editor.action)} busy={busy} close={dismiss}>
      {!companies ? <span role="status">{a('loading')}</span> : notice(t('unavailable'))}
    </EditorDialog>}
    {editor && editorValues && editorReadable && (!pending || busy && !reviewing) && <EditorDialog title={t(editor.action)} busy={busy} close={dismiss}
      onSubmit={editor.action !== 'view' && commandAvailable && !stale && (!pending || busy) && editor.tab !== 'audit' ? () => submit() : undefined}
      submit={!['create', 'update', 'clone'].includes(editor.action) ? t(editor.action) : undefined}>
      {error && notice(error)}
      {!!detail?.error && notice(assignmentError(detail.error))}
      {recordPath && !detail && <span role="status">{a('loading')}</span>}
      {(stale || editor.action !== 'view' && outdated) && <div className="grid gap-2">{notice(t('stale_version'))}{current && summary(current)}</div>}
      {(editor.action === 'view' || editor.action === 'update') && current && <div className="flex gap-2" role="group" aria-label={t('record')}>
        {(['general','audit'] as const).map(tab => <Button key={tab} type="button" variant={editor.tab === tab ? 'secondary' : 'ghost'} aria-pressed={editor.tab === tab} disabled={locked || !!confirmation} onClick={() => {if (!confirmationRef.current) patch({editor: {...editor, tab}});}}>{p(tab)}</Button>)}
      </div>}
      {editor.tab === 'audit' ? <>
        {!!audit?.error && notice(assignmentError(audit.error))}
        <Table><TableHeader><TableRow>{['when','action','actor','object'].map(field => <TableHead key={field}>{p(field)}</TableHead>)}<TableHead><AuditChangesTitle/></TableHead></TableRow></TableHeader><TableBody>
        {audit?.data?.items.map(row => <TableRow key={row.id}><TableCell>{new Intl.DateTimeFormat(locale, {dateStyle: 'short', timeStyle: 'short'}).format(new Date(row.created_at))}</TableCell><TableCell>{t.has(`audit_${row.action}`) ? t(`audit_${row.action}`) : p('audit_other')}</TableCell><TableCell>{row.actor_name || t('unavailable')}</TableCell><TableCell>{[row.object_code, row.object_name].filter(Boolean).join(' · ') || t('unavailable')}</TableCell><TableCell>
          <AuditChangeDetails changes={row.changes} fieldLabel={field => field === 'valid_to' ? t('valid_to_exclusive') : t.has(field) ? t(field) : ''} formatValue={(field, value) => typeof value === 'string' && ['direction','status','item_nature','assignment_mode'].includes(field) && t.has(value) ? t(value) : undefined}/>
        </TableCell></TableRow>)}</TableBody></Table>
        {!audit?.data?.items.length && !audit?.error && <span role="status">{audit ? a('empty') : a('loading')}</span>}
        <Paging data={audit?.data} onPage={auditPage => patch({editor: {...editor, auditPage}})}/>
      </> : editor.action === 'view' ? current && summary(current) : editAction ? <AssignmentForm key={editor.base?.id ?? 'new'} values={editorValues} change={change} companies={editor.action === 'create' ? createCompanies : (companies?.data ?? []).filter(row => row.id === editorCompany)}
        resource={resource} action={editAction} scope={scope} disabled={!editable} defaultTargetError={defaultTarget?.error ? assignmentError(defaultTarget.error) : ''}/> : <>
        {current && summary(current)}
        {editor.action === 'clone' && <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('name')} value={editor.values.name} required maxLength={150} disabled={locked || stale || !!confirmation} onChange={name => {if (!locked && !stale && !confirmationRef.current) patch({editor: {...editor, values: {...editor.values, name}}});}}/>
          <Field label={t('code')} value={editor.values.code} required maxLength={50} disabled={locked || stale || !!confirmation} onChange={code => {if (!locked && !stale && !confirmationRef.current) patch({editor: {...editor, values: {...editor.values, code}}});}}/>
        </div>}
        {editor.action === 'close' && <Field label={t('valid_to')} type="date" required value={editor.closeThrough ?? ''} disabled={locked || stale} onChange={closeThrough => {if (!locked && !stale) patch({editor: {...editor, closeThrough}});}}/>}
        {editor.action === 'replace' && editor.base && <RemoteChoice label={t('replacement')} required scope={scope}
          path={`${assignmentRoot(resource)}?${new URLSearchParams({companyId: editor.base.company_id, direction: editor.base.direction, status: 'DRAFT'})}`}
          isDisabled={row => {const candidate = row as Assignment; return candidate.valid_from <= today || !!editor.base?.valid_to && candidate.valid_from >= editor.base.valid_to;}}
          value={editor.replacement?.id} selectedLabel={referenceLabel(editor.replacement)} onChange={selectReplacement} disabled={locked || stale || !commandAvailable}/>}
        {['publish','replace','cancel','delete','close'].includes(editor.action) && <p className="text-sm">{t(`confirm_${editor.action}`)}</p>}
      </>}
    </EditorDialog>}
    {confirmation && <PublishOnSave open={confirmation === editor} onCancel={cancelConfirmation} onDecision={submit} blockedReason={canPublish ? undefined : errors('forbidden')}/>}
  </div>;
}

function AssignmentForm({values, resource, action, scope, companies, change, disabled, defaultTargetError}: {
  values: AssignmentValues; resource: AssignmentResource; action: 'create' | 'update'; scope: Scope;
  companies: Company[]; change: (change: Partial<AssignmentValues>) => void; disabled: boolean; defaultTargetError: string;
}) {
  const t = useTranslations('pricingAssignments'), listFamily = resource !== policyAssignments;
  const path = (kind: Parameters<typeof assignmentOptions>[3]) => assignmentOptions(resource, values.company, values.direction, kind, action);
  const reset = {target: null, partner: null, brand: null, category: null, item: null};
  const remote = (field: 'target' | 'partner' | 'brand' | 'category' | 'item', kind: Parameters<typeof assignmentOptions>[3], label: string, required?: boolean) =>
    <RemoteChoice key={`${values.company}:${values.direction}:${kind}`} label={t(label)} scope={scope} path={path(kind)} required={required} advancedPartnerSearch={kind === 'partners' || undefined}
      value={values[field]?.id} selectedLabel={referenceLabel(values[field]) || t('unavailable')} disabled={disabled || !values.company} onChange={row => change({[field]: row})}/>;
  const labelOptions = (ids: readonly string[]) => ids.map(id => ({id, label: t(id)}));
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2">
    <Field label={t('name')} value={values.name} onChange={name => change({name})} required maxLength={150} disabled={disabled}/>
    <Field label={t('code')} value={values.code} onChange={code => change({code})} required maxLength={50} disabled={disabled}/>
    <Choice label={t('company_id')} value={values.company} options={companies.map(company => ({id: company.id, label: company.name}))}
      onChange={company => {if (company !== values.company) change({...reset, company});}} disabled={disabled || action === 'update'} required/>
    <Choice label={t('direction')} value={values.direction} options={labelOptions(directions)} onChange={direction => {if (direction !== values.direction) change({...reset, direction: direction as Direction});}} disabled={disabled} required/>
    {!listFamily && <Choice label={t('assignment_mode')} value={values.mode} options={labelOptions(assignmentModes)} onChange={mode => {if (mode !== values.mode) change({mode: mode as AssignmentValues['mode'], target: null});}} disabled={disabled} required/>}
    {(listFamily || values.mode === 'APPLY_POLICY') && remote('target', 'target', listFamily ? 'price_list_id' : 'pricing_policy_id', true)}
    {defaultTargetError && <p role="alert" className="text-sm text-destructive sm:col-span-2">{defaultTargetError}</p>}
    {remote('partner', 'partners', 'business_partner_id')}
    {listFamily && <>{remote('brand','brands','brand_id')}{remote('category','categories','item_category_id')}{remote('item','items','item_id')}
      <Choice label={t('item_nature')} value={values.nature || 'ALL'} options={[{id: 'ALL', label: t('noRestriction')}, ...labelOptions(catalogKinds)]}
        onChange={nature => change({nature: nature === 'ALL' ? '' : nature as AssignmentValues['nature']})} disabled={disabled}/>
    </>}
    <Field label={t('priority')} value={values.priority} onChange={priority => change({priority})} required inputMode="numeric" maxLength={10} disabled={disabled}/>
    <Field label={t('valid_from')} value={values.from} onChange={from => change({from})} required type="date" disabled={disabled}/>
    <Field label={t('valid_to')} value={values.through} onChange={through => change({through})} type="date" disabled={disabled}/>
    {listFamily && <div className="flex items-center justify-between gap-3 rounded-md border p-3 sm:col-span-2"><Label htmlFor="assignment-fallback">{t('fallback_allowed')}</Label><Switch id="assignment-fallback" checked={values.fallback} disabled={disabled} onCheckedChange={fallback => change({fallback})}/></div>}
  </div>;
}
