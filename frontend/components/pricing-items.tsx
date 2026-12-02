"use client";

import {useCallback, useEffect, useRef, useState} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {AuditChangeDetails, AuditChangesTitle} from '@/components/audit-change-details';
import {CalendarMinus, CircleCheck, CircleX, Copy, Eye, Info, Pencil, Plus, RefreshCw, Trash2} from 'lucide-react';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';

import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {PublishOnSave} from '@/components/ui/publish-on-save';
import {ServerSearch} from '@/components/ui/server-search';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';
import {ApiError, api} from '@/lib/api';
import {can, pricingPermission, type Session} from '@/lib/model';
import {companyAllows, listPath, readPricing, savePricing, type Company, type Lookups, type Page, type PriceList} from '@/lib/pricing';
import {blankTier, itemCommand, itemPath, localPriceDate, priceItems, priceVersions, sameTiers, shiftPriceDate, validTiers, versionDates, type AuditRow, type Editor, type ItemOption, type ItemPending, type ItemRecovery, type ItemResult, type ItemRow, type Version} from '@/lib/pricing-items';

type Props = {list: PriceList; company: Company; session: Session; tenant: string; storageKey: string; tab: 'general' | 'items' | 'audit'; scope: (path: string) => string; onError: (error: unknown) => string; onBusyChange: (busy: boolean) => void};
const activeWrites = new Set<string>();
const denied = () => new ApiError('forbidden', 403);
const query = (values: Record<string, string | number>) => new URLSearchParams(Object.entries(values).map(([key, value]) => [key, String(value)])).toString();
const actionFor = (kind: Editor['kind']): [string, string] => kind === 'create' ? [priceItems, 'create'] : kind === 'remove' ? [priceItems, 'delete'] : kind === 'publish' || kind === 'cancel' || kind === 'close' ? [priceVersions, kind] : [priceItems, 'update'];
const savesDraft = (kind: Editor['kind']) => kind === 'create' || kind === 'add' || kind === 'edit' || kind === 'clone';
const refLabel = (code: string | null, name: string | null) => [code, name].filter(Boolean).join(' · ');
const optionLabel = (option: ItemOption) => refLabel(option.code, option.name);
const tierFields = ['minimum_quantity', 'price', 'price_quantity'] as const;
const versionActionIcons = {edit: Pencil, clone: Copy, publish: CircleCheck, close: CalendarMinus, cancel: CircleX};

function TierHeaders({required = false}: {required?: boolean}) {
  const t = useTranslations('pricingItems');
  return <TooltipProvider>{tierFields.map(field => <TableHead key={field} kind="number">
    <span className="inline-flex items-center gap-1.5">
      <span>{t(field)}{required && ' *'}</span>
      {field !== 'price' && <Tooltip disableHoverableContent>
        <TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label={t('fieldHelp', {field: t(field)})}><Info aria-hidden="true"/></Button></TooltipTrigger>
        <TooltipContent sideOffset={4} className="pointer-events-none max-w-64 whitespace-normal text-left">{t(`${field}_help`)}</TooltipContent>
      </Tooltip>}
    </span>
  </TableHead>)}</TooltipProvider>;
}

export function PricingItems({list, company, session, tenant, storageKey, tab, scope, onError, onBusyChange}: Props) {
  const t = useTranslations('pricingItems'), a = useTranslations('app'), p = useTranslations('pricing');
  const pub = useTranslations('publishOnSave');
  const locale = useLocale();
  const catalog = useTranslations('catalogItems');
  const root = itemPath(list), markerKey = `${storageKey}:pending`;
  const [state, setState] = useState<ItemRecovery>(() => readPricing(storageKey) ?? {});
  const current = useRef(state);
  const [pending, setPending] = useState<ItemPending | undefined>(() => readPricing(markerKey));
  const pendingRef = useRef(pending);
  const [rows, setRows] = useState<Page<ItemRow>>();
  const [detail, setDetail] = useState<{item: ItemRow; versions: Version[]; atDate: Version | null; date: string}>();
  const [audit, setAudit] = useState<Page<AuditRow>>();
  const [review, setReview] = useState<{item?: ItemRow; versions?: Version[]}>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [confirmation, setConfirmation] = useState<{edit: Editor}>();
  const confirmationRef = useRef(confirmation);
  const [publishNotice, setPublishNotice] = useState<'published' | 'savedNotPublished'>();
  const alive = useRef(false), locked = useRef(false), tError = useRef(onError);
  tError.current = onError;
  const date = state.date ?? localPriceDate(), today = new Date().toISOString().slice(0, 10), editor = state.editor;
  const canExact = (res: string, action: string, actor = session, target: Company = company) => can(actor, res, action) && companyAllows(target, pricingPermission(res, action));
  const readable = canExact(priceItems, 'read');
  const allowed = (kind: Editor['kind']) => readable && list.status !== 'ARCHIVED' && canExact(...actionFor(kind));
  const itemUrl = (id: string) => `${root}/${encodeURIComponent(id)}`;
  const readVersions = async (id: string, asOf?: string) => (await api<{items: Version[]}>(scope(`${itemUrl(id)}/versions${asOf ? `?${query({date: asOf})}` : ''}`))).items;
  const selected = detail?.item.id === state.item && detail?.date === date ? detail : undefined;

  function persist(patch: Partial<ItemRecovery>) {
    const next = {...current.current, ...patch};
    current.current = next;
    const saved = savePricing(storageKey, next);
    if (alive.current) setState(next);
    return saved;
  }
  function marker(value?: ItemPending) {
    if (!savePricing(markerKey, value)) return false;
    pendingRef.current = value;
    if (alive.current) setPending(value);
    return true;
  }
  function fail(reason: unknown) {
    if (!alive.current) return;
    setError(reason instanceof ApiError && t.has(reason.code) ? t(reason.code) : reason instanceof ApiError && p.has(reason.code) ? p(reason.code) : tError.current(reason));
  }
  function bump() {setRefresh(n => n + 1);}
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  useEffect(() => {
    if (!readable || tab !== 'items' || !date || !shiftPriceDate(date, 0)) return;
    let active = true;
    const id = setTimeout(() => {
      api<Page<ItemRow>>(scope(`${root}?${query({date, search: state.search ?? '', page: state.page ?? 1, pageSize: 25})}`)).then(data => {
        if (!active) return;
        const last = Math.max(1, Math.ceil(data.total / data.pageSize));
        if (data.page > last) persist({page: last}); else setRows(data);
      }).catch(e => {if (active) fail(e);});
    }, 180);
    return () => {active = false; clearTimeout(id);};
  }, [readable, tab, scope, root, date, state.search, state.page, refresh]);
  useEffect(() => {
    const id = state.item;
    if (!readable || tab !== 'items' || !id || !shiftPriceDate(date, 0)) return;
    let active = true;
    Promise.all([api<ItemRow>(scope(itemUrl(id))), readVersions(id, date), api<{version: Version | null}>(scope(`${itemUrl(id)}/at-date?${query({date})}`))]).then(([item, versions, asOf]) => {
      if (!active || item.id !== id) return;
      setDetail({item, versions, atDate: asOf.version, date});
      const edit = current.current.editor;
      if (edit?.base?.id === id && edit.base.version !== item.version && !pendingRef.current) persist({editor: {...edit, stale: true}});
    }).catch(e => {if (active) fail(e);});
    return () => {active = false;};
  }, [readable, tab, scope, root, state.item, date, refresh]);
  useEffect(() => {
    if (!readable || tab !== 'audit') return;
    let active = true;
    api<Page<AuditRow>>(scope(`${root}/audit?${query({page: state.auditPage ?? 1, pageSize: 25})}`)).then(data => {if (active) setAudit(data);}).catch(e => {if (active) fail(e);});
    return () => {active = false;};
  }, [readable, tab, root, scope, state.auditPage, refresh]);
  const loadOptions = useCallback(({search, page, pageSize, signal}: {search: string; page: number; pageSize: number; signal: AbortSignal}) =>
    api<Page<ItemOption>>(scope(`${root}/options?${query({search, page, pageSize})}`), 'GET', undefined, {signal}), [root, scope]);

  function change(patch: Partial<Editor>) {
    if (!editor || locked.current || confirmationRef.current || pendingRef.current || !allowed(editor.kind) || editor.stale) return;
    persist({editor: {...current.current.editor!, ...patch}});
  }
  function begin(kind: Editor['kind'], base?: ItemRow, source?: Version) {
    if (!allowed(kind) || locked.current || pendingRef.current || current.current.editor) return;
    setError(''); setPublishNotice(undefined);
    const dates = kind === 'clone' ? versionDates() : versionDates(source);
    if (kind === 'close') dates.through = today;
    persist({editor: {kind, base, source, dates, tiers: source?.tiers.map(tier => ({...tier})) ?? [blankTier()]}, option: undefined, optionSearch: '', optionPage: 1});
  }
  function dismiss() {if (!locked.current && !confirmationRef.current && !pendingRef.current) {persist({editor: undefined, option: undefined}); setError('');}}
  function legal(edit: Editor) {
    const {kind, source, dates} = edit;
    if (kind === 'edit') return source?.status === 'DRAFT';
    if (kind === 'publish') return source?.status === 'DRAFT' && validTiers(source.tiers);
    if (kind === 'cancel') return source?.status === 'DRAFT' || source?.status === 'PUBLISHED' && source.valid_from > today;
    if (kind === 'close') return source?.status === 'PUBLISHED' && source.valid_from <= today && (!source.valid_to || today < source.valid_to) && dates.through >= today;
    return true;
  }
  const eligibleCreate = (edit: Editor) => edit.kind !== 'create' || current.current.option?.id === edit.itemId && !!current.current.option?.units.some(unit => unit.id === edit.unitId);
  const usable = editor && allowed(editor.kind) && !editor.stale && (!editor.base || selected?.item.version === editor.base.version) && legal(editor);

  async function observe(entry: ItemPending) {
    const id = entry.resultId ?? entry.editor.base?.id;
    if (id) {
      const item = await api<ItemRow>(scope(itemUrl(id)));
      if (item.id !== id) throw new Error('Invalid price item readback');
      return {item, versions: await readVersions(id)};
    }
    // Creation can have succeeded without returning its generated ID. Search then match both identities.
    const found = await findCreated(entry);
    return found ? {item: found, versions: await readVersions(found.id)} : {};
  }
  async function findCreated(entry: ItemPending) {
    const label = current.current.option?.code || current.current.option?.name || '';
    const seen = new Set<string>();
    for (let page = 1; ; page++) {
      const data = await api<Page<ItemRow>>(scope(`${root}?${query({date: today, search: label, page, pageSize: 100})}`));
      for (const row of data.items) {
        if (row.item_id === entry.editor.itemId && row.unit_of_measure_id === entry.editor.unitId) return row;
        if (seen.has(row.id)) throw new Error('Repeated price item page');
        seen.add(row.id);
      }
      if (seen.size === data.total) return undefined;
      if (!data.items.length || seen.size > data.total) throw new Error('Incomplete price item search');
    }
  }
  function writeCandidate() {
    const edit = current.current.editor;
    if (!alive.current || !edit || edit !== editor || !usable || !allowed(edit.kind) || !eligibleCreate(edit) || locked.current || confirmationRef.current || activeWrites.has(storageKey) || pendingRef.current || readPricing(markerKey)) return;
    const command = itemCommand(root, edit);
    return command ? {editor: edit, command} : undefined;
  }
  function requestSave() {
    const entry = writeCandidate();
    if (!entry) return;
    if (!savesDraft(entry.editor.kind)) return execute(entry);
    const choice = {edit: entry.editor};
    confirmationRef.current = choice;
    setConfirmation(choice);
  }
  function resolveConfirmation(choice: NonNullable<typeof confirmation>, publish?: boolean) {
    if (confirmationRef.current !== choice) return;
    confirmationRef.current = undefined;
    setConfirmation(undefined);
    if (publish === undefined || current.current.editor !== choice.edit || (publish && (!allowed('publish') || !validTiers(choice.edit.tiers)))) return;
    const entry = writeCandidate();
    if (entry) return execute(entry, publish);
  }
  async function authorizeWrite(kind: Editor['kind']) {
    const [resource, action] = actionFor(kind);
    const fresh = await api<Session>('/session');
    if (fresh.id !== session.id || fresh.mustChangePassword || fresh.isSuperAdmin !== session.isSuperAdmin || (!fresh.isSuperAdmin && fresh.tenantId !== tenant) || !can(fresh, priceItems, 'read') || !can(fresh, resource, action)) throw denied();
    const refs = await api<Lookups>(scope('/pricing/lookups'));
    const target = refs.companies.find(row => row.id === company.id);
    if (!target || !canExact(priceItems, 'read', fresh, target) || !canExact(resource, action, fresh, target)) throw denied();
    const latest = await api<PriceList>(scope(listPath(list.id)));
    if (latest.id !== list.id || latest.tenant_id !== tenant || latest.company_id !== company.id || latest.status === 'ARCHIVED') throw denied();
  }
  async function execute(first: ItemPending, publish = false) {
    const edit = first.editor;
    let sent = false, accepted = false, draftSaved = false;
    setError(''); setPublishNotice(undefined); locked.current = true; activeWrites.add(storageKey); setBusy(true); onBusyChange(true);
    const refreshItems = () => {if (alive.current) {setRows(undefined); setDetail(undefined); bump();}};
    async function write(entry: ItemPending) {
      const {command} = entry;
      sent = true;
      const result = await api<ItemResult | undefined>(scope(command.path), command.method, command.body);
      accepted = true;
      if (entry.editor.kind === 'remove') {
        // The scoped item read distinguishes a missing item from an inaccessible list.
        const id = entry.editor.base!.id;
        try {await api<ItemRow>(scope(itemUrl(id))); throw new Error('Price item still present');}
        catch (reason) {if (!(reason instanceof ApiError && reason.status === 404)) throw reason;}
        return;
      }
      if (!result?.item?.id) throw new Error('Missing price item response');
      entry = {...entry, resultId: result.item.id, versionId: result.version?.id}; marker(entry);
      const observed = await observe(entry);
      const verified = verifyItemWrite(entry, result, observed);
      if (!verified) throw new Error('Unconfirmed price item write');
      return verified;
    }
    try {
      await authorizeWrite(edit.kind);
      if (!alive.current) return;
      if (!marker(first)) {setError(p('storageUnavailable')); return;}
      const saved = await write(first);
      if (publish && saved) {
        // Retire the draft editor before the next stage. Until the publish marker replaces
        // the save marker, a reload can only review the earlier write, never continue it.
        if (!persist({editor: undefined, option: undefined, item: saved.item.id})) {
          if (alive.current) setError(p('storageUnavailable'));
          return;
        }
        draftSaved = true;
        sent = accepted = false;
        if (!alive.current) {marker(undefined); return;}
        await authorizeWrite('publish');
        if (!alive.current) {marker(undefined); return;}
        const publishEdit: Editor = {kind: 'publish', base: saved.item, source: saved.version, dates: versionDates(saved.version), tiers: saved.version.tiers};
        const command = itemCommand(root, publishEdit);
        if (!command || !legal(publishEdit)) throw new Error('Invalid saved draft');
        if (!marker({editor: publishEdit, command})) {setError(p('storageUnavailable')); setPublishNotice('savedNotPublished'); refreshItems(); return;}
        await write({editor: publishEdit, command});
      }
      if (!marker(undefined)) return;
      if (!draftSaved) persist({editor: undefined, option: undefined, item: saved?.item.id});
      if (publish && alive.current) setPublishNotice('published');
      refreshItems();
    } catch (reason) {
      if (!sent || (!accepted && reason instanceof ApiError && reason.status >= 400 && reason.status < 500 && reason.status !== 408)) {
        if (sent || draftSaved) marker(undefined);
        if (draftSaved) {
          if (alive.current) setPublishNotice('savedNotPublished');
          refreshItems();
        } else if (reason instanceof ApiError && reason.code === 'stale_version') {persist({editor: {...edit, stale: true}}); if (alive.current) bump();}
        fail(reason);
      } else if (reason instanceof ApiError && reason.status === 401) fail(reason);
    } finally {activeWrites.delete(storageKey); locked.current = false; if (alive.current) {setBusy(false); onBusyChange(false);}}
  }
  async function reviewWrite() {
    if (!pending || locked.current || activeWrites.has(storageKey) || !readable) return;
    locked.current = true; setBusy(true); setError('');
    try {const value = await observe(pending); if (alive.current) setReview(value);}
    catch (reason) {if (pending.editor.kind === 'remove' && reason instanceof ApiError && reason.status === 404) {if (alive.current) setReview({});} else fail(reason);}
    finally {locked.current = false; if (alive.current) setBusy(false);}
  }
  function acknowledge() {
    if (!review || locked.current || !marker(undefined)) return;
    persist({editor: undefined, option: undefined, item: review.item?.id}); setReview(undefined); bump();
  }

  const formatDate = (value: string) => shiftPriceDate(value, 0) ? new Intl.DateTimeFormat(locale, {dateStyle: 'short', timeZone: 'UTC'}).format(new Date(`${value}T00:00:00Z`)) : '—';
  const decimal = (value: string) => {
    const [whole, fraction] = value.split('.');
    const digits = fraction?.replace(/0+$/, '');
    return /^\d+$/.test(whole) ? `${BigInt(whole).toLocaleString(locale)}${digits ? `${locale === 'it' ? ',' : '.'}${digits}` : ''}` : value;
  };
  function price(price: string | null, quantity: string | null) {return price === null ? '—' : `${decimal(price)} ${list.currency_code}${quantity && !/^1(?:\.0+)?$/.test(quantity) ? ` / ${decimal(quantity)}` : ''}`;}
  function paging<T,>(page: Page<T> | undefined, go: (page: number) => void) {
    if (!page || page.total <= page.pageSize) return null;
    const pages = Math.ceil(page.total / page.pageSize);
    return <div className="pagination"><span>{a('page')} {page.page} {a('of')} {pages}</span><div><Button type="button" variant="outline" disabled={page.page <= 1} onClick={() => go(page.page - 1)}>{a('previous')}</Button><Button type="button" variant="outline" disabled={page.page >= pages} onClick={() => go(page.page + 1)}>{a('next')}</Button></div></div>;
  }
  function versionCard(version: Version, actions = false) {
    const kinds = (['edit', 'clone', 'publish', 'close', 'cancel'] as const).filter(kind => allowed(kind) && legal({kind, source: version, tiers: [], dates: {from: '', through: today}}));
    const item = actions ? selected?.item : undefined;
    const showActions = !!item && kinds.length > 0;
    return <section key={version.id} className="grid gap-2 rounded-md border p-3"><div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{t(version.status)}</Badge>{version.validity && t.has(version.validity) && <Badge variant="secondary">{t(version.validity)}</Badge>}<span>{formatDate(version.valid_from)} – {version.valid_to ? formatDate(shiftPriceDate(version.valid_to, -1) ?? '') : t('openEnd')}</span></div>
      <dl className="grid gap-1 text-sm">{(['commercial_category_code', 'commercial_family_code'] as const).map(field => <div key={field} className="flex flex-wrap gap-2"><dt>{catalog(field)}</dt><dd className="break-all">{version[field] ?? '—'}</dd></div>)}</dl>
      <div className="overflow-x-auto"><Table><TableHeader><TableRow><TierHeaders/>{showActions && <TableHead kind="actions" className="w-40">{a('actions')}</TableHead>}</TableRow></TableHeader><TableBody>
        {version.tiers.map((tier, index) => <TableRow key={tier.minimum_quantity}>
          <TableCell kind="number">{decimal(tier.minimum_quantity)}</TableCell><TableCell kind="number">{price(tier.price, null)}</TableCell><TableCell kind="number">{decimal(tier.price_quantity)}</TableCell>
          {showActions && index === 0 && <TableCell kind="actions" rowSpan={version.tiers.length}><div className="flex justify-center gap-1">
            {kinds.map(kind => {const Icon = versionActionIcons[kind]; return <Button key={kind} type="button" variant="ghost" size="icon" className="size-8" title={t(kind)} aria-label={t(kind)} disabled={busy || !!pending || !!editor} onClick={() => begin(kind, item, version)}><Icon aria-hidden="true"/></Button>;})}
          </div></TableCell>}
        </TableRow>)}
      </TableBody></Table></div>
    </section>;
  }
  const dated = !!editor && ['create', 'add', 'edit', 'clone', 'close'].includes(editor.kind);
  const tiers = !!editor && ['create', 'add', 'edit'].includes(editor.kind);
  const commandValid = !!editor && !!itemCommand(root, editor) && eligibleCreate(editor);
  const showEditor = !!editor && (!pending || busy);
  function closeDetail() {
    if (locked.current) return;
    setError('');
    persist({item: undefined});
  }
  if (!readable || tab === 'general') return null;
  return <div className="grid min-w-0 gap-4" data-pricing-items={tab}>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {publishNotice && <Alert variant={publishNotice === 'savedNotPublished' ? 'destructive' : 'default'}><AlertDescription>{pub(publishNotice)}</AlertDescription></Alert>}
    {pending && !busy && <Alert variant="destructive"><AlertDescription className="grid gap-2">{p('uncertain')}<p>{p('attempted')}: {t(pending.editor.kind)} · {pending.editor.base?.item_name ?? current.current.option?.name ?? '—'}</p>{review && <div><strong>{p('authoritative')}</strong>{review.item ? <p>{refLabel(review.item.item_code, review.item.item_name)} · {refLabel(review.item.unit_code, review.item.unit_name)}</p> : <p>{p('notFound')}</p>}{review.versions?.map(version => versionCard(version))}</div>}<div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={reviewWrite}>{p('review')}</Button>{review && <Button type="button" variant="outline" onClick={acknowledge}>{p('acknowledge')}</Button>}</div></AlertDescription></Alert>}
    {tab === 'audit' ? <><div className="overflow-x-auto"><Table><TableHeader><TableRow>{['when', 'action', 'actor', 'record'].map(field => <TableHead key={field}>{t(field)}</TableHead>)}<TableHead><AuditChangesTitle/></TableHead></TableRow></TableHeader><TableBody>{!audit?.items.length && <TableRow><TableCell colSpan={5}>{audit ? a('empty') : error ? '—' : a('loading')}</TableCell></TableRow>}{audit?.items.map(row => <TableRow key={row.id}><TableCell>{new Intl.DateTimeFormat(locale, {dateStyle: 'short', timeStyle: 'short'}).format(new Date(row.created_at))}</TableCell><TableCell>{t.has(`audit_${row.action}`) ? t(`audit_${row.action}`) : row.action}</TableCell><TableCell>{row.actor_name || t('unavailableActor')}</TableCell><TableCell>{refLabel(row.item_code, row.item_name) || t('unavailableItem')}</TableCell><TableCell><AuditChangeDetails changes={row.changes} fieldLabel={field => t.has(field) ? t(field) : ''} formatValue={(field, value) => field === 'status' && typeof value === 'string' && t.has(value) ? t(value) : undefined}/></TableCell></TableRow>)}</TableBody></Table></div>{paging(audit, page => {setAudit(undefined); persist({auditPage: page});})}</> : <>
      <div className="flex flex-wrap items-end gap-3"><div className="grid flex-1 gap-1.5"><Label htmlFor="pricing-item-search">{a('search')}</Label><Input id="pricing-item-search" value={state.search ?? ''} maxLength={150} onChange={e => {setRows(undefined); persist({search: e.target.value, page: 1});}}/></div><div className="grid gap-1.5"><Label htmlFor="pricing-item-date">{t('asOf')}</Label><Input id="pricing-item-date" type="date" value={date} disabled={!!editor || busy} onChange={e => {setRows(undefined); setDetail(undefined); persist({date: e.target.value, page: 1});}}/></div><Button type="button" variant="outline" size="icon" aria-label={a('refresh')} title={a('refresh')} disabled={busy} onClick={() => {setError(''); bump();}}><RefreshCw aria-hidden="true"/></Button>{allowed('create') && <Button type="button" disabled={busy || !!pending || !!editor} onClick={() => begin('create')}><Plus/>{t('create')}</Button>}</div>
      <div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>{t('item')}</TableHead><TableHead>{t('unit')}</TableHead><TableHead kind="number">{t('basePrice')}</TableHead><TableHead kind="number">{t('tiers')}</TableHead><TableHead kind="actions" className="w-16">{a('actions')}</TableHead></TableRow></TableHeader><TableBody>
        {!rows?.items.length && <TableRow><TableCell colSpan={5}>{!date || error ? '—' : rows ? a('empty') : a('loading')}</TableCell></TableRow>}
        {rows?.items.map(row => <TableRow key={row.id}><TableCell>{refLabel(row.item_code, row.item_name)}</TableCell><TableCell>{refLabel(row.unit_code, row.unit_name)}</TableCell><TableCell kind="number">{price(row.base_price, row.base_price_quantity)}</TableCell><TableCell kind="number">{row.tier_count}</TableCell><TableCell kind="actions"><Button type="button" variant="ghost" size="icon" disabled={busy || !!editor || !date} aria-label={`${a('details')} ${refLabel(row.item_code, row.item_name)} · ${row.unit_code ?? row.unit_name}`} onClick={() => {setDetail(undefined); setError(''); if (state.item === row.id) bump(); else persist({item: row.id});}}><Eye/></Button></TableCell></TableRow>)}
      </TableBody></Table></div>{paging(rows, page => {setRows(undefined); persist({page});})}
    </>}
    {tab === 'items' && (showEditor || (!!state.item && !pending)) && <Dialog open onOpenChange={open => {if (!open) (showEditor ? dismiss : closeDetail)();}}>
      <DialogContent data-pricing-item-detail={!showEditor ? '' : undefined} showCloseButton={showEditor} className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto sm:max-w-2xl">
      {!showEditor ? <>
        <DialogHeader><DialogTitle>{selected ? refLabel(selected.item.item_code, selected.item.item_name) : a('details')}</DialogTitle><DialogDescription>{selected ? refLabel(selected.item.unit_code, selected.item.unit_name) : error || a('loading')}</DialogDescription></DialogHeader>
        {selected && <div className="grid min-w-0 gap-3">
          <section className="grid min-w-0 gap-2"><h3 className="font-medium">{t('priceAtDate', {date: formatDate(date)})}</h3>{selected.atDate ? versionCard(selected.atDate) : <p>{t('noPrice')}</p>}</section>
          <section className="grid min-w-0 gap-2"><h3 className="font-medium">{t('history')}</h3>{selected.versions.length ? selected.versions.map(version => versionCard(version, true)) : <p>{a('empty')}</p>}</section>
        </div>}
        <DialogFooter><Button type="button" variant="outline" onClick={closeDetail}>{a('close')}</Button>{selected && allowed('add') && <Button type="button" onClick={() => begin('add', selected.item)}>{t('add')}</Button>}{selected && allowed('remove') && !selected.versions.some(version => version.published_at || version.status === 'PUBLISHED') && <Button type="button" variant="outline" onClick={() => begin('remove', selected.item)}>{t('remove')}</Button>}</DialogFooter>
      </> : editor && <><DialogHeader><DialogTitle>{t(editor.kind)}</DialogTitle><DialogDescription>{editor.base ? refLabel(editor.base.item_code, editor.base.item_name) : t('createDescription')}</DialogDescription></DialogHeader>
      <form className="grid min-w-0 gap-4" onSubmit={e => {e.preventDefault(); e.stopPropagation(); return requestSave();}}>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}{editor.stale && <Alert variant="destructive"><AlertDescription>{p('stale')}</AlertDescription></Alert>}
        {editor.kind === 'create' && <div className="grid items-start gap-3 sm:grid-cols-2"><ServerSearch id="pricing-item-option-search" label={t('searchItems')} required search={state.optionSearch ?? ''} page={state.optionPage ?? 1} value={editor.itemId} selectedLabel={state.option ? optionLabel(state.option) : t('unavailableItem')} disabled={busy || !usable}
          load={loadOptions} getId={option => option.id} getLabel={optionLabel} isDisabled={option => !option.units.length}
          labels={{placeholder: t('searchTerms'), loading: a('loading'), empty: a('empty'), error: t('searchError'), retry: t('searchRetry'), previous: a('previous'), next: a('next'), page: a('page'), of: a('of')}}
          onSearchChange={value => {if (!locked.current) {setError(''); persist({optionSearch: value, optionPage: 1});}}}
          onPageChange={page => {if (!locked.current) persist({optionPage: page});}}
          onSelect={option => {
            if (locked.current || pendingRef.current || !usable || !option.units.length) return;
            const edit = current.current.editor;
            if (edit?.kind !== 'create') return;
            const unitId = option.units.some(unit => unit.id === edit.unitId) ? edit.unitId : option.units[0].id;
            setError('');
            persist({option, optionSearch: '', optionPage: 1, editor: {...edit, itemId: option.id, unitId}});
          }}/>
          <Choice id="pricing-item-unit" label={t('unit')} value={editor.unitId ?? ''} disabled={busy || !usable || !state.option?.units.length} options={state.option?.units ?? []} onChange={id => {if (state.option?.units.some(unit => unit.id === id)) change({unitId: id});}}/></div>}
        {dated && <div className="grid gap-3 sm:grid-cols-2">{editor.kind !== 'close' && <div className="grid gap-1.5"><Label htmlFor="pricing-version-from" required>{t('from')}</Label><Input id="pricing-version-from" type="date" required value={editor.dates.from} readOnly={busy || !usable} onChange={e => change({dates: {...editor.dates, from: e.target.value}})}/></div>}<div className="grid gap-1.5"><Label htmlFor="pricing-version-through" required={editor.kind === 'close'}>{t('through')}</Label><Input id="pricing-version-through" type="date" required={editor.kind === 'close'} min={editor.kind === 'close' ? today : editor.dates.from} max="9999-12-30" value={editor.dates.through} readOnly={busy || editor.stale || !allowed(editor.kind)} onChange={e => change({dates: {...editor.dates, through: e.target.value}})}/></div></div>}
        {tiers && <fieldset className="grid min-w-0 gap-2"><legend>{t('tiers')}</legend><div className="overflow-x-auto"><Table><TableHeader><TableRow><TierHeaders required/><TableHead kind="actions" className="w-12">{a('actions')}</TableHead></TableRow></TableHeader><TableBody>{editor.tiers.map((tier, index) => <TableRow key={index}>{tierFields.map(field => <TableCell key={field} kind="number"><Input aria-label={`${t(field)} ${index + 1}`} className="min-w-24 text-right" inputMode="decimal" maxLength={20} required value={tier[field]} readOnly={busy || !usable} onChange={e => change({tiers: editor.tiers.map((row, i) => i === index ? {...row, [field]: e.target.value} : row)})}/></TableCell>)}<TableCell kind="actions"><Button type="button" size="icon" variant="ghost" aria-label={`${t('removeTier')} ${index + 1}`} disabled={busy || !usable} onClick={() => change({tiers: editor.tiers.filter((_, i) => i !== index)})}><Trash2/></Button></TableCell></TableRow>)}</TableBody></Table></div><Button type="button" variant="outline" size="icon" className="justify-self-start" aria-label={t('addTier')} title={t('addTier')} disabled={busy || !usable} onClick={() => change({tiers: [...editor.tiers, {...blankTier(), minimum_quantity: ''}]})}><Plus aria-hidden="true"/></Button></fieldset>}
        {['publish', 'close', 'cancel', 'remove'].includes(editor.kind) && <p>{t(`confirm_${editor.kind}`)}</p>}
        {!commandValid && (dated || tiers) && <p className="text-sm text-muted-foreground">{t('invalidDraft')}</p>}
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={dismiss}>{a('cancel')}</Button>{allowed(editor.kind) && <Button type="submit" disabled={busy || !usable || !commandValid}>{savesDraft(editor.kind) ? a('save') : t(editor.kind)}</Button>}</DialogFooter>
      </form></>}</DialogContent></Dialog>}
    {tab === 'items' && confirmation && <PublishOnSave open onCancel={() => resolveConfirmation(confirmation)} onDecision={publish => resolveConfirmation(confirmation, publish)} blockedReason={!allowed('publish') ? pub('notAuthorized') : !validTiers(confirmation.edit.tiers) ? pub('invalidDraft') : undefined}/>}
  </div>;
}

function Choice({id, value, label, options, disabled, onChange}: {id: string; value: string; label: string; options: {id: string; code: string | null; name: string}[]; disabled: boolean; onChange: (value: string) => void}) {
  return <div className="grid min-w-0 gap-1.5"><Label htmlFor={id} required>{label}</Label><Select value={value} disabled={disabled} required onValueChange={onChange}><SelectTrigger id={id} className="w-full"><SelectValue placeholder="—"/></SelectTrigger><SelectContent>{options.map(row => <SelectItem key={row.id} value={row.id}>{refLabel(row.code, row.name)}</SelectItem>)}</SelectContent></Select></div>;
}

function verifyItemWrite(entry: ItemPending, result: ItemResult, observed: {item?: ItemRow; versions?: Version[]}) {
  const edit = entry.editor, item = observed.item;
  if (!item || item.id !== result.item.id || item.version !== result.item.version || item.item_id !== result.item.item_id || item.unit_of_measure_id !== result.item.unit_of_measure_id) return false;
  const base = edit.base;
  if (base ? item.id !== base.id || item.version !== base.version + 1 || item.item_id !== base.item_id || item.unit_of_measure_id !== base.unit_of_measure_id : item.item_id !== edit.itemId || item.unit_of_measure_id !== edit.unitId || item.version !== 1) return false;
  const accepted = result.version;

  const version = observed.versions?.find(row => row.id === accepted?.id);
  if (!accepted || !version || version.status !== accepted.status || version.valid_from !== accepted.valid_from || version.valid_to !== accepted.valid_to || version.published_at !== accepted.published_at || version.published_by !== accepted.published_by || !sameTiers(version.tiers, accepted.tiers)) return false;
  const end = edit.dates.through ? shiftPriceDate(edit.dates.through, 1) : null;
  if (savesDraft(edit.kind)) return version.status === 'DRAFT' && !version.published_at && !version.published_by && version.valid_from === edit.dates.from && version.valid_to === end && sameTiers(version.tiers, edit.tiers) && (edit.kind === 'edit' ? version.id === edit.source?.id : version.id !== edit.source?.id) && {item, version};
  const source = edit.source;
  return !!source && version.id === source.id && version.valid_from === source.valid_from && version.valid_to === (edit.kind === 'close' ? end : source.valid_to) && sameTiers(version.tiers, source.tiers) && version.status === (edit.kind === 'cancel' ? 'CANCELLED' : 'PUBLISHED') && {item, version};
}
