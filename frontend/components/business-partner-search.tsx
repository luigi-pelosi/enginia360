"use client";

import {useCallback, useEffect, useId, useRef, useState} from 'react';
import {Check, Eraser, SlidersHorizontal} from 'lucide-react';
import {useTranslations} from 'next-intl';
import {AddressAutocomplete, type AddressSuggestion} from '@/components/address-autocomplete';
import {SiteCountrySelect} from '@/components/site-country-select';
import {Button} from '@/components/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {ScrollArea} from '@/components/ui/scroll-area';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {partnerSearchParams, type PartnerSearchCriteria, type PartnerSearchOptions} from '@/lib/business-partner-search';

export {partnerSearchParams, type PartnerSearchCriteria, type PartnerSearchOptions} from '@/lib/business-partner-search';

type Props<T> = PartnerSearchOptions<T> & {
  getId: (row: T) => string;
  getLabel: (row: T) => string;
  isDisabled?: (row: T) => boolean;
  onSelect: (row: T) => void;
  onOpen?: () => void;
  disabled?: boolean;
};
type Query<T> = {load: PartnerSearchOptions<T>['load']; profile: Props<T>['profile']; context?: string; criteria: PartnerSearchCriteria; page: number};
type Result<T> = {query: Query<T>; data?: Awaited<ReturnType<PartnerSearchOptions<T>['load']>>};

const pageSize = 25;
const identityFields = [
  {key: 'code', param: 'bpCode', label: 'code', maxLength: 100},
  {key: 'name', param: 'bpName', label: 'displayName', maxLength: 500},
  {key: 'taxId', param: 'bpTaxId', label: 'taxIdentifier', maxLength: 100},
] as const;
const geographyFields = [
  {key: 'country', param: 'bpCountry', label: 'country'},
  {key: 'postalCode', param: 'bpPostalCode', label: 'postal_code', maxLength: 30},
  {key: 'city', param: 'bpCity', label: 'city', maxLength: 200},
] as const;
const taxCountryField = {key: 'taxCountry', param: 'bpTaxCountry', label: 'country'} as const;
const taxTypes = ['VAT', 'FISCAL_CODE', 'FOREIGN_TAX_ID'] as const;

function stopPickerKeys(event: {key: string; stopPropagation: () => void}) {
  if (['Enter', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) event.stopPropagation();
}

export function BusinessPartnerSearch<T>({load, profile = 'identity', context, scope, geographyResource = 'business-partner-search', getId, getLabel, isDisabled, onSelect, onOpen, disabled}: Props<T>) {
  const t = useTranslations('businessPartners');
  const a = useTranslations('app');
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PartnerSearchCriteria>({});
  const [query, setQuery] = useState<Query<T>>();
  const [result, setResult] = useState<Result<T>>();
  const selecting = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const show = open && !disabled;
  const activeQuery = show && query?.load === load && query.profile === profile && query.context === context ? query : undefined;
  const current = activeQuery && result?.query === activeQuery ? result : undefined;
  const loading = !!activeQuery && !current;
  const data = current?.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const title = t('advancedSearch.title');
  const geographyScope = useCallback((path: string) => scope!(`${path}${path.includes('?') ? '&' : '?'}resource=${geographyResource}`), [scope, geographyResource]);
  const fields = profile === 'geography' ? [...identityFields, ...geographyFields] : profile === 'fiscal' ? [...identityFields, taxCountryField] : identityFields;
  const params = partnerSearchParams(Object.fromEntries(
    Object.entries(draft).filter(([key]) => fields.some(field => field.param === key) || (profile === 'fiscal' && key === 'bpTaxType'))
  ));

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (query && !activeQuery) {
      setQuery(undefined);
      setResult(undefined);
    }
  }, [activeQuery, query]);

  useEffect(() => {
    if (!activeQuery) return;
    const controller = new AbortController();
    const {load, criteria, page} = activeQuery;
    void (async () => {
      try {
        const data = await load({criteria, page, pageSize, signal: controller.signal});
        if (!controller.signal.aborted) setResult({query: activeQuery, data});
      } catch {
        if (!controller.signal.aborted) setResult({query: activeQuery});
      }
    })();
    return () => controller.abort();
  }, [activeQuery]);

  function changeOpen(next: boolean) {
    if (next) {
      if (disabled) return;
      selecting.current = false;
      setDraft({});
      setQuery(undefined);
      setResult(undefined);
      onOpen?.();
    }
    setOpen(next);
  }

  function editCriteria(changes: PartnerSearchCriteria) {
    setDraft(current => ({...current, ...changes}));
    setQuery(undefined);
    setResult(undefined);
  }
  function setField(key: keyof PartnerSearchCriteria, value: string) {
    editCriteria({[key]: value});
  }
  function selectCity(item: AddressSuggestion) {
    if (item.city) editCriteria({bpCity: item.city, ...(item.countryCode ? {bpCountry: item.countryCode} : {})});
  }

  function choose(row: T) {
    if (!show || selecting.current || isDisabled?.(row)) return;
    selecting.current = true;
    changeOpen(false);
    onSelect(row);
  }

  return <Dialog open={show} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button ref={trigger} type="button" size="icon-xs" variant="ghost" title={title} aria-label={title} disabled={disabled} onKeyDown={stopPickerKeys}>
        <SlidersHorizontal aria-hidden="true"/>
      </Button>
    </DialogTrigger>
    <DialogContent className="flex max-h-[calc(100dvh-2rem)] min-w-0 flex-col overflow-hidden sm:max-w-2xl"
      onKeyDown={stopPickerKeys}
      onOpenAutoFocus={event => {
        event.preventDefault();
        firstField.current?.focus();
      }}
      onCloseAutoFocus={event => {
        if (!selecting.current) return;
        // Restore a keyboard focus target only if no other dialog took focus.
        event.preventDefault();
        const button = trigger.current;
        if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
      }}>
      <DialogHeader className="shrink-0 pr-6 text-left">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className={context ? undefined : 'sr-only'}>{context || t('advancedSearch.description')}</DialogDescription>
      </DialogHeader>
      <ScrollArea className="flex min-h-0 min-w-0 flex-col overflow-hidden" viewportClassName="min-h-0 [&>div]:!block">
        <div className="grid min-w-0 gap-4 p-1">
          <form className="grid min-w-0 gap-3" onSubmit={event => {
            event.preventDefault();
            event.stopPropagation();
            if (show && Object.keys(params).length) setQuery({load, profile, context, criteria: params, page: 1});
          }}>
            <div className="grid grid-cols-2 items-stretch gap-3 sm:grid-cols-3 [&_input[data-slot=input]]:block [&_input[data-slot=input]]:transition-none [&_input[data-slot=input]]:focus-visible:ring-0 [&_input[data-slot=input]]:focus-visible:inset-ring-2 [&_input[data-slot=input]]:focus-visible:inset-ring-ring [&_[data-slot=select-trigger]]:focus-visible:ring-0 [&_[data-slot=select-trigger]]:focus-visible:inset-ring-2 [&_[data-slot=select-trigger]]:focus-visible:inset-ring-ring">
              {fields.map(field => {
                const fieldId = `${id}-${field.key}`;
                const country = field.param === 'bpCountry' || field.param === 'bpTaxCountry';
                return <div key={field.key} className="grid min-w-0 grid-rows-[1fr_auto] gap-1.5">
                  <Label htmlFor={fieldId}>{t(field.label)}</Label>
                  {/* Un eventuale adornamento del browser non deve diventare una riga della griglia. */}
                  <div className="relative h-9 min-w-0" data-partner-geography={country || field.key === 'city' ? field.key : undefined}>
                    {country ? <SiteCountrySelect id={fieldId} value={draft[field.param] ?? ''} scope={geographyScope} disabled={!show} required={false}
                      onChange={value => setField(field.param, value)}/>
                    : field.key === 'city' ? <AddressAutocomplete id={fieldId} field="city" value={draft.bpCity ?? ''} context={{country_code: draft.bpCountry}} scope={geographyScope}
                      disabled={!show} required={false} onChange={value => setField('bpCity', value)} onSelect={selectCity}/>
                    : 'maxLength' in field ? <Input id={fieldId} ref={field.key === 'code' ? firstField : undefined} type="text" data-partner-search-field={field.key}
                      value={draft[field.param] ?? ''} maxLength={field.maxLength} autoComplete="off" onChange={event => setField(field.param, event.target.value)}/> : null}
                  </div>
                </div>;
              })}
              {profile === 'fiscal' && <div className="grid min-w-0 grid-rows-[1fr_auto] gap-1.5">
                <Label htmlFor={`${id}-taxType`}>{t('identifierType')}</Label>
                <div className="relative h-9 min-w-0">
                  <Select value={draft.bpTaxType || '__none__'} onValueChange={value => setField('bpTaxType', value === '__none__' ? '' : value)}>
                    <SelectTrigger id={`${id}-taxType`} data-partner-search-field="taxType" className="w-full"><SelectValue/></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">{a('all')}</SelectItem>
                      {taxTypes.map(type => <SelectItem key={type} value={type}>{t(type)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" size="icon" aria-label={t('advancedSearch.reset')} title={t('advancedSearch.reset')} onClick={() => {
                setDraft({});
                setQuery(undefined);
                setResult(undefined);
                firstField.current?.focus();
              }}><Eraser aria-hidden="true"/></Button>
              <Button type="submit" disabled={!Object.keys(params).length}>{a('search')}</Button>
            </div>
          </form>
          {!activeQuery && <p className="text-sm text-muted-foreground">{t('advancedSearch.description')}</p>}
          {loading && <p role="status" className="text-sm text-muted-foreground">{a('loading')}</p>}
          {current && !data && <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-destructive">{t('advancedSearch.error')}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => setQuery({...current.query})}>{t('advancedSearch.retry')}</Button>
          </div>}
          {data && (data.items.length ? <Table aria-label={t('advancedSearch.results')}>
            <TableHeader><TableRow><TableHead>{t('displayName')}</TableHead><TableHead kind="actions" className="w-16">{a('actions')}</TableHead></TableRow></TableHeader>
            <TableBody>{data.items.map(row => {
              const label = getLabel(row);
              const selectLabel = t('advancedSearch.select', {label});
              return <TableRow key={getId(row)}>
                <TableCell className="whitespace-normal [overflow-wrap:anywhere]">{label}</TableCell>
                <TableCell kind="actions"><Button type="button" variant="outline" size="icon-sm" aria-label={selectLabel} title={selectLabel} disabled={isDisabled?.(row)} onClick={() => choose(row)}>
                  <Check aria-hidden="true"/>
                </Button></TableCell>
              </TableRow>;
            })}</TableBody>
          </Table> : <p role="status" className="text-sm text-muted-foreground">{a('empty')}</p>)}
          {current && data && (pages > 1 || data.page > 1) && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>{t('advancedSearch.page', {page: data.page, pages})}</span>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setQuery({...current.query, page: Math.min(data.page - 1, pages)})}>{a('previous')}</Button>
              <Button type="button" variant="outline" size="sm" disabled={data.page >= pages} onClick={() => setQuery({...current.query, page: data.page + 1})}>{a('next')}</Button>
            </div>
          </div>}
        </div>
      </ScrollArea>
    </DialogContent>
  </Dialog>;
}
