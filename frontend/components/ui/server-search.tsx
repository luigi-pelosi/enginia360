"use client";

import {useCallback, useEffect, useRef, useState} from 'react';
import {Check, ChevronDown, X} from 'lucide-react';
import {Popover} from 'radix-ui';
import {BusinessPartnerSearch, type PartnerSearchOptions} from '@/components/business-partner-search';
import {Button} from '@/components/ui/button';
import {Command, CommandGroup, CommandInput, CommandItem, CommandList} from '@/components/ui/command';
import {Label} from '@/components/ui/label';

type ResultPage<T> = {items: T[]; page: number; pageSize: number; total: number};
type Request = {search: string; page: number; pageSize: number; signal: AbortSignal};
type Loader<T> = (request: Request) => Promise<ResultPage<T>>;
type Result<T> = {load: Loader<T>; search: string; page: number; attempt: number; data?: ResultPage<T>};
type Group = {id: string; label: string};
type Props<T> = {
  id: string;
  label: string;
  labels: Record<'placeholder' | 'loading' | 'empty' | 'error' | 'retry' | 'previous' | 'next' | 'page' | 'of', string>;
  search: string;
  page: number;
  value?: string;
  selectedLabel?: string;
  clearLabel?: string;
  onClear?: () => void;
  disabled?: boolean;
  required?: boolean;
  showRequiredIndicator?: boolean;
  lookupEnabled?: boolean;
  maxLength?: number;
  minSearchLength?: number;
  compact?: boolean;
  suggestion?: T;
  advanced?: PartnerSearchOptions<T>;
  /** Keep stable until the server scope or source changes. */
  load: Loader<T>;
  getId: (item: T) => string;
  getLabel: (item: T) => string;
  getGroup?: (item: T) => Group | undefined;
  isDisabled?: (item: T) => boolean;
  onSearchChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onSelect: (item: T) => void;
};

const pageSize = 25;

export function ServerSearch<T>({id, label, labels, search, page, value, selectedLabel, clearLabel, onClear, disabled, required, showRequiredIndicator = true, lookupEnabled = true, maxLength = 150, minSearchLength = 2, compact, suggestion, advanced, load, getId, getLabel, getGroup, isDisabled, onSearchChange, onPageChange, onSelect}: Props<T>) {
  const [result, setResult] = useState<Result<T>>();
  const [attempt, setAttempt] = useState(0);
  const [inputId, setInputId] = useState<string>();
  const [editing, setEditing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  // cmdk assigns its own input ID to link the combobox and listbox.
  const linkLabel = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input;
    if (input) setInputId(input.id);
  }, []);
  const term = search.trim();
  const enabled = editing && lookupEnabled && !disabled;
  const activeLookup = enabled && term.length >= minSearchLength;
  const active = enabled && (activeLookup || suggestion !== undefined);
  const current = activeLookup && result?.load === load && result.search === term && result.page === page && result.attempt === attempt ? result : undefined;
  const loading = activeLookup && !current;
  const data = current?.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 0;

  useEffect(() => {
    setResult(undefined);
    if (!activeLookup) return;
    const controller = new AbortController();
    const key = {load, search: term, page, attempt};
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const data = await load({search: term, page, pageSize, signal: controller.signal});
          if (!controller.signal.aborted) setResult({...key, data});
        } catch {
          if (!controller.signal.aborted) setResult(key);
        }
      })();
    }, 180);
    return () => {clearTimeout(timer); controller.abort();};
  }, [activeLookup, term, page, attempt, load]);

  function goToPage(next: number) {
    inputRef.current?.focus();
    onPageChange(next);
  }

  const showSelection = !!value && (!editing || disabled);
  const canClear = !!value && !required && !!onClear;
  const options = suggestion === undefined ? data?.items : [suggestion, ...(data?.items ?? [])];
  const sections: {key: string; group?: Group; items: T[]}[] = [];
  const groups = new Map<string, T[]>();
  for (const item of options ?? []) {
    const group = getGroup?.(item);
    const existing = group && groups.get(group.id);
    if (existing) {existing.push(item); continue;}
    const items = [item];
    if (group) groups.set(group.id, items);
    sections.push({key:group ? `group:${group.id}` : `item:${getId(item)}`, group, items});
  }
  const renderItem = (item: T) => {
    const itemId = getId(item);
    const unavailable = isDisabled?.(item);
    return <CommandItem key={itemId} value={itemId} disabled={unavailable} onMouseDown={event => event.preventDefault()} onSelect={() => {if (!unavailable) {onSelect(item); setEditing(false);}}}>
      <span className="min-w-0 break-words">{getLabel(item)}</span>{value === itemId && <Check aria-hidden="true" className="ml-auto size-4 shrink-0"/>}
    </CommandItem>;
  };
  return <div id={id} className={compact ? 'grid min-w-0 [&_[data-slot=command-input-wrapper]]:h-7 [&_[data-slot=command-input-wrapper]]:px-2 [&_[data-slot=command-input-wrapper]]:shadow-none' : 'grid min-w-0 gap-1.5'}>
    <Label className={compact ? 'sr-only' : undefined} htmlFor={inputId} required={required && showRequiredIndicator}>{label}</Label>
    {/* cmdk chiama preventDefault dopo il nostro handler per confermare l'opzione attiva. */}
    <Command label={label} shouldFilter={false} vimBindings={false} loop className="overflow-visible bg-transparent" onKeyDown={stopEnter}>
      <Popover.Root open={active} onOpenChange={open => {if (!open) setEditing(false);}}>
      <Popover.Anchor ref={anchor} onBlur={event => {
        if (!active && !event.currentTarget.contains(event.relatedTarget)) setEditing(false);
      }}>
      <CommandInput ref={linkLabel} value={showSelection ? selectedLabel ?? '' : search} onValueChange={text => {setEditing(true); onSearchChange(text);}}
        onFocus={event => {if (showSelection) event.currentTarget.select(); else setEditing(true);}}
        onKeyDown={event => {
          if (event.key === 'Escape' && editing) {event.preventDefault(); event.stopPropagation(); setEditing(false);}
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setEditing(true);
        }} disabled={disabled} placeholder={labels.placeholder} maxLength={maxLength} aria-required={required} expanded={active}
        trailing={<>{canClear ? <button type="button" aria-label={clearLabel} title={clearLabel} disabled={disabled}
          className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onKeyDown={event => {if (event.key === 'Enter') event.stopPropagation();}} onClick={() => {
            onClear?.(); onSearchChange(''); inputRef.current?.focus(); setEditing(false);
          }}><X aria-hidden="true" className="size-4"/></button> : <ChevronDown aria-hidden="true" className="size-4 shrink-0 opacity-50"/>}
          {advanced && <BusinessPartnerSearch {...advanced} disabled={disabled || !lookupEnabled} getId={getId} getLabel={getLabel}
            isDisabled={isDisabled} onOpen={() => setEditing(false)} onSelect={onSelect}/>}
        </>}/>
      </Popover.Anchor>
      {active && <Popover.Portal><Popover.Content role="presentation" sideOffset={4}
        className="z-50 flex max-h-[var(--radix-popover-content-available-height)] w-[var(--radix-popover-trigger-width)] min-w-0 flex-col overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => {if (event.target instanceof Node && anchor.current?.contains(event.target)) event.preventDefault();}}>
      <CommandList label={label} aria-busy={loading}>
        {sections.map(({key,group,items}) => group ?
          <CommandGroup key={key} value={group.id} heading={group.label}>{items.map(renderItem)}</CommandGroup> : renderItem(items[0]))}
      </CommandList>
      {loading && <p role="status" className="px-2 py-1 text-sm text-muted-foreground">{labels.loading}</p>}
      {current && !data && <div className="flex flex-wrap items-center gap-2 p-1"><p role="alert" className="text-sm text-destructive">{labels.error}</p><Button type="button" variant="outline" size="sm" onKeyDown={stopEnter} onClick={() => {inputRef.current?.focus(); setAttempt(n => n + 1);}}>{labels.retry}</Button></div>}
      {data && !options?.length && <p role="status" className="px-2 py-1 text-sm text-muted-foreground">{labels.empty}</p>}
      {data && (pages > 1 || page > 1) && <div className="flex flex-wrap items-center justify-between gap-2 border-t p-1 text-sm"><span>{labels.page} {data.page} {labels.of} {pages}</span><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" disabled={page <= 1} onKeyDown={stopEnter} onClick={() => goToPage(Math.min(page - 1, pages))}>{labels.previous}</Button><Button type="button" variant="outline" size="sm" disabled={page >= pages} onKeyDown={stopEnter} onClick={() => goToPage(page + 1)}>{labels.next}</Button></div></div>}
      </Popover.Content></Popover.Portal>}
      </Popover.Root>
    </Command>
  </div>;
}

function stopEnter(event: {key: string; stopPropagation: () => void}) {
  if (event.key === 'Enter') event.stopPropagation();
}
