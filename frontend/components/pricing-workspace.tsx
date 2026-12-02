"use client";

import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useTranslations} from 'next-intl';
import {Archive, ChevronLeft, CircleCheck, CircleMinus, Eye, Info, Pencil, Plus, RefreshCw} from 'lucide-react';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel} from '@/components/ui/alert-dialog';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';

import {FilterBar} from '@/components/ui/filter-bar';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {Textarea} from '@/components/ui/textarea';
import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@/components/ui/tooltip';
import {api, ApiError} from '@/lib/api';
import {PricingItems} from '@/components/pricing-items';
import {itemRecoveryKey, priceItems} from '@/lib/pricing-items';
import {can, pricingPermission, type Session} from '@/lib/model';
import {
  bases, companyAllows, companyPath, defaultValues, directions, initialFilters, listPath, listQuery,
  priceStatuses, priceValues, pricingCommand, pricingKey, pricingLists, pricingSettings, readPricing, restorePricingFilters, savePricing,
  transitions, validPrice, verifiedPricing,
  type Company, type DefaultOption, type Direction, type Filters, type Lookups, type Page, type Pending,
  type PriceDraft, type PriceList, type PriceValues, type PriceTab, type PricingSection, type Recovery, type Settings, type Transition,
} from '@/lib/pricing';

type Props = {session: Session; tenant: string; section: PricingSection; scope: (path: string) => string; onError: (error: unknown) => string; heading: ReactNode; parentBack: ReactNode};
type Option = {value: string; label: string; disabled?: boolean};
const none = '__none__';
const writesInFlight = new Set<string>();
const defaultFields = {SALE: 'default_sale_price_list_id', PURCHASE: 'default_purchase_price_list_id'} as const;
const transitionIcon = {activate: CircleCheck, deactivate: CircleMinus, archive: Archive};
const forbidden = () => new ApiError('forbidden', 403);
const freshWriteRejected = (error: unknown) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;

function Choice({id, label, value, options, disabled, required, help, onChange}: {id: string; label: string; value: string; options: Option[]; disabled?: boolean; required?: boolean; help?: ReactNode; onChange: (value: string) => void}) {
  const fieldLabel = <Label htmlFor={id} required={required}>{label}</Label>;
  return <div className="grid min-w-0 gap-1.5">{help ? <div className="flex items-center gap-1">{fieldLabel}{help}</div> : fieldLabel}
    <Select value={value} onValueChange={onChange} disabled={disabled} required={required}>
      <SelectTrigger id={id} className="w-full"><SelectValue placeholder="—"/></SelectTrigger>
      <SelectContent>{options.map(option => <SelectItem key={option.value} value={option.value} disabled={option.disabled}>{option.label}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}
function historical(options: Option[], value: string, label = value): Option[] {
  return value && !options.some(option => option.value === value) ? [...options, {value, label, disabled: true}] : options;
}
function exact(session: Session, resource: string, company: Company | undefined, action: string) {
  return can(session, resource, action) && companyAllows(company, pricingPermission(resource, action));
}

export function PricingWorkspace({session, tenant, section, scope, onError, heading, parentBack}: Props) {
  const t = useTranslations('pricing'), a = useTranslations('app'), actionText = useTranslations('permissionActions'), pt = useTranslations('pricingItems');
  const key = pricingKey(session.id, tenant, section);
  const [stored, setStored] = useState<Recovery>(() => readPricing(key) ?? {});
  const state = useRef(stored);
  const [pending, setPending] = useState<Pending | undefined>(() => readPricing(`${key}:pending`));
  const pendingRef = useRef(pending);
  const [lookups, setLookups] = useState<Lookups>();
  const [list, setList] = useState<Page<PriceList>>();
  const [currentSettings, setCurrentSettings] = useState<Settings>();
  const [options, setOptions] = useState<Record<Direction, DefaultOption[]>>();
  const [currentPrice, setCurrentPrice] = useState<PriceList>();
  const [confirm, setConfirm] = useState<{row: PriceList; action: Transition}>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [editingLoad, setEditingLoad] = useState(false);
  const [review, setReview] = useState<{value: PriceList | Settings | null}>();
  const [refresh, setRefresh] = useState(0);
  const [lookupRefresh, setLookupRefresh] = useState(0);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [itemsBusy, setItemsBusy] = useState(false);
  const alive = useRef(false), locked = useRef(false), editRequest = useRef(0);
  const report = useRef(onError);
  report.current = onError;
  const isList = section === pricingLists;
  const permitted = !!tenant && (can(session, section, 'read') || isList && can(session, priceItems, 'read'));
  const filters = restorePricingFilters(stored.filters);
  const selected = stored.companyId ?? '';
  const companies = (lookups?.companies ?? []).filter(company => exact(session, section, company, 'read') || isList && exact(session, priceItems, company, 'read'));
  const company = (id: string) => companies.find(row => row.id === id);
  const canAct = (id: string, action: string) => exact(session, section, company(id), 'read') && exact(session, section, company(id), action);
  const writableSettings = canAct(selected, 'update');
  const draft = stored.price;
  const settingsDraft = stored.settings;

  function persist(patch: Partial<Recovery>) {
    const next = {...state.current, ...patch};
    state.current = next;
    savePricing(key, next);
    if (alive.current) setStored(next);
  }
  function setMarker(value?: Pending) {
    if (!savePricing(`${key}:pending`, value)) return false;
    pendingRef.current = value;
    if (alive.current) setPending(value);
    return true;
  }
  function fail(reason: unknown) {
    if (!alive.current) return;
    if (reason instanceof ApiError && reason.code === 'stale_version') setError(t('stale'));
    else if (reason instanceof ApiError && (reason.code.startsWith('pricing_') || reason.code === 'version_exhausted') && t.has(reason.code)) setError(t(reason.code));
    else setError(report.current(reason));
  }

  useEffect(() => {alive.current = true; return () => {alive.current = false; editRequest.current++;};}, []);
  useEffect(() => {
    if (!permitted) return;
    let active = true;
    setLookups(undefined);
    api<Lookups>(scope('/pricing/lookups')).then(data => {if (active) setLookups(data);}).catch(reason => {if (active) fail(reason);});
    return () => {active = false;};
  }, [scope, permitted, lookupRefresh, session]);

  useEffect(() => {
    if (!permitted || !lookups || !isList || (filters.companyId && !company(filters.companyId))) {setList(undefined); return;}
    let active = true;
    setLoading(true);
    setList(undefined);
    const timer = setTimeout(() => {
      api<Page<PriceList>>(scope(listQuery(filters))).then(data => {
        if (!active) return;
        const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize));
        if (data.page > lastPage) persist({filters: {...restorePricingFilters(state.current.filters), page: lastPage}});
        else setList(data);
      }).catch(reason => {if (active) fail(reason);}).finally(() => {if (active) setLoading(false);});
    }, 180);
    return () => {active = false; clearTimeout(timer);};
  }, [scope, permitted, lookups, isList, filters.companyId, filters.direction, filters.currencyCode, filters.status, filters.search, filters.page, refresh, session]);

  async function defaultOptions(companyId: string, direction: Direction) {
    const options: DefaultOption[] = [];
    const ids = new Set<string>();
    for (let page = 1; page <= 1000; page++) {
      const result = await api<Page<DefaultOption>>(scope(`${companyPath(companyId)}/default-options?direction=${direction}&page=${page}&pageSize=100`));
      for (const option of result.items) {if (ids.has(option.id)) throw new Error('Duplicate price list'); ids.add(option.id); options.push(option);}
      if (options.length === result.total) return options;
      if (options.length > result.total || !result.items.length) break;
    }
    throw new Error('Incomplete price lists');
  }

  useEffect(() => {
    setCurrentSettings(undefined);
    setOptions(undefined);
    if (isList || !permitted || !company(selected)) return;
    let active = true;
    const url = `${companyPath(selected)}/settings`;
    api<Settings>(scope(url)).then(data => {
      if (!active || data.tenant_id !== tenant || data.company_id !== selected) return;
      setCurrentSettings(data);
      const recovered = state.current.settings;
      if (recovered?.base.company_id === selected && data.version !== recovered.base.version) persist({settings: {...recovered, stale: true}});
    }).catch(reason => {if (active) fail(reason);});
    if (writableSettings) Promise.all(directions.map(direction => defaultOptions(selected, direction))).then(([SALE, PURCHASE]) => {
      if (active) setOptions({SALE, PURCHASE});
    }).catch(reason => {if (active) fail(reason);});
    return () => {active = false;};
  }, [scope, permitted, isList, lookups, selected, writableSettings, refresh, session]);

  useEffect(() => {
    const recovered = state.current.price;
    setCurrentPrice(undefined);
    if (!isList || !permitted || !recovered?.base || !lookups || pendingRef.current || !company(recovered.values.company_id)) return;
    const base = recovered.base;
    let active = true;
    api<PriceList>(scope(listPath(base.id))).then(row => {
      if (!active || row.id !== base.id || row.tenant_id !== tenant || row.company_id !== base.company_id) return;
      setCurrentPrice(row);
      const latest = state.current.price;
      if (latest?.base?.id === base.id && row.version !== latest.base.version) persist({price: {...latest, stale: true}});
    }).catch(reason => {if (active) fail(reason);});
    return () => {active = false;};
  }, [scope, permitted, isList, lookups, refresh, session]);

  function filter(value: Partial<Filters>) {persist({filters: {...restorePricingFilters(state.current.filters), page: 1, ...value}});}
  function reload() {
    if (locked.current || writesInFlight.has(key)) return;
    if (pendingRef.current) {
      const marker = readPricing<Pending>(`${key}:pending`);
      pendingRef.current = marker;
      setPending(marker);
      if (!marker) {
        const recovered = readPricing<Recovery>(key) ?? {};
        state.current = recovered;
        setStored(recovered);
      }
    }
    setError(''); setSaved(false); setLookupRefresh(value => value + 1);
  }
  function closePrice() {if (locked.current || pendingRef.current || itemsBusy) return; editRequest.current++; persist({price: undefined, priceTab: undefined}); setCurrentPrice(undefined); setError('');}
  function newPrice() {
    const available = companies.filter(row => canAct(row.id, 'create'));
    const chosen = available.find(row => row.id === filters.companyId) ?? available[0];
    if (locked.current || pendingRef.current || !chosen || editingLoad) return;
    setSaved(false); setError('');
    persist({priceTab: 'general', price: {base: null, values: {company_id: chosen.id, name: '', code: '', description: null, direction: 'SALE', currency_code: lookups?.currencies.find(row => row.is_enabled)?.code ?? '', price_basis: 'NET'}}});
  }
  async function openPrice(row: PriceList) {
    if (!company(row.company_id) || locked.current || pendingRef.current) return;
    const request = ++editRequest.current;
    setSaved(false); setError(''); setEditingLoad(true);
    try {
      const current = await api<PriceList>(scope(listPath(row.id)));
      if (!alive.current || request !== editRequest.current || current.id !== row.id || current.tenant_id !== tenant || current.company_id !== row.company_id) return;
      const itemKey = itemRecoveryKey(key, row.id);
      setCurrentPrice(current); persist({priceTab: readPricing(`${itemKey}:pending`) ? 'items' : 'general', price: {base: current, values: priceValues(current)}});
    } catch (reason) {if (request === editRequest.current) fail(reason);}
    finally {if (alive.current && request === editRequest.current) setEditingLoad(false);}
  }

  function commandCompany(command: Pending) {return 'companyId' in command ? command.companyId : command.values.company_id;}
  async function authoritative(command: Pending): Promise<PriceList | Settings | null> {
    if (command.kind === 'settings') return api<Settings>(scope(`${companyPath(command.companyId)}/settings`));
    const id = command.kind === 'create' ? command.resultId : command.id;
    if (id) return api<PriceList>(scope(listPath(id)));
    if (command.kind !== 'create') return null;
    // Una creazione senza risposta non ha ancora un ID noto: confronta il codice nell'azienda esatta.
    const rows: PriceList[] = [];
    for (let page = 1; page <= 1000; page++) {
      const data = await api<Page<PriceList>>(scope(listQuery({...initialFilters, status: '', page, companyId: command.values.company_id, search: command.values.code}, 100)));
      rows.push(...data.items);
      if (rows.length === data.total) {
        const found = rows.find(row => row.tenant_id === tenant && row.company_id === command.values.company_id && row.code === command.values.code);
        return found ? api<PriceList>(scope(listPath(found.id))) : null;
      }
      if (!data.items.length || rows.length > data.total) break;
    }
    throw new Error('Incomplete price lists');
  }

  async function execute(command: Pending) {
    const companyId = commandCompany(command), action = command.kind === 'settings' ? 'update' : command.kind;
    if (locked.current || writesInFlight.has(key) || pendingRef.current || !canAct(companyId, action)) return;
    writesInFlight.add(key);
    locked.current = true; setBusy(true); setError(''); setSaved(false);
    let sent = false, accepted = false;
    try {
      const fresh = await api<Session>('/session');
      if (!alive.current) return;
      if (fresh.id !== session.id || fresh.mustChangePassword || fresh.isSuperAdmin !== session.isSuperAdmin || (!fresh.isSuperAdmin && fresh.tenantId !== tenant) || !can(fresh, section, 'read') || !can(fresh, section, action)) throw forbidden();
      const refs = await api<Lookups>(scope('/pricing/lookups'));
      if (!alive.current) return;
      const target = refs.companies.find(row => row.id === companyId);
      if (!exact(fresh, section, target, 'read') || !exact(fresh, section, target, action)) {setLookups(refs); throw forbidden();}
      if (!setMarker(command)) {setError(t('storageUnavailable')); return;}
      const request = pricingCommand(command);
      sent = true;
      const response = await api<PriceList | Settings>(scope(request.path), request.method, request.body);
      accepted = true;
      const checked = command.kind === 'create' && 'id' in response ? {...command, resultId: response.id} : command;
      if (checked !== command) setMarker(checked);
      const observed = await authoritative(checked);
      if (!observed || !verifiedPricing(checked, response, observed, tenant)) throw new Error('Unconfirmed pricing write');
      const openItems = command.kind === 'create' && 'id' in observed &&
        exact(fresh, priceItems, target, 'read') && exact(fresh, priceItems, target, 'create');
      if (openItems && 'id' in observed) {
        persist({priceTab: 'items', price: {base: observed, values: priceValues(observed)}});
        if (alive.current) setCurrentPrice(observed);
      } else {
        persist({price: undefined, settings: undefined});
      }
      if (!setMarker(undefined)) return;
      if (alive.current) {setSaved(true); setConfirm(undefined); setRefresh(value => value + 1);}
    } catch (reason) {
      if (!sent || (!accepted && freshWriteRejected(reason))) {
        if (sent) setMarker(undefined);
        if (reason instanceof ApiError && reason.code === 'stale_version') {
          if (state.current.price) persist({price: {...state.current.price, stale: true}});
          if (state.current.settings) persist({settings: {...state.current.settings, stale: true}});
          if (alive.current) {setConfirm(undefined); setRefresh(value => value + 1);}
        }
        fail(reason);
      } else if (alive.current) {setConfirm(undefined); if (reason instanceof ApiError && reason.status === 401) fail(reason);}
    } finally {writesInFlight.delete(key); locked.current = false; if (alive.current) setBusy(false);}
  }

  async function reviewPending() {
    if (!pending || locked.current || !company(commandCompany(pending))) return;
    if (writesInFlight.has(key)) {setError(t('writeInProgress')); return;}
    if (!readPricing<Pending>(`${key}:pending`)) {reload(); return;}
    locked.current = true; setBusy(true); setError(''); setReview(undefined);
    try {
      const result = await authoritative(pending);
      if (result && (result.company_id !== commandCompany(pending) || result.tenant_id !== tenant)) throw forbidden();
      if (alive.current) setReview({value: result});
    } catch (reason) {fail(reason);}
    finally {locked.current = false; if (alive.current) setBusy(false);}
  }
  function acknowledge() {
    if (!review || locked.current || !pendingRef.current) return;
    if (!setMarker(undefined)) {setError(t('storageUnavailable')); return;}
    persist({price: undefined, settings: undefined});
    setReview(undefined); setRefresh(value => value + 1);
  }

  if (!permitted) return null;
  const draftBase = draft?.base;
  const activeCompany = draft && company(draft.values.company_id);
  const hasItems = !!draftBase && !!currentPrice && currentPrice.id === draftBase.id && exact(session, priceItems, activeCompany, 'read');
  const tabs: PriceTab[] = [...(!draftBase || exact(session, section, activeCompany, 'read') ? ['general' as const] : []), ...(hasItems ? ['items', 'audit'] as const : [])];
  const priceTab = stored.priceTab && tabs.includes(stored.priceTab) ? stored.priceTab : tabs[0];

  const priceValidated = draft && (!draftBase || currentPrice?.id === draftBase.id) && (!draftBase || currentPrice?.version === draftBase.version);
  const priceEditable = !!draft && !!company(draft.values.company_id) && (!draftBase || draftBase.status !== 'ARCHIVED') && canAct(draft.values.company_id, draftBase ? 'update' : 'create') && !!priceValidated && !draft.stale;
  const priceDisabled = !priceEditable || busy;
  const priceValid = !!draft && validPrice(draft.values, lookups?.currencies ?? [], draftBase ?? null);
  const firstLocked = !!draftBase?.first_activated_at;
  const currencyOptions = lookups?.currencies.map(row => ({value: row.code, label: `${row.code} · ${row.name}`, disabled: !row.is_enabled})) ?? [];
  const enumOptions = (items: readonly (Direction | PriceValues['price_basis'] | PriceList['status'])[]) => items.map(value => ({value, label: t(value)}));
  const companyOptions = companies.map(row => ({value: row.id, label: row.name}));
  function changePrice(patch: Partial<PriceValues>) {if (draft && priceEditable && !locked.current && !pendingRef.current) persist({price: {...draft, values: {...draft.values, ...patch}}});}
  const settingsValues = settingsDraft?.values ?? (currentSettings && defaultValues(currentSettings));
  const settingsChanged = !!settingsDraft && JSON.stringify(settingsDraft.values) !== JSON.stringify(defaultValues(settingsDraft.base));
  const settingsEditable = writableSettings && !!options && !!currentSettings && currentSettings.company_id === selected && !settingsDraft?.stale && !busy && !pending;
  const settingsValid = !!options && !!settingsValues && directions.every(direction => {
    const field = defaultFields[direction], value = settingsValues[field];
    return value === null || value === currentSettings?.[field] || options[direction].some(item => item.id === value);
  });
  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const refreshButton = <Button type="button" variant="outline" size="icon" onClick={reload} disabled={busy} title={a('refresh')} aria-label={a('refresh')}><RefreshCw className={loading && lookups ? 'animate-spin' : ''}/></Button>;
  function status(row: PriceList) {return <Badge variant={row.status === 'ACTIVE' ? 'default' : row.status === 'ARCHIVED' ? 'outline' : 'secondary'}>{t(row.status)}</Badge>;}
  function summary(row: PriceList | Settings) {
    if ('status' in row) return <p>{row.code} · {row.name} · {row.description || '—'} · {t(row.direction)} · {row.currency_code} · {t(row.price_basis)} · {t(row.status)}</p>;
    return <p>{t('defaultSale')}: {row.default_sale_price_list_name ?? row.default_sale_price_list_id ?? '—'} · {t('defaultPurchase')}: {row.default_purchase_price_list_name ?? row.default_purchase_price_list_id ?? '—'}</p>;
  }
  const canCreate = isList && companies.some(row => canAct(row.id, 'create'));
  return <div className="min-w-0 space-y-4" data-pricing-section={section}>
    {!draft && parentBack}
    {!draft && <div className="page-heading">{heading}<div className="flex flex-wrap gap-2">{refreshButton}{canCreate && <Button type="button" disabled={busy || !!pending || editingLoad} onClick={newPrice}><Plus/>{t('newList')}</Button>}</div></div>}
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {lookups && draft && !company(draft.values.company_id) && !pending && <Alert variant="destructive"><AlertDescription>{t('unavailable')} <Button type="button" variant="outline" onClick={closePrice}>{a('cancel')}</Button></AlertDescription></Alert>}
    {saved && <p className="success" role="status">{a('saved')}</p>}
    {pending && !busy && <Alert variant="destructive"><AlertDescription className="space-y-2">
      <p>{t('uncertain')}</p>
      <p>{t('attempted')}: {pending.kind === 'settings' ? t('defaults') : pending.kind === 'create' || pending.kind === 'update' ? `${pending.values.code} · ${pending.values.name}` : actionText(pending.kind)} · {company(commandCompany(pending))?.name ?? '—'}</p>
      {pending.kind === 'settings' && <p>{t('defaultSale')}: {pending.values.default_sale_price_list_id ?? '—'} · {t('defaultPurchase')}: {pending.values.default_purchase_price_list_id ?? '—'}</p>}
      {review && <div><strong>{t('authoritative')}</strong>{review.value ? summary(review.value) : <p>{t('notFound')}</p>}</div>}
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={!company(commandCompany(pending))} onClick={reviewPending}>{t('review')}</Button>{review && <Button type="button" variant="outline" onClick={acknowledge}>{t('acknowledge')}</Button>}</div>
    </AlertDescription></Alert>}
    {isList ? !draft && <Card className="gap-0 overflow-hidden py-0">
      <div className="p-4"><FilterBar id="pricing-filters" expanded={filters.expanded} onExpandedChange={expanded => persist({filters: {...filters, expanded}})} fields={[
        {key: 'search', grow: true, minWidth: 200, content: <div className="grid gap-1.5"><Label htmlFor="pricing-search">{a('search')}</Label><Input id="pricing-search" maxLength={150} placeholder={t('searchList')} value={filters.search} onChange={event => filter({search: event.target.value})}/></div>},
        {key: 'company', minWidth: 160, content: <Choice id="pricing-filter-company" label={t('company')} value={filters.companyId || none} options={historical([{value: none, label: t('allCompanies')}, ...companyOptions], filters.companyId, t('unavailable'))} onChange={value => filter({companyId: value === none ? '' : value})}/>},
        {key: 'direction', minWidth: 130, content: <Choice id="pricing-filter-direction" label={t('direction')} value={filters.direction || none} options={[{value: none, label: t('all')}, ...enumOptions(directions)]} onChange={value => filter({direction: value === none ? '' : value})}/>},
        {key: 'currency', minWidth: 135, content: <Choice id="pricing-filter-currency" label={t('currency')} value={filters.currencyCode || none} options={historical([{value: none, label: t('all')}, ...currencyOptions.map(option => ({...option, disabled: false}))], filters.currencyCode)} onChange={value => filter({currencyCode: value === none ? '' : value})}/>},
        {key: 'status', minWidth: 135, content: <Choice id="pricing-filter-status" label={t('status')} value={filters.status || none} options={[{value: none, label: t('allStatuses')}, ...enumOptions(priceStatuses)]} onChange={value => filter({status: priceStatuses.find(status => status === value) ?? ''})}/>},
      ]}/></div>
      {lookups && filters.companyId && !company(filters.companyId) && <p className="px-4" role="status">{t('unavailable')}</p>}
      <div className="table-scroll"><Table aria-busy={loading || editingLoad}><TableHeader><TableRow>
        {(['code', 'name', 'company', 'direction', 'currency', 'basis'] as const).map(field => <TableHead key={field}>{t(field)}</TableHead>)}<TableHead kind="status">{t('status')}</TableHead><TableHead kind="actions" className="w-28">{a('actions')}</TableHead>
      </TableRow></TableHeader><TableBody>
        {!list?.items.length && <TableRow><TableCell colSpan={8}><p className="table-empty" role="status">{error ? '—' : loading || !lookups ? a('loading') : a('empty')}</p></TableCell></TableRow>}
        {list?.items.filter(row => row.tenant_id === tenant && company(row.company_id)).map(row => {
          const edit = row.status !== 'ARCHIVED' && canAct(row.company_id, 'update');
          return <TableRow key={row.id}><TableCell>{row.code}</TableCell><TableCell className="font-medium">{row.name}</TableCell><TableCell>{company(row.company_id)?.name}</TableCell><TableCell>{t(row.direction)}</TableCell><TableCell>{row.currency_code}</TableCell><TableCell>{t(row.price_basis)}</TableCell><TableCell kind="status">{status(row)}</TableCell><TableCell kind="actions" className="w-28"><div className="flex justify-center gap-0.5">
            <Button type="button" variant="ghost" size="icon" className="size-8" title={a(edit ? 'edit' : 'details')} aria-label={`${a(edit ? 'edit' : 'details')} ${row.code}`} disabled={busy || !!pending || !!draft || editingLoad} onClick={() => openPrice(row)}>{edit ? <Pencil/> : <Eye/>}</Button>
            {transitions(row).filter(action => canAct(row.company_id, action)).map(action => {const Icon = transitionIcon[action]; return <Button key={action} type="button" variant="ghost" size="icon" className="size-8" title={actionText(action)} aria-label={`${actionText(action)} ${row.code}`} disabled={busy || !!pending || !!draft || editingLoad} onClick={() => {if (!locked.current && !pendingRef.current) {setError(''); setSaved(false); setConfirm({row, action});}}}><Icon/></Button>;})}
          </div></TableCell></TableRow>;
        })}
      </TableBody></Table></div>
      {list && <div className="pagination"><span>{a('page')} {list.page} {a('of')} {pages} · {list.total} {a('records', {count: list.total})}</span><div><Button variant="outline" disabled={list.page <= 1} onClick={() => filter({page: list.page - 1})}>{a('previous')}</Button><Button variant="outline" disabled={list.page >= pages} onClick={() => filter({page: list.page + 1})}>{a('next')}</Button></div></div>}
    </Card> : <Card className="p-4">
      <Choice id="pricing-settings-company" label={t('company')} value={selected || none} options={historical([{value: none, label: t('chooseCompany')}, ...companyOptions], selected, t('unavailable'))} disabled={busy || !!pending || settingsChanged} onChange={value => {if (!locked.current && !pendingRef.current && !settingsChanged) {setSaved(false); setError(''); persist({companyId: value === none ? '' : value, settings: undefined});}}}/>
      {lookups && selected && !company(selected) && !pending && <Alert variant="destructive"><AlertDescription>{t('unavailable')} {settingsDraft && <Button type="button" variant="outline" onClick={() => persist({settings: undefined, companyId: ''})}>{a('cancel')}</Button>}</AlertDescription></Alert>}
      {selected && company(selected) && !currentSettings && !error && <p role="status">{a('loading')}</p>}
      {currentSettings?.company_id === selected && company(selected) && settingsValues && <form className="grid gap-4" onSubmit={event => {
        event.preventDefault();
        if (settingsDraft && settingsChanged && settingsEditable && settingsValid && currentSettings.version === settingsDraft.base.version) return execute({kind: 'settings', companyId: selected, expectedVersion: settingsDraft.base.version, values: settingsDraft.values});
      }}>
        {settingsDraft?.stale && <Alert variant="destructive"><AlertDescription>{t('stale')}{summary(currentSettings)}</AlertDescription></Alert>}
        <div className="grid gap-4 md:grid-cols-2">{directions.map(direction => {
          const field = defaultFields[direction], value = settingsValues[field], name = direction === 'SALE' ? currentSettings.default_sale_price_list_name : currentSettings.default_purchase_price_list_name;
          return <Choice key={direction} id={`pricing-default-${direction.toLowerCase()}`} label={t(direction === 'SALE' ? 'defaultSale' : 'defaultPurchase')} value={value ?? none} disabled={!settingsEditable} options={historical([{value: none, label: t('noDefault')}, ...(options?.[direction] ?? []).map(item => ({value: item.id, label: `${item.code} · ${item.name}`}))], value ?? '', value === currentSettings[field] ? name ?? t('unavailable') : t('unavailable'))} onChange={id => {
            if (settingsEditable && !locked.current && !pendingRef.current && (id === none || options?.[direction].some(option => option.id === id))) persist({settings: {base: settingsDraft?.base ?? currentSettings, values: {...settingsValues, [field]: id === none ? null : id}}});
          }}/>;
        })}</div>
        {(writableSettings || !!settingsDraft) && <div className="flex flex-wrap justify-end gap-2">{settingsDraft && <Button type="button" variant="outline" disabled={busy || !!pending} onClick={() => {if (!locked.current && !pendingRef.current) {persist({settings: undefined}); setError('');}}}>{a('cancel')}</Button>}{writableSettings && <Button type="submit" disabled={!settingsEditable || !settingsValid || !settingsChanged}>{a('save')}</Button>}</div>}
      </form>}
    </Card>}
    {draft && (!pending || busy) && company(draft.values.company_id) && <section data-pricing-list-page={draftBase ? 'detail' : 'new'} aria-labelledby="price-page-title" className="min-w-0 space-y-4">
      <Button type="button" variant="outline" onClick={closePrice} disabled={busy || itemsBusy}><ChevronLeft/>{t('backToLists')}</Button>
      <div className="min-w-0 space-y-4"><h2 id="price-page-title" className="text-2xl font-semibold">{draftBase ? draftBase.name : t('newList')}</h2>
        {draftBase && <div className="flex flex-wrap items-center gap-2"><span>{draftBase.code} · {t(draftBase.direction)} · {draftBase.currency_code} · {t(draftBase.price_basis)}</span>{status(draftBase)}</div>}
        {hasItems && <div role="tablist" aria-label={t('listDetails')} className="flex flex-wrap gap-2 border-b pb-2">{tabs.map((tab, index) => <Button key={tab} id={`price-tab-${tab}`} type="button" role="tab" aria-selected={tab === priceTab} aria-controls={`price-panel-${tab}`} tabIndex={tab === priceTab ? 0 : -1} disabled={busy || itemsBusy} variant={tab === priceTab ? 'default' : 'ghost'} onClick={() => persist({priceTab: tab})} onKeyDown={event => {
          if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key) || busy || itemsBusy) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
          persist({priceTab: tabs[next]}); event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}>{pt(tab)}</Button>)}</div>}
        {!priceTab && <p role="status">{error || a('loading')}</p>}
        {priceTab === 'general' && <form id="price-panel-general" role={hasItems ? 'tabpanel' : undefined} aria-labelledby={hasItems ? 'price-tab-general' : undefined} className="grid gap-4" onSubmit={event => {
          event.preventDefault();
          if (!priceEditable || !priceValid || pendingRef.current || (draftBase && JSON.stringify(priceValues(draft.values)) === JSON.stringify(priceValues(draftBase)))) return;
          return execute(draftBase ? {kind: 'update', id: draftBase.id, expectedVersion: draftBase.version, values: priceValues(draft.values)} : {kind: 'create', values: priceValues(draft.values)});
        }}>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          {draft.stale && <Alert variant="destructive"><AlertDescription>{t('stale')}{currentPrice && summary(currentPrice)}</AlertDescription></Alert>}
          {!priceValidated && !draft.stale && !error && <p role="status">{a('loading')}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="price-name" required>{t('name')}</Label><Input id="price-name" maxLength={150} required value={draft.values.name} readOnly={priceDisabled} onChange={event => changePrice({name: event.target.value})}/></div>
            <div className="grid gap-1.5"><Label htmlFor="price-code" required>{t('code')}</Label><Input id="price-code" maxLength={50} required value={draft.values.code} readOnly={priceDisabled} onChange={event => changePrice({code: event.target.value})}/></div>
            <Choice id="price-company" label={t('company')} required value={draft.values.company_id} disabled={priceDisabled || !!draftBase} options={draftBase ? companyOptions : companyOptions.filter(row => canAct(row.value, 'create'))} onChange={company_id => {if (canAct(company_id, 'create')) changePrice({company_id});}}/>
            <Choice id="price-direction" label={t('direction')} required value={draft.values.direction} disabled={priceDisabled || firstLocked} options={enumOptions(directions)} onChange={direction => {if (!firstLocked && directions.includes(direction as Direction)) changePrice({direction: direction as Direction});}}/>
            <Choice id="price-currency" label={t('currency')} required value={draft.values.currency_code} disabled={priceDisabled || firstLocked} options={historical(currencyOptions, draft.values.currency_code)} onChange={currency_code => {if (!firstLocked && lookups?.currencies.some(row => row.code === currency_code && row.is_enabled)) changePrice({currency_code});}}/>
            <Choice id="price-basis" label={t('basis')} required value={draft.values.price_basis} disabled={priceDisabled || firstLocked} options={enumOptions(bases)} onChange={price_basis => {if (!firstLocked && bases.includes(price_basis as PriceValues['price_basis'])) changePrice({price_basis: price_basis as PriceValues['price_basis']});}} help={
              <TooltipProvider><Tooltip disableHoverableContent>
                <TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-6 text-muted-foreground" aria-label={t('basisHelpLabel')}><Info aria-hidden="true"/></Button></TooltipTrigger>
                <TooltipContent sideOffset={4} className="pointer-events-none max-w-64 whitespace-normal text-left"><p>{t('basisHelpNet')}</p><p className="mt-1">{t('basisHelpGross')}</p></TooltipContent>
              </Tooltip></TooltipProvider>
            }/>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="price-description">{t('description')}</Label><Textarea id="price-description" value={draft.values.description ?? ''} readOnly={priceDisabled} onChange={event => changePrice({description: event.target.value})}/></div>
          {draftBase && <div>{t('status')}: {status(draftBase)}</div>}
          {priceEditable && !priceValid && (draft.values.code.trim() || draft.values.name.trim()) && <p className="text-sm text-muted-foreground">{t('invalidPrice')}</p>}
          <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" onClick={closePrice} disabled={busy}>{a('cancel')}</Button>{priceEditable && <Button type="submit" disabled={busy || !priceValid || (!!draftBase && JSON.stringify(priceValues(draft.values)) === JSON.stringify(priceValues(draftBase)))}>{a('save')}</Button>}</div>
        </form>}
        {hasItems && activeCompany && currentPrice && <div className="min-w-0" hidden={priceTab === 'general'} id={`price-panel-${priceTab === 'audit' ? 'audit' : 'items'}`} role={priceTab !== 'general' ? 'tabpanel' : undefined} aria-labelledby={priceTab !== 'general' ? `price-tab-${priceTab}` : undefined}>
          <PricingItems key={currentPrice.id} list={currentPrice} tab={priceTab ?? 'items'} company={activeCompany} session={session} tenant={tenant} storageKey={itemRecoveryKey(key, currentPrice.id)} scope={scope} onError={onError} onBusyChange={setItemsBusy}/>
        </div>}
      </div>
    </section>}
    {confirm && (!pending || busy) && <AlertDialog open onOpenChange={open => {if (!open && !locked.current) setConfirm(undefined);}}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{actionText(confirm.action)} · {confirm.row.code}</AlertDialogTitle><AlertDialogDescription>{t(`confirm_${confirm.action}`, {name: confirm.row.name})}</AlertDialogDescription></AlertDialogHeader>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      <AlertDialogFooter><AlertDialogCancel disabled={busy}>{a('cancel')}</AlertDialogCancel><Button type="button" disabled={busy || !canAct(confirm.row.company_id, confirm.action)} onClick={() => execute({kind: confirm.action, id: confirm.row.id, companyId: confirm.row.company_id, expectedVersion: confirm.row.version})}>{actionText(confirm.action)}</Button></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>}
  </div>;
}
