import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import React from 'react';
import ts from 'typescript';
import {createTranslator} from 'next-intl';
import * as model from '../lib/model.ts';
import * as pricing from '../lib/pricing.ts';
import * as items from '../lib/pricing-items.ts';
import * as catalogItems from '../lib/catalog-items.ts';
import * as policy from '../lib/pricing-policy.ts';
import * as assignment from '../lib/pricing-assignments.ts';
import * as catalog from '../lib/catalog.ts';
import {ApiError} from '../lib/api.ts';
import {find, harness, session} from './workspace-harness.ts';
import it from '../messages/it.json' with {type: 'json'};
import en from '../messages/en.json' with {type: 'json'};

const account = {...session, permissions: ['read', 'create', 'update', 'activate', 'deactivate', 'archive'].map(action => `pricing.price_lists.${action}`).concat('pricing.settings.read', 'pricing.settings.update')};
const row: pricing.PriceList = {id: 'p1', tenant_id: 't', company_id: 'c1', name: 'Standard', code: 'VEN-STD', description: null, direction: 'SALE', currency_code: 'EUR', price_basis: 'NET', status: 'DRAFT', version: 1, first_activated_at: null};
const companySettings: pricing.Settings = {tenant_id: 't', company_id: 'c1', version: 2, default_sale_price_list_id: 'p1', default_sale_price_list_name: 'Standard', default_purchase_price_list_id: null, default_purchase_price_list_name: null};
const result = <T,>(items: T[]) => ({items, total: items.length, page: 1, pageSize: 25});
const refs = {companies: [{id: 'c1', name: 'Trading', permissions: account.permissions}, {id: 'c2', name: 'Service', permissions: ['pricing.price_lists.read']}], currencies: [{code: 'USD', name: 'Dollar', is_enabled: false}, {code: 'EUR', name: 'Euro', is_enabled: true}]};
const js = (path: string) => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText;
const workspaceCode = js('../components/pricing-workspace.tsx'), pricingCode = js('../lib/pricing.ts'), itemsCode = js('../components/pricing-items.tsx');
const store = (storage: Map<string, string>) => ({getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key)});

const conditionsCode = js('../components/pricing-conditions.tsx'), controlsCode = js('../components/pricing-policy-controls.tsx');
const assignmentsCode = js('../components/pricing-assignments-workspace.tsx');
const policyRoot = '/pricing/policies/policy-1', conditionsKey = 'pricing:v1:u:t:pricing-policies:policy-1:conditions';
const conditionGroup = {id: 'group-1', code: 'G1', name: 'Group', version: 1};

type Call = {path: string; method: string; body: any};
function ui({section = pricing.pricingLists as pricing.PricingSection, permissions = account.permissions, storage = new Map<string, string>(), handle = (_call: Call): any => undefined, locale = 'it', child = false, conditionMode = false, assignmentResource = undefined as assignment.AssignmentResource | undefined, company = refs.companies[0], list = row} = {}) {
  const require = createRequire(import.meta.url), session = {...account, permissions};
  const calls: Call[] = [], slots: any[] = [], effects: Array<() => void> = [], scheduled = new Set<() => void>();
  let cursor = 0, tree: any, dirty = true;
  const pricingModule = {exports: {}};
  runInNewContext(pricingCode, {module: pricingModule, exports: pricingModule.exports, sessionStorage: store(storage), URLSearchParams});
  const workspace = {exports: {} as any}, controls = {exports: {} as any};
  const primitives = new Proxy({}, {get: (_, name) => {const primitive = () => null; Object.defineProperty(primitive, 'name', {value: name}); return primitive;}});
  const resolve = (name: string): any => {
    if (name === 'react') return {...React,
      useState(initial: unknown) {
        const slot = cursor++;
        if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
        return [slots[slot], (next: any) => {const value = typeof next === 'function' ? next(slots[slot]) : next; if (!Object.is(value, slots[slot])) {slots[slot] = value; dirty = true;}}];
      },
      useId() {return `:test-${cursor++}:`;},
      useRef(current: unknown) {return slots[cursor++] ??= {current};},
      useCallback(callback: unknown, next: unknown[]) {
        const slot = cursor++, prior = slots[slot];
        if (!prior || next.length !== prior.next.length || next.some((value, i) => !Object.is(value, prior.next[i]))) slots[slot] = {next, callback};
        return slots[slot].callback;
      },
      useEffect(effect: () => void, next: unknown[]) {
        const slot = cursor++, prior = slots[slot];
        if (!prior || next.some((value, i) => !Object.is(value, prior.next[i]))) effects.push(() => {prior?.cleanup?.(); slots[slot] = {next, cleanup: effect()};});
      },
    };
    if (name === 'next-intl') return {useLocale: () => locale, useTranslations: (namespace: keyof typeof it) => createTranslator({locale, messages: locale === 'it' ? it : en, namespace, onError: error => {throw error;}})};
    if (name === '@/lib/model') return model;
    if (name === '@/lib/pricing') return pricingModule.exports;
    if (name === '@/lib/pricing-items') return items;
    if (name === '@/lib/pricing-policy') return policy;
    if (name === '@/lib/pricing-assignments') return assignment;
    if (name === '@/lib/catalog') return catalog;
    if (name === '@/lib/catalog-items') return catalogItems;
    if (name === './pricing-policy-controls' || name === '@/components/pricing-policy-controls') return controls.exports;
    if (name === '@/lib/business-partner-search') return require('../lib/business-partner-search.ts');
    if (name === '@/components/audit-change-details') return primitives;
    if (name === '@/components/pricing-items') return {PricingItems: function PricingItems() {return null;}};
    if ((child || conditionMode) && name === '@/components/ui/publish-on-save') return {PublishOnSave: function PublishOnSave() {return null;}};
    if (name.startsWith('@/components/ui/')) return primitives;
    if (name === '@/lib/api') return {ApiError, api: async (path: string, method = 'GET', body?: any) => {
      const call = {path, method, body}; calls.push(call);
      const custom = await handle(call);
      if (custom !== undefined) return custom;
      if (path === '/session') return session;
      if (path.startsWith('/pricing/lookups?')) return refs;
      if (method === 'GET' && path.startsWith('/pricing/price-lists?')) return result([row]);
      if (method === 'GET' && path.startsWith('/pricing/price-lists/p1?')) return row;
      if (method === 'GET' && path.startsWith('/pricing/companies/c1/settings?')) return companySettings;
      if (path.includes('/default-options?')) return result(path.includes('direction=SALE') ? [{...row, status: 'ACTIVE'}] : []);
      throw new Error(`Unexpected ${method} ${path}`);
    }};
    return require(name);
  };
  const load = (code: string, module: typeof workspace) => runInNewContext(code, {module, exports: module.exports, require: resolve, URLSearchParams, AbortController, document: {getElementById: () => null}, setTimeout: (fn: () => void) => {scheduled.add(fn); return fn;}, clearTimeout: (fn: () => void) => scheduled.delete(fn)});
  load(controlsCode, controls);
  load(assignmentResource ? assignmentsCode : conditionMode ? conditionsCode : child ? itemsCode : workspaceCode, workspace);
  const scope = (path: string) => `${path}${path.includes('?') ? '&' : '?'}tenantId=t`;
  let tab = 'items';
  const render = () => {cursor = 0; dirty = false; const common = {session, tenant: 't', scope, onError: (e: Error) => e.message}; tree = assignmentResource ? workspace.exports.PricingAssignmentsWorkspace({...common, resource: assignmentResource}) : conditionMode ? workspace.exports.PricingConditions({policy: {status: 'ACTIVE'}, root: policyRoot, groups: [conditionGroup], scope, storageKey: conditionsKey, grant: (action: string) => permissions.includes(action), fresh: async (action: string) => permissions.includes(action), onError: common.onError}) : child ? workspace.exports.PricingItems({...common, tab, company, list, storageKey: items.itemRecoveryKey(key, list.id), onBusyChange() {}}) : workspace.exports.PricingWorkspace({...common, section, heading: React.createElement('h1', {}, 'Pricing'), parentBack: React.createElement('button', {id: 'pricing-parent-back'}, 'Pricing')}); return tree;};
  const settle = async () => {
    for (let i = 0; i < 40; i++) {
      if (!tree || dirty) render();
      for (const effect of effects.splice(0)) effect();
      for (const fn of scheduled) {scheduled.delete(fn); fn();}
      await new Promise(resolve => setImmediate(resolve));
      if (!dirty && !effects.length && !scheduled.size) return;
    }
    throw new Error('Pricing did not settle');
  };
  const get = (predicate: (node: any) => boolean) => find(tree, predicate);
  const byId = (id: string) => get(node => node.props?.id === id);
  const button = (label: string) => get(node => node.type?.name === 'Button' && (node.props['aria-label'] === label || React.Children.toArray(node.props.children).includes(label)));
  return {settle, render, byId, button, calls, storage, get, renderControl(node: any) {cursor = 100; return node.type(node.props);}, setTab: (next: string) => {tab = next; dirty = true;}, submit: () => get(node => node.type === 'form').props.onSubmit({preventDefault() {}, stopPropagation() {}}), unmount: () => {for (const slot of slots) slot?.cleanup?.();}};
}
const key = pricing.pricingKey('u', 't', pricing.pricingLists);
const payload = (value: unknown) => JSON.parse(JSON.stringify(value));

const policyAssignment: assignment.Assignment = {
  id: 'a1', tenant_id: 't', company_id: 'c1', company_name: 'Trading', code: 'NET-1', name: 'Net contract',
  direction: 'SALE', status: 'DRAFT', version: 1, priority: 0, context_kind: 'COMPANY', valid_from: '2027-01-01', valid_to: '2027-02-01',
  assignment_mode: 'NO_POLICY', business_partner_id: null, pricing_policy_id: null,
};
const assignmentKey = pricing.pricingKey('u', 't', assignment.policyAssignments), assignmentPath = assignment.assignmentRoot(assignment.policyAssignments);
const assignmentPermissions = ['read', 'create', 'publish', 'close'].map(action => `pricing.policy_assignments.${action}`);
const assignmentCompany = {id: 'c1', name: 'Trading', permissions: assignmentPermissions};
const assignmentDialog = (h: ReturnType<typeof ui>) => h.get(node => node.type?.name === 'EditorDialog');
const assignmentConfirmation = (h: ReturnType<typeof ui>) => h.get(node => node.type?.name === 'PublishOnSave' && node.props.open);

test('assignment partner search is advanced only on the scoped partner picker and keeps optional selection', async () => {
  const permissions = [...assignmentPermissions, 'pricing.policy_assignments.update'];
  for (const action of ['create', 'update'] as const) {
    const values = assignment.assignmentValues(policyAssignment);
    const editor = {action, values, ...(action === 'update' ? {base: policyAssignment} : {})};
    const storage = new Map([[assignmentKey, JSON.stringify({filters: assignment.assignmentFilters, editor})]]);
    const h = ui({assignmentResource: assignment.policyAssignments, storage, permissions, locale: 'en', handle: ({path}) => {
      if (path.includes('/companies?')) return [{...assignmentCompany, permissions}];
      if (path.startsWith(`${assignmentPath}?`)) return result([]);
      if (path.startsWith(`${assignmentPath}/a1?`)) return policyAssignment;
    }});
    await h.settle();
    const form = h.renderControl(h.get(node => node.type?.name === 'AssignmentForm'));
    const picker = find(form, node => node.type?.name === 'RemoteChoice' && node.props.path.includes('kind=partners'));
    assert.ok(picker && !picker.props.disabled);
    assert.equal(picker.props.path, assignment.assignmentOptions(assignment.policyAssignments, 'c1', 'SALE', 'partners', action));
    assert.equal(picker.props.advancedPartnerSearch, true);
    assert.equal(picker.props.required, undefined);
    const partner = {id: 'p1', code: 'BP-1', name: 'Selected partner'};
    picker.props.onChange(partner);
    assert.deepEqual(JSON.parse(storage.get(assignmentKey)!).editor.values.partner, partner);
    assert.ok(h.calls.every(call => call.method === 'GET'));
    h.unmount();
  }
});

test('assignment Save asks for a decision before writing and cancellation retains the draft', async () => {
  const draft = JSON.stringify({filters: assignment.assignmentFilters, editor: {action: 'create', values: assignment.assignmentValues(policyAssignment)}});
  const storage = new Map([[assignmentKey, draft]]);
  const h = ui({assignmentResource: assignment.policyAssignments, storage, permissions: assignmentPermissions, locale: 'en', handle: ({path, method}) => {
    if (method === 'POST' || path === `${assignmentPath}/a1?tenantId=t`) return policyAssignment;
    if (path.includes('/companies?')) return [assignmentCompany];
    if (path.startsWith(`${assignmentPath}?`)) return result([]);
  }});
  await h.settle(); await assignmentDialog(h).props.onSubmit(); await h.settle();
  assert.ok(h.calls.every(call => call.method === 'GET'), 'Save must not write before confirmation');
  assignmentConfirmation(h).props.onCancel(); await h.settle();
  assert.equal(assignmentConfirmation(h), undefined);
  assert.ok(assignmentDialog(h));
  assert.equal(storage.get(assignmentKey), draft);
  assert.ok(h.calls.every(call => call.method === 'GET'));
});

test('assignment editor creates explicit NO_POLICY once and verifies the exclusive validity date', async () => {
  const values = assignment.assignmentValues(policyAssignment);
  assert.equal(values.through, '2027-01-31');
  const storage = new Map([[assignmentKey, JSON.stringify({filters: assignment.assignmentFilters, editor: {action: 'create', values}})]]);
  const h = ui({assignmentResource: assignment.policyAssignments, storage, permissions: assignmentPermissions, locale: 'en', handle: ({path, method}) => {
    if (method === 'POST' || path === `${assignmentPath}/a1?tenantId=t`) return policyAssignment;
    if (path.includes('/companies?')) return [assignmentCompany];
    if (path.startsWith(`${assignmentPath}?`)) return result([]);
  }});
  await h.settle();
  assert.ok(h.calls.some(call => call.path.startsWith(`${assignmentPath}?`) && !new URLSearchParams(call.path.split('?')[1]).has('status')));
  assert.ok(h.calls.every(call => !call.path.includes('/options?')));
  const dialog = () => h.get(node => node.type?.name === 'EditorDialog');
  await dialog().props.onSubmit(); await h.settle();
  const confirm = assignmentConfirmation(h);
  await Promise.all([confirm.props.onDecision(false), confirm.props.onDecision(false)]); await h.settle();
  assert.deepEqual(payload(h.calls.filter(call => call.method === 'POST')), [{path: `${assignmentPath}?tenantId=t`, method: 'POST', body: {
    company_id: 'c1', code: 'NET-1', name: 'Net contract', priority: 0, direction: 'SALE', valid_from: '2027-01-01', valid_to: '2027-02-01',
    business_partner_id: null, assignment_mode: 'NO_POLICY', pricing_policy_id: null,
  }}]);
  assert.ok(h.calls.some(call => call.path === `${assignmentPath}/a1?tenantId=t`));
  assert.equal(storage.has(`${assignmentKey}:pending`), false);
  assert.equal(dialog(), undefined);
});

test('an accepted assignment with failed readback remains locked across menu reset and never replays', async () => {
  const storage = new Map([[assignmentKey, JSON.stringify({filters: assignment.assignmentFilters, editor: {action: 'create', values: assignment.assignmentValues(policyAssignment)}})]]);
  let canReadAccepted = false;
  const handle = ({path, method}: Call) => {
    if (method === 'POST') return policyAssignment;
    if (path === `${assignmentPath}/a1?tenantId=t`) {if (!canReadAccepted) throw new ApiError('forbidden', 403); return policyAssignment;}
    if (path.includes('/companies?')) return [assignmentCompany];
    if (path.startsWith(`${assignmentPath}?`)) return result([]);
  };
  const h = ui({assignmentResource: assignment.policyAssignments, storage, permissions: assignmentPermissions, locale: 'en', handle});
  await h.settle(); await h.get(node => node.type?.name === 'EditorDialog').props.onSubmit(); await h.settle();
  await assignmentConfirmation(h).props.onDecision(false); await h.settle();
  assert.ok(storage.has(`${assignmentKey}:pending`));
  pricing.resetPricing(assignmentKey, {getItem: key => storage.get(key) ?? null, removeItem: key => {storage.delete(key);}});
  assert.ok(storage.has(assignmentKey));
  h.unmount();
  const resumed = ui({assignmentResource: assignment.policyAssignments, storage, permissions: assignmentPermissions, locale: 'en', handle});
  await resumed.settle(); assert.equal(resumed.get(node => node.type?.name === 'EditorDialog'), undefined);
  canReadAccepted = true;
  await resumed.button('Review saved data').props.onClick(); await resumed.settle();
  resumed.button('Acknowledge review').props.onClick(); await resumed.settle();
  assert.ok(resumed.calls.every(call => call.method === 'GET'));
  assert.equal(storage.has(`${assignmentKey}:pending`), false);
});

for (const scenario of ['create', 'update', 'clone', 'blocked', 'revoked', 'rejected', 'unconfirmed'] as const) {
  test(`assignment Save and publish: ${scenario}`, async () => {
    const resource = scenario === 'clone' || scenario === 'create' ? assignment.policyAssignments : assignment.priceListAssignments;
    const root = assignment.assignmentRoot(resource), key = pricing.pricingKey('u', 't', resource);
    const base = resource === assignment.policyAssignments ? policyAssignment : {...policyAssignment, price_list_id: 'p1', assignment_mode: undefined};
    const action = scenario === 'clone' || scenario === 'create' ? scenario : 'update';
    const values = {...assignment.assignmentValues(base), name: 'Saved assignment', code: 'NEW-TERM'};
    const draft: assignment.Assignment = {...base, id: action === 'update' ? base.id : 'a2', version: action === 'update' ? 2 : 1, name: values.name, code: values.code};
    const published: assignment.Assignment = {...draft, status: 'PUBLISHED', version: draft.version + 1};
    const storage = new Map([[key, JSON.stringify({filters: assignment.assignmentFilters, editor: {action, base: action === 'create' ? undefined : base, values}})]]);
    const permissions = ['read', 'create', 'update', 'publish'].map(permission => model.pricingPermission(resource, permission)!);
    let stage = 'initial';
    const h = ui({assignmentResource: resource, storage, permissions, locale: 'en', handle: ({path, method}) => {
      if (path.includes('/companies?')) return [{...assignmentCompany, permissions: scenario === 'blocked' || scenario === 'revoked' && stage === 'verified' ? permissions.slice(0, -1) : permissions}];
      if (path.startsWith(`${root}?`) && method === 'GET') return result([base]);
      if (path.endsWith('/publish?tenantId=t')) {
        assert.equal(stage, 'verified');
        const marker = JSON.parse(storage.get(`${key}:pending`)!);
        assert.equal(marker.action, 'publish');
        assert.equal(marker.editor.base.version, draft.version);
        if (scenario === 'rejected') throw new ApiError('pricing_assignment_overlap', 409);
        stage = 'published'; return published;
      }
      if (method !== 'GET') {stage = 'saved'; return draft;}
      if (path === `${root}/${draft.id}?tenantId=t` && stage !== 'initial') {
        if (stage === 'published') {if (scenario === 'unconfirmed') throw new ApiError('forbidden', 403); return published;}
        stage = 'verified'; return draft;
      }
      if (path === `${root}/${base.id}?tenantId=t`) return base;
    }});
    await h.settle(); await assignmentDialog(h).props.onSubmit(); await h.settle();
    const confirm = assignmentConfirmation(h);
    assert.equal(!!confirm.props.blockedReason, scenario === 'blocked');
    if (scenario === 'blocked') {
      await confirm.props.onDecision(true);
      assert.ok(h.calls.every(call => call.method === 'GET'));
      await confirm.props.onDecision(false);
    } else await Promise.all([confirm.props.onDecision(true), confirm.props.onDecision(true)]);
    await h.settle();
    const writes = h.calls.filter(call => call.method !== 'GET');
    assert.equal(writes.length, scenario === 'blocked' || scenario === 'revoked' ? 1 : 2);
    assert.equal(writes[0].method, action === 'update' ? 'PUT' : 'POST');
    if (action === 'update') assert.equal(writes[0].body.expectedVersion, base.version);
    if (writes[1]) {
      assert.deepEqual(payload(writes[1]), {path: `${root}/${draft.id}/publish?tenantId=t`, method: 'POST', body: {expectedVersion: draft.version}});
      assert.ok(h.calls.slice(h.calls.indexOf(writes[0]) + 1, h.calls.indexOf(writes[1])).some(call => call.path === `${root}/${draft.id}?tenantId=t`));
      assert.ok(h.calls.slice(h.calls.indexOf(writes[1]) + 1).some(call => call.path === `${root}/${draft.id}?tenantId=t`) || scenario === 'rejected');
    }
    assert.equal(assignmentDialog(h), undefined);
    assert.equal(storage.has(`${key}:pending`), scenario === 'unconfirmed');
    if (scenario === 'unconfirmed') {
      assert.equal(JSON.parse(storage.get(`${key}:pending`)!).action, 'publish');
      assert.ok(h.button('Review saved data'));
    } else if (scenario === 'rejected' || scenario === 'revoked') {
      assert.ok(h.get(node => node.props?.children === 'Draft saved. Publication failed.'));
    } else if (scenario !== 'blocked') {
      assert.ok(h.get(node => node.props?.children === 'Saved and published.'));
    }
  });
}

test('replacement uses both frozen version tokens and verifies both affected assignment roots', async () => {
  const previous = {...policyAssignment, status: 'PUBLISHED' as const, valid_from: '2000-01-01', valid_to: null, version: 3};
  const replacement = {...policyAssignment, id: 'a2', code: 'NEW-TERM', valid_from: '2099-01-01', valid_to: null, version: 5};
  const closed = {...previous, version: 4, valid_to: replacement.valid_from};
  const published = {...replacement, version: 6, status: 'PUBLISHED' as const};
  const storage = new Map([[assignmentKey, JSON.stringify({filters: assignment.assignmentFilters, editor: {action: 'replace', base: previous, values: assignment.assignmentValues(previous), replacement}})]]);
  let written = false;
  const h = ui({assignmentResource: assignment.policyAssignments, storage, permissions: assignmentPermissions, locale: 'en', handle: ({path, method}) => {
    if (method === 'POST') {written = true; return {previous: closed, replacement: published};}
    if (path === `${assignmentPath}/a1?tenantId=t`) return written ? closed : previous;
    if (path === `${assignmentPath}/a2?tenantId=t`) return published;
    if (path.includes('/companies?')) return [assignmentCompany];
    if (path.startsWith(`${assignmentPath}?`)) return result([previous]);
  }});
  await h.settle(); await h.get(node => node.type?.name === 'EditorDialog').props.onSubmit(); await h.settle();
  const mutations = h.calls.filter(call => call.method === 'POST');
  assert.deepEqual(payload(mutations), [{path: `${assignmentPath}/a1/replace?tenantId=t`, method: 'POST', body: {expectedVersion: 3, replacement_id: 'a2', replacement_version: 5}}]);
  assert.deepEqual(h.calls.slice(h.calls.indexOf(mutations[0]) + 1, h.calls.indexOf(mutations[0]) + 3).map(call => call.path), [`${assignmentPath}/a1?tenantId=t`, `${assignmentPath}/a2?tenantId=t`]);
  assert.equal(storage.has(`${assignmentKey}:pending`), false);
});

test('assignment publish rechecks exact company write authority even with a tenant-level grant', async () => {
  let companyChecks = 0;
  const storage = new Map([[assignmentKey, JSON.stringify({filters: assignment.assignmentFilters, editor: {action: 'publish', base: policyAssignment, values: assignment.assignmentValues(policyAssignment)}})]]);
  const h = ui({assignmentResource: assignment.policyAssignments, storage, permissions: assignmentPermissions, locale: 'en', handle: ({path}) => {
    if (path.includes('/companies?')) return ++companyChecks === 1 ? [assignmentCompany] : [{...assignmentCompany, permissions: ['pricing.policy_assignments.read']}];
    if (path === `${assignmentPath}/a1?tenantId=t`) return policyAssignment;
    if (path.startsWith(`${assignmentPath}?`)) return result([]);
  }});
  await h.settle(); await h.get(node => node.type?.name === 'EditorDialog').props.onSubmit(); await h.settle();
  assert.equal(companyChecks, 2);
  assert.ok(h.calls.every(call => call.method === 'GET'));
  assert.equal(storage.has(`${assignmentKey}:pending`), false);
  assert.equal(JSON.parse(storage.get(assignmentKey)!).editor.base.version, 1);
});

test('Pricing returns only to the immediate parent at each level', async () => {
  const h = ui(); await h.settle();
  assert.ok(h.byId('pricing-parent-back'));
  assert.equal(h.button('Torna ai listini'), undefined);
  h.button('Nuovo listino').props.onClick(); await h.settle();
  assert.equal(h.byId('pricing-parent-back'), undefined);
  h.button('Torna ai listini').props.onClick(); await h.settle();
  assert.ok(h.byId('pricing-parent-back'));
});

test('create uses eligible initial selections, one exact command and verified readback', async () => {
  let accepted: pricing.PriceList | undefined;
  const h = ui({handle: ({path, method, body}) => {
    if (method === 'POST') {accepted = {...row, ...body}; return accepted;}
    if (path === '/pricing/price-lists/p1?tenantId=t' && accepted) return accepted;
  }});
  await h.settle(); h.button('Nuovo listino').props.onClick(); await h.settle();
  assert.equal(h.byId('price-currency').props.value, 'EUR');
  assert.equal(h.byId('price-basis').props.value, 'NET');
  h.byId('price-name').props.onChange({target: {value: ' Wholesale '}});
  await h.settle(); h.byId('price-code').props.onChange({target: {value: ' NEW '}}); await h.settle();
  await Promise.all([h.submit(), h.submit()]); await h.settle();
  const writes = h.calls.filter(call => call.method !== 'GET');
  assert.deepEqual(payload(writes), [{path: '/pricing/price-lists?tenantId=t', method: 'POST', body: {company_id: 'c1', name: 'Wholesale', code: 'NEW', description: null, direction: 'SALE', currency_code: 'EUR', price_basis: 'NET'}}]);
  assert.equal(h.calls.at(h.calls.indexOf(writes[0]) + 1)?.path, '/pricing/price-lists/p1?tenantId=t');
  assert.equal(h.storage.has(`${key}:pending`), false);
  assert.equal(h.byId('price-code'), undefined);
});

test('recovered stale edit keeps original revision and cannot submit', async () => {
  const storage = new Map([[key, JSON.stringify({filters: {...pricing.initialFilters, search: 'Standard'}, price: {base: row, values: {...row, name: 'My draft'}}})]]);
  const h = ui({storage, handle: ({path}) => path === '/pricing/price-lists/p1?tenantId=t' ? {...row, name: 'Latest server data', version: 2} : undefined});
  await h.settle();
  assert.equal(h.byId('pricing-search'), undefined);
  assert.equal(JSON.parse(storage.get(key)!).filters.search, 'Standard');
  assert.equal(h.byId('price-name').props.value, 'My draft');
  assert.ok(h.get(node => node.type === 'p' && String(node.props.children).includes('Latest server data')));
  assert.equal(JSON.parse(storage.get(key)!).price.base.version, 1);
  await h.submit(); assert.equal(h.calls.some(call => call.method !== 'GET'), false);
});

test('fresh company lookup revocation prevents a status command despite session grant', async () => {
  let lookups = 0;
  const h = ui({handle: ({path}) => path.startsWith('/pricing/lookups?') && ++lookups === 2 ? {...refs, companies: [{...refs.companies[0], permissions: ['pricing.price_lists.read']}]} : undefined});
  await h.settle(); h.button('Attiva VEN-STD').props.onClick(); await h.settle();
  await h.button('Attiva').props.onClick(); await h.settle();
  assert.equal(h.calls.some(call => call.method !== 'GET'), false);
  assert.equal(h.button('Attiva VEN-STD'), undefined);
  assert.equal(h.storage.has(`${key}:pending`), false);
});

test('settings-only access uses directional options, preserves null, and explicitly clears a default', async () => {
  const storage = new Map([[pricing.pricingKey('u', 't', pricing.pricingSettings), JSON.stringify({companyId: 'c1'})]]);
  let accepted: pricing.Settings | undefined;
  const h = ui({section: pricing.pricingSettings, permissions: ['pricing.settings.read', 'pricing.settings.update'], locale: 'en', storage, handle: ({method, path, body}) => {
    if (path === '/pricing/companies/c1/settings?tenantId=t' && method === 'PUT') {accepted = {...companySettings, ...body, version: 3}; return accepted;}
    if (path === '/pricing/companies/c1/settings?tenantId=t' && accepted) return accepted;
  }});
  await h.settle();
  assert.equal(h.byId('pricing-default-sale').props.value, 'p1');
  assert.equal(h.byId('pricing-default-purchase').props.value, '__none__');
  assert.ok(h.button('Save').props.disabled);
  h.byId('pricing-default-sale').props.onChange('__none__'); await h.settle(); await h.submit(); await h.settle();
  assert.deepEqual(payload(h.calls.filter(call => call.method !== 'GET')), [{path: '/pricing/companies/c1/settings?tenantId=t', method: 'PUT', body: {expectedVersion: 2, default_sale_price_list_id: null, default_purchase_price_list_id: null}}]);
  assert.equal(h.calls.filter(call => call.path.includes('default-options')).length, 4);
  assert.equal(h.calls.some(call => /^\/pricing\/price-lists|^\/data\//.test(call.path)), false);
});

test('menu reset preserves pending draft and authoritative review never replays a failed readback', async () => {
  let accepted = false;
  const h = ui({handle: ({path, method}) => {
    if (method === 'POST') {accepted = true; return {...row, status: 'ACTIVE', first_activated_at: 'date', version: 2};}
    if (path.startsWith('/pricing/price-lists/p1?') && accepted) throw new ApiError('forbidden', 403);
  }});
  await h.settle(); h.button('Attiva VEN-STD').props.onClick(); await h.settle(); await h.button('Attiva').props.onClick(); await h.settle();
  assert.ok(h.storage.has(`${key}:pending`)); h.unmount();
  h.storage.set(key, JSON.stringify({filters: {...pricing.initialFilters, search: 'retained'}}));
  h.storage.set(pricing.pricingKey('u', 't', pricing.pricingSettings), JSON.stringify({companyId: 'c1'}));
  const routes = ['pricing', pricing.pricingLists, pricing.pricingSettings].map(key => ({key, fields: []}));
  const w = harness('it', {0: account, 1: false, 5: routes, 6: 'pricing', 7: 't'}, undefined, h.storage);
  const tile = find(w.tree('default', {}), node => node.type === 'button' && find(node, child => child.type === 'h2' && child.props.children === 'Listini'));
  tile.props.onClick();
  assert.ok(h.storage.has(key)); assert.ok(h.storage.has(`${key}:pending`));
  pricing.resetPricing(pricing.pricingKey('u', 't', pricing.pricingSettings), store(h.storage));
  assert.equal(h.storage.has(pricing.pricingKey('u', 't', pricing.pricingSettings)), false);
  const recovered = ui({storage: h.storage, handle: ({path}) => path.startsWith('/pricing/price-lists/p1?') ? {...row, status: 'ACTIVE', first_activated_at: 'date', version: 2} : undefined});
  await recovered.settle(); await recovered.button('Verifica dati registrati').props.onClick(); await recovered.settle();
  recovered.button('Conferma verifica e chiudi').props.onClick(); await recovered.settle();
  assert.equal(recovered.calls.some(call => call.method !== 'GET'), false);
  assert.equal(h.storage.has(`${key}:pending`), false);
});

test('both locales cover errors emitted by the Pricing backend', () => {
  const source = ['PricingDomain', 'PricingInput', 'PricingStore'].map(name => readFileSync(new URL(`../../backend/Modules/PricingManagement/${name}.cs`, import.meta.url), 'utf8')).join('\n');
  const codes = [...source.matchAll(/"(pricing_[a-z_]+|version_exhausted)"/g)].map(match => match[1]);
  assert.ok(new Set(codes).size >= 10);
  assert.deepEqual(Object.keys(it.pricing).sort(), Object.keys(en.pricing).sort());
  for (const code of codes) for (const locale of [it, en]) assert.ok((locale.pricing as Record<string, string>)[code]?.trim(), code);
});

const itemRoot = items.itemPath(row), itemKey = items.itemRecoveryKey(key, row.id);
const itemRow: items.ItemRow = {id: 'line-1', version: 3, item_id: 'article-1', item_code: 'A1', item_name: 'Oil', unit_of_measure_id: 'unit-1', unit_code: 'EA', unit_name: 'Each', base_price: '0', base_price_quantity: '100', tier_count: 1};
const tier = {minimum_quantity: '0', price: '0', price_quantity: '100'};
const version: items.Version = {id: 'v1', valid_from: '2026-07-01', valid_to: '2027-01-01', status: 'DRAFT', validity: null, tiers: [tier], published_at: null, published_by: null};
const readItem = 'pricing.price_list_items.read', updateItem = 'pricing.price_list_items.update', publish = 'pricing.price_versions.publish', createItem = 'pricing.price_list_items.create';
function childAPI({path, method}: Call) {
  if (method !== 'GET') return undefined;
  if (path.startsWith(`${itemRoot}?`)) return result([itemRow]);
  if (path.startsWith(`${itemRoot}/line-1?`)) return itemRow;
  if (path.startsWith(`${itemRoot}/line-1/versions?`)) return {items: [version]};
  if (path.startsWith(`${itemRoot}/line-1/at-date?`)) return {version: null};
}
const writes = (calls: Call[]) => calls.filter(call => call.method !== 'GET');

test('company-scoped item reader opens Items and Audit but not General', async () => {
  const h = ui({permissions: [readItem], handle: ({path}) => path.startsWith('/pricing/lookups?') ? {...refs, companies: [{...refs.companies[0], permissions: [readItem]}]} : undefined});
  await h.settle(); await h.button('Dettagli VEN-STD').props.onClick(); await h.settle();
  assert.equal(h.byId('price-tab-general'), undefined);
  assert.equal(h.byId('price-tab-items').props['aria-selected'], true);
  h.byId('price-tab-audit').props.onClick(); await h.settle();
  assert.equal(h.get(node => node.type?.name === 'PricingItems').props.tab, 'audit');
  assert.equal(h.button('Nuovo listino'), undefined);
});

test('historical date and zero price use the scoped item reads; audit is loaded only on selection', async () => {
  const h = ui({child: true, permissions: [readItem], company: {...refs.companies[0], permissions: [readItem]}, locale: 'en', handle: call => call.path.startsWith(`${itemRoot}/audit?`) ? result([{id: 'a1', price_list_item_id: itemRow.id, actor_id: 'u', action: 'publish', details: {}, created_at: '2026-07-01T12:00:00Z'}]) : childAPI(call)});
  await h.settle();
  assert.ok(h.get(node => node.type?.name === 'TableCell' && node.props.children === '0 EUR / 100'));
  h.byId('pricing-item-date').props.onChange({target: {value: '2026-07-15'}}); await h.settle();
  h.button('Details A1 · Oil · EA').props.onClick(); await h.settle();
  assert.ok(h.calls.some(call => call.path.includes('/at-date?date=2026-07-15')));
  assert.ok(h.calls.some(call => call.path.includes('/versions?date=2026-07-15')));
  assert.equal(h.button('Edit draft'), undefined);
  assert.equal(h.button('Publish version'), undefined);
  assert.equal(h.calls.some(call => call.path.includes('/options') || call.path.includes('/audit')), false);
  h.setTab('audit'); await h.settle();
  assert.ok(h.get(node => node.type?.name === 'TableCell' && node.props.children === 'Version published'));
  assert.equal(writes(h.calls).length, 0);
});

test('draft saves exact decimal strings and inclusive dates once, preserving the parent draft', async () => {
  const permissions = [readItem, updateItem], company = {...refs.companies[0], permissions};
  const storage = new Map([[key, JSON.stringify({price: {base: row, values: {...row, name: 'Unsaved list name'}}})]]);
  let accepted: items.ItemResult | undefined;
  const h = ui({child: true, permissions, company, storage, locale: 'en', handle: call => {
    if (call.path.startsWith('/pricing/lookups?')) return {...refs, companies: [company]};
    if (call.method === 'PUT') {accepted = {item: {...itemRow, version: 4}, version: {...version, ...call.body}}; return accepted;}
    if (accepted && call.path.startsWith(`${itemRoot}/line-1?`)) return accepted.item;
    if (accepted && call.path.startsWith(`${itemRoot}/line-1/versions?`)) return {items: [accepted.version]};
    return childAPI(call);
  }});
  await h.settle(); h.button('Details A1 · Oil · EA').props.onClick(); await h.settle();
  h.button('Edit draft').props.onClick(); await h.settle();
  assert.equal(h.byId('pricing-version-through').props.value, '2026-12-31');
  h.byId('pricing-version-through').props.onChange({target: {value: '2028-02-29'}}); await h.settle();
  h.get(node => node.props?.['aria-label'] === 'Price 1').props.onChange({target: {value: '9999999999999.999999'}}); await h.settle();
  await Promise.all([h.submit(), h.submit()]); await h.settle();
  assert.equal(writes(h.calls).length, 0);
  assert.ok(publicationChoice(h).props.blockedReason);
  await Promise.all([publicationChoice(h).props.onDecision(false), publicationChoice(h).props.onDecision(false)]); await h.settle();
  assert.deepEqual(payload(writes(h.calls)), [{path: `${itemRoot}/line-1/versions/v1?tenantId=t`, method: 'PUT', body: {expectedVersion: 3, valid_from: '2026-07-01', valid_to: '2028-03-01', tiers: [{minimum_quantity: '0.000000', price: '9999999999999.999999', price_quantity: '100.000000'}]}}]);
  assert.equal(storage.has(`${itemKey}:pending`), false);
  assert.equal(JSON.parse(storage.get(key)!).price.values.name, 'Unsaved list name');
});

const itemConfirmation = (h: ReturnType<typeof ui>) => h.get(node => node.type?.name === 'PublishOnSave' && node.props.open);

test('item save and publish confirms before writing and freezes the verified revision', async () => {
  const permissions = [readItem, updateItem, publish], company = {...refs.companies[0], permissions};
  let committed = {item: itemRow, version};
  const h = ui({child: true, permissions, company, locale: 'en', handle: call => {
    if (call.path.startsWith('/pricing/lookups?')) return {...refs, companies: [company]};
    if (call.method === 'PUT') committed = {item: {...itemRow, version: 4}, version};
    if (call.method === 'POST') {
      assert.deepEqual(JSON.parse(h.storage.get(`${itemKey}:pending`)!).command, {path: `${itemRoot}/line-1/versions/v1/publish`, method: 'POST', body: {expectedVersion: 4}});
      committed = {item: {...itemRow, version: 5}, version: {...version, status: 'PUBLISHED', published_at: '2026-07-01T12:00:00Z', published_by: 'u'}};
    }
    if (call.method !== 'GET') return committed;
    if (call.path.startsWith(`${itemRoot}/line-1?`)) return committed.item;
    if (call.path.startsWith(`${itemRoot}/line-1/versions?`)) return {items: [committed.version]};
    return childAPI(call);
  }});
  await h.settle(); h.button('Details A1 · Oil · EA').props.onClick(); await h.settle();
  h.button('Edit draft').props.onClick(); await h.settle();
  await h.submit(); await h.settle();
  assert.ok(itemConfirmation(h), 'Save should open the item confirmation');
  assert.equal(writes(h.calls).length, 0);
  const decide = itemConfirmation(h).props.onDecision;
  await Promise.all([decide(true), decide(true)]); await h.settle();
  const [save, publication] = writes(h.calls);
  assert.equal(writes(h.calls).length, 2);
  assert.equal(save.method, 'PUT');
  assert.deepEqual(payload(publication), {path: `${itemRoot}/line-1/versions/v1/publish?tenantId=t`, method: 'POST', body: {expectedVersion: 4}});
  assert.ok(h.calls.slice(h.calls.indexOf(save) + 1, h.calls.indexOf(publication)).some(call => call.path === `${itemRoot}/line-1/versions?tenantId=t`));
  assert.equal(h.storage.has(`${itemKey}:pending`), false);
  assert.ok(h.get(node => node.props?.children === en.publishOnSave.published));
});

test('price version history shows commercial code snapshots as read-only text', async () => {
  const permissions = [readItem], company = {...refs.companies[0], permissions};
  const h = ui({child:true, permissions, company, locale:'en', handle: call => call.path.includes('/versions?')
    ? {items:[{...version, status:'PUBLISHED', commercial_category_code:'00Ac', commercial_family_code:'0F'}]}
    : childAPI(call)});
  await h.settle(); h.button('Details A1 · Oil · EA').props.onClick(); await h.settle();
  assert.ok(h.get(node => node.type === 'dt' && node.props.children === 'Commercial category'));
  assert.ok(h.get(node => node.type === 'dd' && node.props.children === '00Ac'));
  assert.ok(h.get(node => node.type === 'dd' && node.props.children === '0F'));
  assert.equal(h.button('Edit draft'), undefined);
  assert.equal(writes(h.calls).length, 0);
  h.unmount();
});

test('fresh company scope blocks publish without granting draft update', async () => {
  const permissions = [readItem, publish], company = {...refs.companies[0], permissions};
  const h = ui({child: true, permissions, company, locale: 'en', handle: call => call.path.startsWith('/pricing/lookups?') ? {...refs, companies: [{...company, permissions: [readItem]}]} : childAPI(call)});
  await h.settle(); h.button('Details A1 · Oil · EA').props.onClick(); await h.settle();
  assert.equal(h.button('Edit draft'), undefined);
  h.button('Publish version').props.onClick(); await h.settle(); await h.submit(); await h.settle();
  assert.equal(writes(h.calls).length, 0);
  assert.equal(h.storage.has(`${itemKey}:pending`), false);
});

test('stale item response keeps the old token; an accepted write with failed readback is not replayed', async () => {
  const permissions = [readItem, publish], company = {...refs.companies[0], permissions};
  const published: items.Version = {...version, status: 'PUBLISHED', published_at: '2026-07-01T12:00:00Z', published_by: 'u'};
  for (const stale of [true, false]) {
    let sent = false;
    const handle = (call: Call) => {
      if (call.path.startsWith('/pricing/lookups?')) return {...refs, companies: [company]};
      if (call.method === 'POST') {sent = true; if (stale) throw new ApiError('stale_version', 409); return {item: {...itemRow, version: 4}, version: published};}
      if (!stale && sent && call.path.startsWith(`${itemRoot}/line-1?`)) throw new ApiError('forbidden', 403);
      return childAPI(call);
    };
    const h = ui({child: true, permissions, company, locale: 'en', handle});
    await h.settle(); h.button('Details A1 · Oil · EA').props.onClick(); await h.settle(); h.button('Publish version').props.onClick(); await h.settle(); await h.submit(); await h.settle();
    assert.equal(writes(h.calls).length, 1);
    assert.equal(JSON.parse(h.storage.get(itemKey)!).editor.base.version, 3);
    assert.equal(h.storage.has(`${itemKey}:pending`), !stale);
    if (stale) {await h.submit(); assert.equal(writes(h.calls).length, 1);}
    else {
      h.unmount();
      const recovered = ui({child: true, permissions, company, locale: 'en', storage: h.storage, handle: call => call.path.startsWith(`${itemRoot}/line-1?`) ? {...itemRow, version: 4} : call.path.startsWith(`${itemRoot}/line-1/versions?`) ? {items: [published]} : childAPI(call)});
      await recovered.settle(); await recovered.button(en.pricing.review).props.onClick(); await recovered.settle(); recovered.button(en.pricing.acknowledge).props.onClick(); await recovered.settle();
      assert.equal(writes(recovered.calls).length, 0);
      assert.equal(h.storage.has(`${itemKey}:pending`), false);
    }
  }
});

test('date arithmetic and quantity rules reject invalid or duplicate thresholds and preserve zero prices', () => {
  assert.equal(items.shiftPriceDate('2028-02-29', 1), '2028-03-01');
  assert.equal(items.shiftPriceDate('2027-02-29', 0), null);
  assert.equal(items.shiftPriceDate('9999-12-31', 1), null);
  assert.equal(items.validTiers([tier]), true);
  assert.equal(items.validTiers([tier, {...tier, minimum_quantity: '0,000000'}]), false);
  assert.equal(items.validTiers([{...tier, price_quantity: '0'}]), false);
  assert.equal(items.validTiers([{...tier, price: '1e-6'}]), false);
  assert.equal(items.validTiers([{...tier, price: '10000000000000'}]), false);
  assert.deepEqual(items.itemCommand(itemRoot, {kind: 'remove', base: itemRow, dates: items.versionDates(), tiers: []}), {method: 'DELETE', path: `${itemRoot}/line-1?expectedVersion=3`});
  assert.deepEqual(items.itemCommand(itemRoot, {kind: 'clone', base: itemRow, source: version, dates: {from: '2027-07-01', through: ''}, tiers: [tier]})?.body, {expectedVersion: 3, valid_from: '2027-07-01', valid_to: null});
});

test('localized errors cover Phase 2 backend validation and eligibility', () => {
  const files = ['../PricingManagement/PriceListItem', '../PricingManagement/PricingItemStore', '../PricingManagement/PricingItemInput', '../PricingManagement/PricingItemEndpoints', 'CatalogPricingEligibilityReader'];
  const source = files.map(name => readFileSync(new URL(`../../backend/Modules/Catalog/${name}.cs`, import.meta.url), 'utf8')).join('\n');
  const codes = [...new Set([...source.matchAll(/"(pricing_[a-z_]+)"/g)].map(match => match[1]))];
  assert.ok(codes.length >= 13);
  assert.deepEqual(Object.keys(it.pricingItems).sort(), Object.keys(en.pricingItems).sort());
  for (const code of codes) for (const locale of [it, en]) assert.ok((locale.pricingItems as Record<string, string>)[code] || (locale.pricing as Record<string, string>)[code] || (locale.pricingPolicy as Record<string, string>)[code], code);
});


test('legacy recovered classification choices cannot enter new per-version commands', () => {
  const draft: items.Editor = {kind: 'edit', base: itemRow, source: version, dates: items.versionDates(version), tiers: [tier]};
  const recovered = {...draft, classifications: [{id:'cat', code:'CAT', name:'Category', type:'DISCOUNT_CATEGORY', status:'ACTIVE'} as const]};
  assert.ok(!Object.hasOwn(items.itemCommand(itemRoot, recovered)!.body!, 'pricing_group_ids'));
  assert.ok(!Object.hasOwn(items.itemCommand(itemRoot, {...recovered, kind:'add'})!.body!, 'pricing_group_ids'));
  assert.ok(!Object.hasOwn(items.itemCommand(itemRoot, {...recovered, kind:'clone'})!.body!, 'pricing_group_ids'));
  const create = items.itemCommand(itemRoot, {...recovered, kind:'create', itemId:itemRow.item_id, unitId:itemRow.unit_of_measure_id});
  assert.ok(!JSON.stringify(create!.body).includes('pricing_group_ids'));
});

test('contextual chooser searches without preloading and creates the initial draft atomically', async () => {
  const permissions = [readItem, createItem], company = {...refs.companies[0], permissions};
  const created = {...itemRow, version: 1}, initial = {...version, tiers: [{...tier, price_quantity: '1'}]};
  let accepted = false;
  const h = ui({child: true, permissions, company, locale: 'en', handle: call => {
    if (call.path.startsWith(`${itemRoot}/options?`)) return result([{id: itemRow.item_id, code: 'A1', name: 'Oil', units: [{id: itemRow.unit_of_measure_id, code: 'EA', name: 'Each'}]}]);
    if (call.path.startsWith('/pricing/lookups?')) return {...refs, companies: [company]};
    if (call.method === 'POST') {accepted = true; return {item: created, version: initial};}
    if (accepted && call.path.startsWith(`${itemRoot}/line-1?`)) return created;
    if (accepted && call.path.startsWith(`${itemRoot}/line-1/versions?`)) return {items: [initial]};
    return childAPI(call);
  }});
  await h.settle(); h.button('Add item').props.onClick(); await h.settle();
  assert.equal(h.calls.filter(call => call.path.startsWith(`${itemRoot}/options?`)).length, 0);
  assert.ok(h.byId('pricing-version-from'));
  h.byId('pricing-item-option-search').props.onSearchChange('OEM-001'); await h.settle();
  const picker = h.byId('pricing-item-option-search').props;
  const options = await picker.load({search: picker.search, page: picker.page, pageSize: 25, signal: new AbortController().signal});
  assert.ok(h.calls.some(call => call.path.startsWith(`${itemRoot}/options?`) && new URLSearchParams(call.path.split('?')[1]).get('search') === 'OEM-001'));
  picker.onSelect(options.items[0]); await h.settle();
  assert.equal(h.byId('pricing-item-unit').props.value, itemRow.unit_of_measure_id);
  h.byId('pricing-version-from').props.onChange({target: {value: '2026-07-01'}}); await h.settle();
  h.byId('pricing-version-through').props.onChange({target: {value: '2026-12-31'}}); await h.settle();
  h.get(node => node.props?.['aria-label'] === 'Price 1').props.onChange({target: {value: '0'}}); await h.settle();
  await h.submit(); await h.settle();
  await publicationChoice(h).props.onDecision(false); await h.settle();
  assert.deepEqual(payload(writes(h.calls)), [{path: `${itemRoot}?tenantId=t`, method: 'POST', body: {item_id: itemRow.item_id, unit_of_measure_id: itemRow.unit_of_measure_id, initial_version: {valid_from: '2026-07-01', valid_to: '2027-01-01', tiers: [{minimum_quantity: '0.000000', price: '0.000000', price_quantity: '1.000000'}]}}}]);
  assert.equal(h.storage.has(`${itemKey}:pending`), false);
});

function conditionDraft(criteria: (policy.Criterion & {item_pricing_family_id?: string})[]) {
  return new Map([[conditionsKey, JSON.stringify({group:'', search:'', page:1, draft:{kind:'create', tab:'criteria', name:'Discount', code:'D1', description:'', group:conditionGroup.id, version:{condition_type:'DISCOUNT', calculation_type:'PERCENTAGE', value:'5', priority:'0', valid_from:'2026-11-30', valid_to:null, criteria}}})]]);
}

const conditionEditor = (h: ReturnType<typeof ui>) => h.get(node => node.type?.name === 'EditorDialog');
const publicationChoice = (h: ReturnType<typeof ui>) => h.get(node => node.type?.name === 'PublishOnSave' && node.props.open);

test('condition Save opens a choice without writing; cancel preserves the draft and active tab', async () => {
  const storage = conditionDraft([policy.blankCriterion()]);
  const before = storage.get(conditionsKey);
  const h = ui({conditionMode: true, locale: 'en', permissions: ['read', 'create', 'publish'], storage, handle: () => result([])});
  await h.settle();
  await conditionEditor(h).props.onSubmit(); await h.settle();
  assert.equal(writes(h.calls).length, 0);
  assert.ok(publicationChoice(h));
  publicationChoice(h).props.onCancel(); await h.settle();
  assert.ok(!publicationChoice(h));
  assert.equal(storage.get(conditionsKey), before);
  assert.ok(h.get(node => node.props?.role === 'tab' && node.props['aria-selected'] && node.props.id?.endsWith('-tab-criteria')));
  assert.equal(writes(h.calls).length, 0);
  h.unmount();
});

test('commercial criteria query their brand and policy; selection stores the code while unmatched text also saves', async () => {
  const searchHit = {id:'00AB', code:'00AB', name:'00AB'};
  const h = ui({conditionMode:true, locale:'en', permissions:['read','create'], storage:conditionDraft([{...policy.blankCriterion(), brand_id:'brand/a'}]), handle: ({path, method}) => {
    if (path.startsWith(`${policyRoot}/options?`)) return result([searchHit]);
    if (method === 'POST' || path.startsWith(`${policyRoot}/conditions/created?`)) return {id:'created', version:1};
    if (path.startsWith(`${policyRoot}/conditions?`)) return result([]);
  }});
  const control = (label: string) => h.get(node => node.type?.name === 'CommercialCodeChoice' && node.props.label === label);
  await h.settle();
  const family = control('Commercial family');
  assert.equal(new URL(family.props.path, 'https://fixture').searchParams.get('kind'), 'commercial-families');
  family.props.onChange('  new-0f  '); await h.settle();
  const category = () => h.renderControl(control('Commercial category')).props;
  assert.equal(category().lookupEnabled, false);
  assert.equal(category().maxLength, 50);
  assert.equal(h.calls.some(call => call.path.includes('/options?')), false);
  category().onSearchChange('AB'); await h.settle();
  assert.equal(category().lookupEnabled, true);
  const signal = new AbortController().signal;
  const options = await category().load({search:'AB', page:2, pageSize:25, signal});
  const request = h.calls.find(call => call.path.startsWith(`${policyRoot}/options?`))!;
  assert.deepEqual(Object.fromEntries(new URL(request.path, 'https://fixture').searchParams), {kind:'commercial-categories', brandId:'brand/a', search:'AB', page:'2', pageSize:'25', tenantId:'t'});
  category().onSelect(options.items[0]); await h.settle();
  assert.equal(category().search, '00AB');
  assert.equal(category().lookupEnabled, false);
  assert.equal(writes(h.calls).length, 0);
  await h.get(node => node.type?.name === 'EditorDialog').props.onSubmit(); await h.settle();
  await publicationChoice(h).props.onDecision(false); await h.settle();
  assert.equal(writes(h.calls).length, 1);
  assert.deepEqual(payload(writes(h.calls)[0].body.initial_version.criteria), [{...policy.blankCriterion(), brand_id:'brand/a', commercial_category_code:'00AB', commercial_family_code:'new-0f'}]);
  assert.ok(h.calls.some(call => call.path.startsWith(`${policyRoot}/conditions/created?`) && call.method === 'GET'));
  h.unmount();
});

test('commercial criteria cannot save without a brand or silently downgrade a recovered UUID criterion', async () => {
  for (const [criterion, legacy] of [[{...policy.blankCriterion(), commercial_family_code:'F01'}, false], [{...policy.blankCriterion(), item_pricing_family_id:'old-id'}, true]] as const) {
    const h = ui({conditionMode:true, locale:'en', permissions:['read','create'], storage:conditionDraft([criterion]), handle: () => result([])});
    await h.settle();
    const control = h.get(node => node.type?.name === 'CommercialCodeChoice' && node.props.label === 'Commercial family');
    assert.equal(control.props.path, undefined);
    assert.equal(control.props.readOnly, legacy);
    const dialog = h.get(node => node.type?.name === 'EditorDialog');
    if (legacy) {
      assert.equal(dialog.props.onSubmit, undefined);
      assert.ok(h.get(node => typeof node.props?.children === 'string' && node.props.children.includes('retired group criteria')));
    } else {
      assert.equal(h.get(node => node.type?.name === 'RemoteChoice' && node.props.label === 'Brand').props.required, true);
      await dialog.props.onSubmit();
    }
    assert.equal(writes(h.calls).length, 0);
    assert.equal(h.calls.some(call => call.path.includes('/options?')), false);
    h.unmount();
  }
});

test('Price lists tile resets ordinary item recovery and preserves pending entries by user, tenant and list', () => {
  const other = items.itemRecoveryKey(key, 'p2');
  const external = items.itemRecoveryKey(pricing.pricingKey('u', 'elsewhere', pricing.pricingLists), row.id);
  const storage = new Map([[key, '{}'], [itemKey, '{}'], [`${itemKey}:pending`, '{}'], [other, '{}'], [external, '{}']]);
  const routes = ['pricing', pricing.pricingLists, pricing.pricingSettings].map(key => ({key, fields: []}));
  const w = harness('it', {0: account, 1: false, 5: routes, 6: 'pricing', 7: 't'}, undefined, storage);
  const tile = find(w.tree('default', {}), node => node.type === 'button' && find(node, child => child.type === 'h2' && child.props.children === 'Listini'));
  tile.props.onClick();
  assert.deepEqual([...storage.keys()], [key, itemKey, `${itemKey}:pending`, external]);
});
