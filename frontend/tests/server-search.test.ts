import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {createTranslator} from 'next-intl';
import {find} from './workspace-harness.ts';

const source = new URL('../components/ui/server-search.tsx', import.meta.url);
const advancedSource = new URL('../components/business-partner-search.tsx', import.meta.url);
const criteriaSource = new URL('../lib/business-partner-search.ts', import.meta.url);

function renderHarness(locale = 'en') {
  const slots: any[] = [];
  let cursor = 0;
  const timers = new Set<() => void>();
  const react = {
    useState(initial: unknown) {const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], (value: unknown) => {slots[index] = typeof value === 'function' ? value(slots[index]) : value;}];},
    useCallback<T>(fn: T) {const index = cursor++; return slots[index] ??= fn;},
    useRef(current: unknown) {return slots[cursor++] ??= {current};},
    useId() {return 'test-fields';},
    useEffect(effect: () => void, deps: unknown[]) {const index = cursor++, prior = slots[index]; if (!prior || deps.some((value, i) => !Object.is(value, prior.deps[i]))) {prior?.cleanup?.(); slots[index] = {deps, cleanup: effect()};}},
  };
  const nativeRequire = createRequire(import.meta.url);
  const primitives = new Proxy({}, {get: (_, name) => Object.defineProperty(() => null, 'name', {value: name})});
  const messages = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'));
  function load(file: URL): any {
    const {outputText} = ts.transpileModule(readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX}});
    const module = {exports: {}};
    runInNewContext(outputText, {module, exports: module.exports, AbortController, require(name: string) {
      if (name === 'react') return react;
      if (name === 'next-intl') return {useTranslations: (namespace: string) => createTranslator({locale, messages, namespace})};
      if (name === '@/lib/business-partner-search') return load(criteriaSource);
      if (['@/components/business-partner-search', '@/components/address-autocomplete', '@/components/site-country-select'].includes(name) || name.startsWith('@/components/ui/')) return primitives;
      return nativeRequire(name);
    }, setTimeout(fn: () => void) {timers.add(fn); return fn;}, clearTimeout(fn: () => void) {timers.delete(fn);}});
    return module.exports;
  }
  return {load, render: (component: (props: any) => any, props: any) => {cursor = 0; return component(props);}, tick: () => {for (const fn of timers) {timers.delete(fn); fn();}}};
}

const node = (tree: any, name: string) => find(tree, el => el.type?.name === name);
const button = (tree: any, label: string) => find(tree, el => el.type?.name === 'Button' && (el.props.children === label || el.props['aria-label'] === label));
const flush = () => new Promise(setImmediate);

test('server search debounces, cancels obsolete pages and presents server matches without filtering or auto-committing', async () => {
  assert.ok(existsSync(source), 'Reusable server search control is not implemented');
  const h = renderHarness();
  const {ServerSearch} = h.load(source);
  type Row = {id: string; label: string; group?: string};
  type Page = {items: Row[]; page: number; pageSize: number; total: number};
  const requests: {search: string; page: number; pageSize: number; signal: AbortSignal; resolve: (value: Page) => void; reject: () => void}[] = [];
  const selections: Row[] = [];
  let selected: Row | undefined = {id: 'existing', label: 'Existing reference'};
  let search = '', page = 1, disabled = false;
  const load = ({search, page, pageSize, signal}: {search: string; page: number; pageSize: number; signal: AbortSignal}) => new Promise<Page>((resolve, reject) => requests.push({search, page, pageSize, signal, resolve, reject: () => reject(new Error('offline'))}));
  const render = (getGroup?: (row:Row) => {id:string;label:string}|undefined, advanced?: object) => h.render(ServerSearch, {id: 'sample', label: 'Item', search, page, disabled, load, value: selected?.id, selectedLabel: selected?.label, onSearchChange(value: string) {search = value; page = 1;}, onPageChange(value: number) {page = value;}, onSelect(item: Row) {selections.push(item); selected = item; search = ''; page = 1;}, getId: (row: Row) => row.id, getLabel: (row: Row) => row.label, getGroup, advanced, labels: {placeholder: 'Search', loading: 'Loading', empty: 'Empty', error: 'Unavailable', retry: 'Retry', previous: 'Previous', next: 'Next', page: 'Page', of: 'of'}});
  const {tick} = h;
  const input = () => node(render(), 'CommandInput');
  assert.equal(node(render(), 'Command').props.shouldFilter, false);
  assert.equal(input().props.value, 'Existing reference', 'A recovered selection must appear inside the search input');
  tick(); assert.equal(requests.length, 0);
  input().props.onValueChange('x'); render(); tick(); assert.equal(requests.length, 0);
  input().props.onValueChange('old'); render(); tick();
  input().props.onValueChange('  ALT-987  '); render();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests.length, 1);
  tick();
  assert.deepEqual([requests[1].search, requests[1].page, requests[1].pageSize], ['ALT-987', 1, 25]);
  const match = {id: 'match', label: 'Hydraulic oil'};
  requests[1].resolve({items: [match], page: 1, pageSize: 25, total: 30});
  await new Promise(setImmediate);
  requests[0].resolve({items: [{id: 'stale', label: 'Stale'}], page: 1, pageSize: 25, total: 1});
  await new Promise(setImmediate);
  const tree = render(), option = node(tree, 'CommandItem');
  assert.equal(option.props.value, match.id);
  assert.deepEqual(selections, []);
  button(tree, 'Next').props.onClick();
  assert.equal(node(render(), 'CommandItem'), undefined);
  tick(); assert.equal(requests[2].page, 2);
  requests[2].reject(); await new Promise(setImmediate);
  const failed = render();
  assert.ok(find(failed, el => el.props?.role === 'alert' && el.props.children === 'Unavailable'));
  button(failed, 'Retry').props.onClick(); render(); tick(); assert.equal(requests[3].page, 2);
  disabled = true; render(); tick();
  assert.equal(requests[3].signal.aborted, true);
  assert.equal(requests.length, 4);
  disabled = false;
  input().props.onValueChange('ALT-987'); render(); tick();
  requests[4].resolve({items: [match], page: 1, pageSize: 25, total: 1});
  await new Promise(setImmediate);
  node(render(), 'CommandItem').props.onSelect();
  assert.deepEqual(selections, [match]);
  assert.equal(input().props.value, 'Hydraulic oil', 'The selected result replaces the search text in the field');
  assert.equal(node(render(), 'CommandItem'), undefined);

  input().props.onValueChange('grouped'); render(); tick();
  const first = {id:'address-a', label:'First address', group:'Partner A'};
  const second = {id:'address-b', label:'Second address', group:'Partner A'};
  const ungrouped = {id:'partner-b', label:'Partner B'};
  requests[5].resolve({items:[first,second,ungrouped],page:1,pageSize:25,total:3});
  await new Promise(setImmediate);
  const grouped = render(row => row.group ? {id:row.group,label:row.group} : undefined);
  const group = node(grouped,'CommandGroup');
  assert.equal(group?.props.heading, 'Partner A');
  assert.deepEqual(Array.from(group.props.children, (item:any)=>item.props.value), ['address-a','address-b']);
  assert.ok(find(grouped,el=>el.props?.value === 'partner-b'));

  assert.equal(node(input().props.trailing, 'BusinessPartnerSearch'), undefined);
  const advancedLoad = () => {throw new Error('Opening must not request advanced results');};
  input().props.onValueChange('pending'); render(); tick();
  const trigger = node(node(render(undefined, {load: advancedLoad, profile: 'geography'}), 'CommandInput').props.trailing, 'BusinessPartnerSearch');
  assert.ok(trigger, 'ServerSearch exposes an opt-in advanced search affordance');
  assert.equal(trigger.props.load, advancedLoad);
  assert.equal(trigger.props.profile, 'geography');
  assert.equal(trigger.props.search, undefined, 'Free text is not silently treated as a name criterion');
  trigger.props.onOpen();
  assert.equal(input().props.expanded, false);
  assert.equal(requests[6].signal.aborted, true);
  assert.deepEqual(selections, [match]);
  trigger.props.onSelect(first);
  assert.deepEqual(selections, [match, first]);
  disabled = true;
  assert.equal(node(node(render(undefined, {load: advancedLoad}), 'CommandInput').props.trailing, 'BusinessPartnerSearch').props.disabled, true);
});

test('advanced partner searches apply only normalized criteria and accept only explicit selectable results', async () => {
  assert.ok(existsSync(advancedSource), 'Reusable advanced Business Partner dialog is not implemented');
  const h = renderHarness('it');
  const {BusinessPartnerSearch} = h.load(advancedSource);
  const {partnerSearchParams} = h.load(criteriaSource);
  const requests: any[] = [], selected: any[] = [];
  let opened = 0;
  const props = {profile: 'geography', context: 'Cliente', scope: (path: string) => path, getId: (row: any) => row.id, getLabel: (row: any) => row.label,
    isDisabled: (row: any) => row.blocked, onOpen: () => {opened++;}, onSelect: (row: any) => selected.push(row),
    load: (request: any) => new Promise((resolve, reject) => requests.push({...request, resolve, reject}))};
  const render = (extra = {}) => h.render(BusinessPartnerSearch, {...props, ...extra});
  const field = (key: string) => find(render(), el => el.props?.['data-partner-search-field'] === key);
  assert.deepEqual({...partnerSearchParams({bpTaxId: ' IT 012.34 ', bpCode: ' ', bpCountry: ' it ', bpTaxCountry: ' us ', unknown: 'ignore'})},
    {bpTaxId: 'IT 012.34', bpCountry: 'IT', bpTaxCountry: 'US'});
  const label = 'Ricerca avanzata Business Partner';
  assert.equal(button(render(), label).props.type, 'button');
  node(render(), 'Dialog').props.onOpenChange(true);
  assert.equal(opened, 1);
  assert.equal(node(render(), 'DialogTitle').props.children, label);
  assert.equal(field('name').props.value, '');
  assert.equal(field('taxType'), undefined);
  field('name').props.onChange({target: {value: ' Studio '}});
  const country = node(render(), 'SiteCountrySelect'), city = () => node(render(), 'AddressAutocomplete');
  assert.equal(country.props.required, false);
  assert.equal(country.props.value, '');
  assert.equal(country.props.scope('/addresses/countries'), '/addresses/countries?resource=business-partner-search');
  country.props.onChange('IT');
  assert.equal(city().props.context.country_code, 'IT');
  city().props.onChange(' Roma ');
  assert.equal(requests.length, 0, 'Open and typing must not fetch');

  const submit = () => find(render(), el => el.type === 'form').props.onSubmit({preventDefault() {}, stopPropagation() {}});
  submit(); render();
  assert.deepEqual({...requests[0].criteria}, {bpName: 'Studio', bpCountry: 'IT', bpCity: 'Roma'});
  assert.deepEqual([requests[0].page, requests[0].pageSize], [1, 25]);
  city().props.onSelect({city: 'Milano', countryCode: 'IT', postalCode: '20100'});
  submit(); render();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].criteria.bpCity, 'Milano');
  assert.equal(requests[1].criteria.bpPostalCode, undefined, 'La scelta città non restringe implicitamente il CAP');
  const row = {id: 'bp1', label: 'Studio Milano'};
  requests[1].resolve({items: [{id: 'blocked', label: 'Blocked', blocked: true}, row], page: 1, pageSize: 25, total: 26});
  await flush();
  requests[0].resolve({items: [{id: 'old', label: 'Obsolete'}], page: 1, pageSize: 25, total: 1});
  await flush();
  const choose = (label: string) => button(render(), `Seleziona ${label}`);
  assert.equal(choose('Obsolete'), undefined);
  assert.equal(choose('Blocked').props.disabled, true);
  choose('Blocked').props.onClick();
  assert.deepEqual(selected, []);
  button(render(), 'Successiva').props.onClick(); render();
  assert.equal(requests[2].page, 2);
  assert.equal(requests[2].criteria.bpCity, 'Milano');
  assert.equal(choose(row.label), undefined);
  requests[2].reject(new Error('offline')); await flush();
  assert.ok(find(render(), el => el.props?.role === 'alert'));
  button(render(), 'Riprova').props.onClick(); render();
  assert.equal(requests[3].page, 2);
  requests[3].resolve({items: [], page: 2, pageSize: 25, total: 26}); await flush();
  assert.ok(find(render(), el => el.props?.role === 'status' && el.props.children === 'Nessun risultato'));
  submit(); render();
  requests[4].resolve({items: [row], page: 1, pageSize: 25, total: 1}); await flush();
  choose(row.label).props.onClick();
  assert.deepEqual(selected, [row]);
  assert.equal(node(render(), 'Dialog').props.open, false);
  let prevented = false;
  node(render(), 'DialogContent').props.onCloseAutoFocus({preventDefault() {prevented = true;}});
  assert.equal(prevented, true, 'Selection lets the consuming dialog take focus');

  node(render({profile: 'fiscal'}), 'Dialog').props.onOpenChange(true);
  const fiscal = render({profile: 'fiscal'});
  assert.ok(find(fiscal, el => el.props?.['data-partner-search-field'] === 'taxType'));
  assert.ok(find(fiscal, el => el.props?.['data-partner-geography'] === 'taxCountry'));
  assert.equal(node(fiscal, 'AddressAutocomplete'), undefined);
});

test('editing advanced criteria clears the applied result and aborts its pending request', async () => {
  const h = renderHarness();
  const {BusinessPartnerSearch} = h.load(advancedSource);
  const requests: any[] = [];
  const props = {load: (request: any) => new Promise(resolve => requests.push({...request, resolve}))};
  const render = () => h.render(BusinessPartnerSearch, props);
  node(render(), 'Dialog').props.onOpenChange(true);
  find(render(), el => el.props?.['data-partner-search-field'] === 'name').props.onChange({target: {value: 'Acme'}});
  const form = () => find(render(), el => el.type === 'form');
  form().props.onSubmit({preventDefault() {}, stopPropagation() {}});
  const code = find(render(), el => el.props?.['data-partner-search-field'] === 'code');
  code.props.onChange({target: {value: 'BP-123'}});
  render();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests.length, 1, 'Typing must not apply the new criteria');
  requests[0].resolve({items: [{id: 'stale'}], page: 1, pageSize: 25, total: 1});
  await flush();
  assert.equal(node(render(), 'Table'), undefined);
});
