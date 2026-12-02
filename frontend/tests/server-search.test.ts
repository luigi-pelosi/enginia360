import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {find} from './workspace-harness.ts';

const source = new URL('../components/ui/server-search.tsx', import.meta.url);

test('server search debounces, cancels obsolete pages and presents server matches without filtering or auto-committing', async () => {
  assert.ok(existsSync(source), 'Reusable server search control is not implemented');
  const {outputText} = ts.transpileModule(readFileSync(source, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX}});
  const timers = new Set<() => void>();
  const slots: any[] = [];
  let cursor = 0;
  const react = {
    useState(initial: unknown) {const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], (value: unknown) => {slots[index] = typeof value === 'function' ? value(slots[index]) : value;}];},
    useCallback<T>(fn: T) {const index = cursor++; return slots[index] ??= fn;},
    useRef(current: unknown) {return slots[cursor++] ??= {current};},
    useEffect(effect: () => void, deps: unknown[]) {const index = cursor++, prior = slots[index]; if (!prior || deps.some((value, i) => !Object.is(value, prior.deps[i]))) {prior?.cleanup?.(); slots[index] = {deps, cleanup: effect()};}},
  };
  const module = {exports: {} as any};
  const nativeRequire = createRequire(import.meta.url);
  const primitives = new Proxy({}, {get: (_, name) => Object.defineProperty(() => null, 'name', {value: name})});
  runInNewContext(outputText, {module, exports: module.exports, AbortController, require(name: string) {return name === 'react' ? react : name.startsWith('@/components/ui/') ? primitives : nativeRequire(name);}, setTimeout(fn: () => void) {timers.add(fn); return fn;}, clearTimeout(fn: () => void) {timers.delete(fn);}});
  type Row = {id: string; label: string};
  type Page = {items: Row[]; page: number; pageSize: number; total: number};
  const requests: {search: string; page: number; pageSize: number; signal: AbortSignal; resolve: (value: Page) => void; reject: () => void}[] = [];
  const selections: Row[] = [];
  let selected: Row | undefined = {id: 'existing', label: 'Existing reference'};
  let search = '', page = 1, disabled = false;
  const load = ({search, page, pageSize, signal}: {search: string; page: number; pageSize: number; signal: AbortSignal}) => new Promise<Page>((resolve, reject) => requests.push({search, page, pageSize, signal, resolve, reject: () => reject(new Error('offline'))}));
  const render = () => {cursor = 0; return module.exports.ServerSearch({id: 'sample', label: 'Item', search, page, disabled, load, value: selected?.id, selectedLabel: selected?.label, onSearchChange(value: string) {search = value; page = 1;}, onPageChange(value: number) {page = value;}, onSelect(item: Row) {selections.push(item); selected = item; search = ''; page = 1;}, getId: (row: Row) => row.id, getLabel: (row: Row) => row.label, labels: {placeholder: 'Search', loading: 'Loading', empty: 'Empty', error: 'Unavailable', retry: 'Retry', previous: 'Previous', next: 'Next', page: 'Page', of: 'of'}});};
  const tick = () => {for (const fn of timers) {timers.delete(fn); fn();}};
  const node = (tree: any, name: string) => find(tree, el => el.type?.name === name);
  const button = (tree: any, label: string) => find(tree, el => el.type?.name === 'Button' && el.props.children === label);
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
});
