"use client";

import {useCallback, useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {useTranslations} from 'next-intl';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {ServerSearch} from '@/components/ui/server-search';
import {api, ApiError} from '@/lib/api';
import {partnerSearchParams, type PartnerSearchOptions} from '@/lib/business-partner-search';
import {commercialCodeMaxLength} from '@/lib/catalog-items';
import {readPricing, savePricing, type Page} from '@/lib/pricing';
import {parameters, referenceLabel, type Reference} from '@/lib/pricing-policy';

export type Scope = (path: string) => string;
export type Command = {path: string; method: 'POST' | 'PUT' | 'DELETE'; body?: object; read?: string; verify?: (value: unknown, accepted: unknown) => boolean | Promise<boolean>};
export function useRecovery<T extends object>(key: string, defaults: T) {
  const [state, setState] = useState<T>(() => readPricing(key) ?? defaults);
  const current = useRef(state);
  function patch(change: Partial<T>) {
    const next = {...current.current, ...change};
    current.current = next;
    savePricing(key, next);
    setState(next);
  }
  return [state, patch] as const;
}

export function useRead<T>(scope: Scope, path: string | undefined, revision: number, debounce = false) {
  const [result, setResult] = useState<{path: string; scope: Scope; revision: number; data?: T; error?: unknown}>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const read = () => api<T>(scope(path), 'GET', undefined, {signal: controller.signal}).then(data => {
      if (!controller.signal.aborted) setResult({path, scope, revision, data});
    }, error => {if (!controller.signal.aborted) setResult({path, scope, revision, error});});
    const timer = debounce ? setTimeout(read, 180) : undefined;
    if (timer === undefined) void read();
    return () => {clearTimeout(timer); controller.abort();};
  }, [path, scope, revision, debounce]);
  return path && result?.path === path && result.scope === scope && result.revision === revision ? result : undefined;
}

const active = new Set<string>();
export function useCommand(scope: Scope, key: string, onError: (error: unknown) => string) {
  const t = useTranslations('pricing'), p = useTranslations('pricingPolicy');
  const [pending, setPending] = useState(() => !!readPricing(key));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const alive = useRef(true);
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  function clear() {setError(''); setStale(false);}
  async function execute(command: Command, ready: () => Promise<boolean>, done: () => void) {
    if (active.has(key) || readPricing(key) || stale) return;
    active.add(key); setBusy(true); clear();
    let sent = false, accepted = false;
    try {
      if (!await ready()) throw new ApiError('forbidden', 403);
      if (!alive.current) return;
      const {path, method, body, read, verify} = command;
      if (!savePricing(key, {path, method, body, read})) {setError(t('storageUnavailable')); return;}
      sent = true; setPending(true);
      const result = await api<{id?: string} | undefined>(scope(path), method, body);
      accepted = true;
      const get = read ?? (result?.id ? `${path}/${encodeURIComponent(result.id)}` : undefined);
      if (!get) throw new Error('Missing authoritative readback');
      savePricing(key, {path, method, body, read: get});
      const observed = await api(scope(get));
      if (verify && !await verify(observed, result)) throw new Error('Unconfirmed Pricing write');
      if (savePricing(key, undefined) && alive.current) {setPending(false); done();}
    } catch (reason) {
      if (!sent || !accepted && reason instanceof ApiError && reason.status >= 400 && reason.status < 500 && reason.status !== 408) {
        if (sent && savePricing(key, undefined) && alive.current) setPending(false);
        if (alive.current) {
          const outdated = reason instanceof ApiError && reason.code === 'stale_version';
          setStale(outdated);
          const field = reason instanceof ApiError && reason.field && p.has(reason.field) ? p(reason.field) : p('object');
          setError(outdated ? t('stale') : reason instanceof ApiError && p.has(reason.code) ? p(reason.code, {field}) : reason instanceof ApiError && t.has(reason.code) ? t(reason.code) : onError(reason));
        }
      } else if (alive.current && reason instanceof ApiError && reason.status === 401) onError(reason);
    } finally {active.delete(key); if (alive.current) setBusy(false);}
  }
  function acknowledge(done: () => void) {
    if (busy || !reviewed || !savePricing(key, undefined)) return;
    setPending(false); setReviewed(false); clear(); done();
  }
  async function review(refresh: () => void) {
    const marker = readPricing<{read?: string; path: string}>(key);
    if (busy || !marker || active.has(key)) return;
    active.add(key); setBusy(true); setError(''); setReviewed(false);
    try {
      await api(scope(marker.read ?? marker.path));
      if (alive.current) {refresh(); setReviewed(true);}
    } catch (reason) {if (alive.current) setError(onError(reason));}
    finally {active.delete(key); if (alive.current) setBusy(false);}
  }
  return {execute, pending, busy, error, stale, clear, pendingMessage: t('uncertain'), reviewed, review, acknowledge};
}

export function PendingReview({write, refresh, done}: {write: ReturnType<typeof useCommand>; refresh: () => void; done: () => void}) {
  const t = useTranslations('pricing'), p = useTranslations('pricingPolicy');
  if (!write.pending || write.busy) return null;
  return <div className="grid gap-2"><Button type="button" variant="outline" className="justify-self-start" onClick={() => {void write.review(refresh);}}>{t('review')}</Button>{write.reviewed && <><p>{p('reviewUnsupported')}</p><Button type="button" variant="outline" className="justify-self-start" onClick={() => write.acknowledge(done)}>{p('reviewed')}</Button></>}</div>;
}

export function Field({label, value, onChange, required, disabled, type, maxLength, inputMode}: {label: string; value: string; onChange: (value: string) => void; required?: boolean; disabled?: boolean; type?: string; maxLength?: number; inputMode?: 'decimal' | 'numeric'}) {
  const id = useId();
  return <div className="grid min-w-0 gap-1.5"><Label htmlFor={id} required={required}>{label}</Label><Input id={id} value={value} onChange={e => onChange(e.target.value)} required={required} readOnly={disabled} type={type} maxLength={maxLength} inputMode={inputMode} className={inputMode ? 'text-right' : undefined}/></div>;
}
export function Choice({label, value, options, onChange, required, disabled}: {label: string; value: string; options: {id: string; label: string}[]; onChange: (id: string) => void; required?: boolean; disabled?: boolean}) {
  const id = useId();
  return <div className="grid min-w-0 gap-1.5"><Label htmlFor={id} required={required}>{label}</Label><Select value={value} onValueChange={onChange} required={required} disabled={disabled}><SelectTrigger id={id} className="w-full"><SelectValue placeholder="—"/></SelectTrigger><SelectContent>{options.map(option => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}</SelectContent></Select></div>;
}
export function RemoteChoice({label, path, scope, value, selectedLabel, onChange, disabled, required, isDisabled, advancedPartnerSearch}: {label: string; path: string; scope: Scope; value?: string | null; selectedLabel?: string; onChange: (row: Reference | null) => void; disabled?: boolean; required?: boolean; isDisabled?: (row: Reference) => boolean; advancedPartnerSearch?: boolean}) {
  const t = useTranslations('pricingPolicy'), a = useTranslations('app'), id = useId();
  const [query, setQuery] = useState({search: '', page: 1});
  const loadPage = useCallback((filters: Record<string, string | number>, signal: AbortSignal) => api<Page<Reference>>(scope(`${path}${path.includes('?') ? '&' : '?'}${parameters(filters)}`), 'GET', undefined, {signal}), [path, scope]);
  const load = useCallback(({search, page, pageSize, signal}: {search: string; page: number; pageSize: number; signal: AbortSignal}) => loadPage({search, page, pageSize}, signal), [loadPage]);
  const loadAdvanced = useCallback<PartnerSearchOptions<Reference>['load']>(({criteria, page, pageSize, signal}) => loadPage({...partnerSearchParams(criteria), page, pageSize}, signal), [loadPage]);
  return <ServerSearch id={id} label={label} disabled={disabled} labels={{placeholder: a('search'), loading: a('loading'), empty: a('empty'), error: t('lookupError'), retry: a('refresh'), previous: a('previous'), next: a('next'), page: a('page'), of: a('of')}}
    {...query} value={value ?? undefined} selectedLabel={selectedLabel || t('selectedReference')} clearLabel={t('clear')} onClear={required || disabled ? undefined : () => onChange(null)}
    advanced={advancedPartnerSearch && !disabled ? {profile: 'identity', load: loadAdvanced} : undefined}
    load={load} getId={row => row.id} getLabel={referenceLabel} required={required} isDisabled={isDisabled} onSearchChange={search => setQuery({search, page: 1})} onPageChange={page => setQuery(q => ({...q, page}))} onSelect={row => {onChange(row); setQuery({search: '', page: 1});}}/>;
}
export function CommercialCodeChoice({label, path, scope, value, onChange, readOnly}: {label: string; path?: string; scope: Scope; value: string; onChange: (value: string) => void; readOnly: boolean}) {
  const t = useTranslations('pricingPolicy'), a = useTranslations('app'), id = useId();
  const [query, setQuery] = useState<{text: string; page: number}>();
  const load = useCallback(({search, page, pageSize, signal}: {search: string; page: number; pageSize: number; signal: AbortSignal}) => {
    if (!path) throw new Error('Missing commercial code lookup scope');
    return api<Page<Reference>>(scope(`${path}&${parameters({search, page, pageSize})}`), 'GET', undefined, {signal});
  }, [path, scope]);
  if (!path || readOnly) return <Field label={label} value={value} onChange={onChange} disabled={readOnly} maxLength={commercialCodeMaxLength}/>;
  return <ServerSearch id={id} label={label} labels={{placeholder: t('commercialCodePlaceholder'), loading: a('loading'), empty: t('commercialCodeNoSuggestions'), error: t('commercialCodeSearchError'), retry: a('refresh'), previous: a('previous'), next: a('next'), page: a('page'), of: a('of')}} search={value} page={query?.page ?? 1} maxLength={commercialCodeMaxLength} lookupEnabled={!!query && query.text === value} load={load} getId={row => row.id} getLabel={row => row.code ?? row.name} onSearchChange={text => {onChange(text); setQuery({text, page: 1});}} onPageChange={page => setQuery({text: value, page})} onSelect={row => {onChange(row.code ?? row.name); setQuery(undefined);}}/>;
}
export function Paging<T>({data, onPage}: {data: Page<T> | undefined; onPage: (page: number) => void}) {
  const a = useTranslations('app');
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  if (!data || pages < 2 && data.page < 2) return null;
  return <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span>{a('page')} {data.page} {a('of')} {pages}</span><div className="flex gap-2"><Button type="button" variant="outline" disabled={data.page <= 1} onClick={() => onPage(Math.min(data.page - 1, pages))}>{a('previous')}</Button><Button type="button" variant="outline" disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}>{a('next')}</Button></div></div>;
}
export function EditorDialog({title, description, close, busy, onSubmit, submit, children}: {title: string; description?: string; close: () => void; busy: boolean; onSubmit?: () => unknown; submit?: string; children: ReactNode}) {
  const a = useTranslations('app');
  return <Dialog open onOpenChange={open => {if (!open && !busy) close();}}><DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl" showCloseButton={!busy}><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription className={description ? undefined : 'sr-only'}>{description || title}</DialogDescription></DialogHeader><form className="grid min-w-0 gap-4" onSubmit={e => {e.preventDefault(); e.stopPropagation(); if (!busy) void onSubmit?.();}}>{children}<DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>{onSubmit ? a('cancel') : a('close')}</Button>{onSubmit && <Button type="submit" disabled={busy}>{submit || a('save')}</Button>}</DialogFooter></form></DialogContent></Dialog>;
}
