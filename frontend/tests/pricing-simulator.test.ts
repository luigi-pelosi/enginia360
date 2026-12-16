import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import React from 'react';
import ts from 'typescript';
import {createTranslator} from 'next-intl';
import * as lib from '../lib/pricing-simulator.ts';
import * as model from '../lib/model.ts';
import * as pricing from '../lib/pricing.ts';
import * as taxRules from '../lib/tax-rules.ts';
import {api, ApiError} from '../lib/api.ts';
import {referenceLabel} from '../lib/pricing-assignments.ts';
import {find, session} from './workspace-harness.ts';
import en from '../messages/en.json' with {type: 'json'};
import it from '../messages/it.json' with {type: 'json'};

const option = (id: string, name = id) => ({id, name});
const simulateGrant = 'pricing.determination.simulate', traceGrant = 'pricing.determination.trace';
const actor = {...session, tenantId: 't', permissions: [simulateGrant, traceGrant]};
const company = {...option('company'), permissions: [simulateGrant, traceGrant]};
const draft: lib.SimulatorDraft = {...lib.initialSimulation, company, item: option('item'), unit: option('unit', 'Each'), partner: option('partner'), currency: option('EUR'), quantity: '9999999999999,123456', date: '2026-12-01', trace: true};
const resolved: lib.SimulationResult = {
  status: 'RESOLVED', currency_code: 'EUR', base_price: {price_list_assignment_id: null, price_list_code: 'FLEET', price_list_item_version_id: 'version', price_basis: 'NET', price: '0.000000', price_quantity: '1.000000', minimum_quantity: '10.000000'},
  pricing_policy: {resolution_mode: 'EXPLICIT_NO_POLICY'}, resolved_conditions: [
    {condition_version_id: 'c2', group_code: 'B', sequence: 20, condition_code: 'PARTS', condition_type: 'DISCOUNT', calculation_type: 'PERCENTAGE', calculation_base: 'RUNNING_PRICE', value: '12.125000'},
    {condition_version_id: 'c1', group_code: 'A', sequence: 10, condition_code: 'FLEET', condition_type: 'DISCOUNT', calculation_type: 'PERCENTAGE', calculation_base: 'BASE_PRICE', value: '13.000000'},
  ], trace: [{stage: 'BASE_PRICE', code: 'BASE_PRICE_SELECTED', reference: 'a0b1c2d3-0000-0000-0000-b0b1b2b3b4b5'}],
};

test('simulation DTO sends only transaction facts and exact decimal strings; dates and positive quantities are explicit', () => {
  assert.deepEqual(lib.simulationRequest(draft, true), {company_id: 'company', direction: 'SALE', currency_code: 'EUR', business_partner_id: 'partner', item_id: 'item', unit_of_measure_id: 'unit', pricing_date: '2026-12-01', quantity: '9999999999999.123456', include_trace: true});
  assert.equal(lib.simulationRequest(draft, false)?.include_trace, undefined);
  for (const change of [{date: ''}, {date: '2026-02-29'}, {quantity: '0.000000'}, {quantity: '1e2'}, {quantity: '1.0000001'}, {quantity: '10000000000000'}, {unit: null}, {partner: null}]) assert.equal(lib.simulationRequest({...draft, ...change}, true), null, JSON.stringify(change));
  assert.equal(lib.exactDisplay('9999999999999.123456', 'it'), '9.999.999.999.999,123456');
});

test('context edits invalidate dependent choices; storage selections do not carry company permissions', () => {
  const selected = lib.selectOption(company);
  assert.equal(Object.hasOwn(selected, 'permissions'), false);
  for (const change of [{company: option('new')}, {direction: 'PURCHASE'}] satisfies Partial<lib.SimulatorDraft>[]) {
    const next = lib.updateSimulation(draft, change);
    assert.deepEqual([next.partner, next.item, next.unit, next.currency, next.trace], [null, null, null, null, false]);
    assert.equal(next.date, draft.date);
  }
  assert.equal(lib.updateSimulation(draft, {item: option('new')}).unit, null);
  assert.equal(lib.canTrace(actor, {...company, permissions: [simulateGrant]}), false);
  assert.equal(lib.canTrace({...actor, permissions: [simulateGrant]}, company), false);
  assert.equal(lib.canTrace(actor, company), true);
});

const source = readFileSync(new URL('../components/pricing-simulator.tsx', import.meta.url), 'utf8');
const compile = (source: string) => ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText;
const code = compile(source);
const calculationCode = compile(readFileSync(new URL('../components/pricing-simulation-calculation.tsx', import.meta.url), 'utf8'));
const require = createRequire(import.meta.url);
const deferred = <T,>() => {let resolve!: (v: T) => void; const promise = new Promise<T>(done => {resolve = done;}); return {promise, resolve};};
function view(locale: 'it' | 'en' = 'en', stored: lib.SimulatorDraft = draft, selected = company, identity = actor) {
  const state: any[] = [], refs: any[] = [];
  const calls: {path: string; method: string; body: any; options: any}[] = [];
  const paths: string[] = [];
  const next = deferred<unknown>();
  const storage = new Map<string, lib.SimulatorDraft>();
  let slot = 0, ref = 0, saved = stored;
  let fresh = identity, freshCompany = selected, refusal: Error | undefined;
  const names = new Proxy({}, {get: (_target, name) => {const stub = () => null; Object.defineProperty(stub, 'name', {value: name}); return stub;}});
  const page = (items: lib.Option[]) => ({items, page: 1, total: items.length, pageSize: 25});
  const controls = {
    ...Object.fromEntries(['Choice', 'Field', 'Paging', 'RemoteChoice'].map(name => [name, (names as any)[name]])),
    useRead: (_scope: unknown, path?: string) => {
      if (!path) return undefined;
      paths.push(path);
      const kind = new URL(path, 'https://test.invalid').searchParams.get('kind');
      return {data: page(kind === 'companies' ? [selected] : kind === 'currencies' ? [option('EUR')] : [option('unit')])};
    },
    useRecovery: (key: string) => [saved, (patch: Partial<lib.SimulatorDraft>) => {saved = {...saved, ...patch}; storage.set(key, saved);}],
  };
  const module = {exports: {} as any};
  const calculationModule = {exports: {} as any};
  const load = (name: string): any => {
    if (name === 'react') return {...React, useEffect() {}, useRef: (v: unknown) => refs[ref++] ??= {current: v}, useState: (v: unknown) => {
      const i = slot++; if (!(i in state)) state[i] = v; return [state[i], (n: unknown) => {state[i] = typeof n === 'function' ? n(state[i]) : n;}];
    }};
    if (name === 'next-intl') return {useLocale: () => locale, useTranslations: (namespace: 'pricingSimulator' | 'taxSimulator' | 'taxCalculation' | 'app') => createTranslator({locale, messages: locale === 'it' ? it : en, namespace})};
    if (name === '@/components/pricing-policy-controls') return controls;
    if (name.startsWith('@/components/ui/')) return names;
    if (name === '@/lib/pricing-simulator') return lib;
    if (name === '@/lib/tax-rules') return taxRules;
    if (name === '@/components/pricing-simulation-calculation') return calculationModule.exports;
    if (name === '@/lib/model') return model;
    if (name === '@/lib/pricing') return pricing;
    if (name === '@/lib/pricing-assignments') return {referenceLabel};
    if (name === '@/lib/api') return {ApiError, api: async (path: string, method: string, body: unknown, options: unknown) => {
      calls.push({path, method, body, options});
      if (path === '/session') return fresh;
      if (path.startsWith('/tax/')) return {permissions: taxPermissions};
      if (method === 'GET') return page([freshCompany]);
      if (refusal) throw refusal;
      return next.promise;
    }};
    return require(name);
  };
  let taxPermissions = ['simulate'];
  runInNewContext(calculationCode, {module: calculationModule, exports: calculationModule.exports, URLSearchParams, require: load});
  runInNewContext(code, {module, exports: module.exports, AbortController, require: load});
  const errors: unknown[] = [];
  const tree = (s = identity) => {slot = ref = 0; return module.exports.PricingSimulator({session: s, tenant: 't', scope: (path: string) => `${path}${path.includes('?') ? '&' : '?'}tenantId=t`, heading: 'Heading', parentBack: 'Back to Pricing', onError: (reason: unknown) => {errors.push(reason); return 'Request refused';}});};
  return {tree, paths, calls, errors, storage, next, denyFiscal: () => {taxPermissions = [];}, calculationOutcome: calculationModule.exports.PricingCalculationOutcome, outcome: module.exports.SimulationOutcome, loseTrace: () => {freshCompany = {...company, permissions: [simulateGrant]};}, loseSimulate: () => {fresh = {...actor, permissions: []};}, setFreshCompany: (value: typeof company) => {freshCompany = value;}, reject: (error: Error) => {refusal = error;}};
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const submit = (tree: any) => find(tree, node => node.type === 'form').props.onSubmit({preventDefault() {}});
const outcome = (tree: any) => find(tree, node => node.type?.name === 'SimulationOutcome');
const text = (node: any): string => Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'string' || typeof node === 'number' ? String(node) : node && typeof node === 'object' ? text(node.props?.children) : '';

const calculateGrant = 'pricing.calculation.simulate', breakdownGrant = 'pricing.calculation.breakdown.read';
const calculator = {...actor, permissions: [...actor.permissions, calculateGrant, breakdownGrant]};
const calculationCompany = {...company, permissions: [...company.permissions, calculateGrant, breakdownGrant]};
const calculateButton = (tree: any) => find(tree, node => node.type?.name === 'Button' && node.props.children === 'Simulate calculation');

test('Phase 6 is an explicit single POST with fresh selected-company authority and no submitted result in the DTO', async () => {
  const ui = view('en', draft, calculationCompany, calculator);
  const button = calculateButton(ui.tree());
  assert.ok(button && !button.props.disabled);
  button.props.onClick(); button.props.onClick(); await tick();
  assert.deepEqual(ui.calls.map(call => call.method), ['GET', 'GET', 'POST']);
  assert.equal(ui.calls[2].path, '/pricing/calculation/simulate?tenantId=t');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.calls[2].body)), {pricing: lib.simulationRequest(draft, true)});
  assert.equal(view('en', draft, company, calculator).calls.length, 0);
  assert.equal(calculateButton(view('en', draft, company, calculator).tree()), undefined);
  assert.equal(calculateButton(view('en', draft, calculationCompany, actor).tree()), undefined);
  const limited = view('en', draft, {...calculationCompany, permissions: [simulateGrant, traceGrant, calculateGrant]}, calculator);
  calculateButton(limited.tree()).props.onClick(); await tick();
  assert.equal(limited.calls.at(-1)?.body.pricing.include_trace, undefined);
  const revoked = view('en', draft, calculationCompany, calculator);
  revoked.setFreshCompany(company);
  calculateButton(revoked.tree()).props.onClick(); await tick();
  assert.equal(revoked.calls.some(call => call.method === 'POST'), false);
});

const calculated: lib.PricingCalculation = {
  status: 'CALCULATED', determination: resolved,
  commercial: {currency_code: 'EUR', price_basis: 'NET', base_unit_price: '95.000000', effective_unit_price: '78.517500',
    base_line_amount: '950.00', total_discount_amount: '164.82', total_surcharge_amount: '0.00', commercial_amount: '785.18',
    equivalent_discount_percentage: '17.350000', applied_conditions: [{condition_version_id: 'p', group_code: 'B', sequence: 20,
      condition_code: 'PROMOTIONAL_DISCOUNT', condition_type: 'DISCOUNT', calculation_base: 'RUNNING_PRICE', rate: '5.000000', adjustment_amount: '-41.32'}]},
  tax: null, snapshot: {schema_version: 1, determination: {trace: ['redacted trace']}, context: {quantity: '10.000000'}},
};
const calculationOutcome = (tree: any) => find(tree, node => node.type?.name === 'PricingCalculationOutcome');

test('calculation renders exact amounts and hides snapshot, conditions and trace after breakdown revocation', async () => {
  const ui = view('en', draft, calculationCompany, calculator);
  calculateButton(ui.tree()).props.onClick(); await tick();
  ui.next.resolve(calculated); await tick();
  const props = calculationOutcome(ui.tree()).props;
  const markup = text(ui.calculationOutcome(props));
  assert.match(markup, /785\.18 EUR/);
  assert.match(markup, /17\.350000%/);
  assert.match(markup, /PROMOTIONAL_DISCOUNT.*-41\.32 EUR/);
  assert.match(markup, /Calculation snapshot.*schema_version/s);
  assert.doesNotMatch(markup, /redacted trace/);
  const noBreakdown = {...calculator, permissions: calculator.permissions.filter(code => code !== breakdownGrant)};
  const revoked = ui.tree(noBreakdown);
  assert.equal(outcome(revoked).props.showTrace, false);
  assert.equal(outcome(revoked).props.showConditions, false);
  assert.doesNotMatch(text(ui.calculationOutcome(calculationOutcome(revoked).props)), /PROMOTIONAL_DISCOUNT|Calculation snapshot/);
  assert.equal(ui.storage.size, 0);
  find(ui.tree(), n => n.type?.name === 'Field' && n.props.label === 'Q.ty').props.onChange('10');
  assert.equal(calculationOutcome(ui.tree()), undefined);
  const restored = view('en', ui.storage.get(pricing.pricingKey(actor.id, 't', lib.simulator))!, calculationCompany, calculator);
  assert.equal(calculationOutcome(restored.tree()), undefined);
  assert.deepEqual(restored.calls, []);
});

test('fiscal calculation sends scoped raw facts, shows server fiscal totals, and refuses a missing company tax grant', async () => {
  const fiscal = {...lib.emptyFiscalDraft, tax_type_id: 'vat', tax_date: '2026-12-02', partner_acting_as_taxable_person: false,
    transaction_facts: {...lib.emptyFiscalDraft.transaction_facts, special_tax_treatment: 'NONE' as const, rate: '999'}, taxResult: {rate: '999'}};
  const fiscalActor = {...calculator, permissions: [...calculator.permissions, 'tax-determination.read', 'tax-determination.simulate', 'tax-calculation.read',
    'tax-calculation.simulate', 'company-tax-configurations.read', 'catalog-items.read', 'business-partners.read', 'tax-item-profiles.read', 'tax-partner-profiles.read']};
  const ui = view('en', {...draft, fiscal}, calculationCompany, fiscalActor);
  calculateButton(ui.tree()).props.onClick(); await tick();
  assert.deepEqual(ui.calls.map(call => call.path).slice(2), [
    '/tax/determination-lookups?company_id=company&date=2026-12-02&tax_type_id=vat&tenantId=t',
    '/tax/calculation-policy?company_id=company&currency=EUR&tenantId=t', '/pricing/calculation/simulate?tenantId=t',
  ]);
  const body = ui.calls.at(-1)!.body;
  assert.equal(body.tax_context.operation_type, 'SALE');
  assert.equal(body.tax_context.business_partner_id, 'partner');
  assert.equal(body.tax_context.partner_acting_as_taxable_person, false);
  assert.equal(body.tax_context.transaction_facts.ordinary_vat_territory_confirmed, null);
  assert.equal(body.tax_context.transaction_facts.special_tax_treatment, 'NONE');
  assert.doesNotMatch(JSON.stringify(body), /taxResult|"rate"|draft_version_ids/);
  ui.next.resolve({...calculated, tax: {lines: [{taxRate: '22.000000', taxableAmount: '785.18', taxAmount: '172.74', invoiceTaxAmount: '172.74', grossAmount: '957.92'}],
    totals: {amountPayable: '957.92'}, summaries: []}}); await tick();
  assert.match(text(ui.calculationOutcome(calculationOutcome(ui.tree()).props)), /Taxable amount 785\.18 EUR.*Tax amount 172\.74 EUR.*Amount payable 957\.92 EUR/);
  const denied = view('en', {...draft, fiscal}, calculationCompany, fiscalActor);
  denied.denyFiscal(); calculateButton(denied.tree()).props.onClick(); await tick();
  assert.equal(denied.calls.some(call => call.method === 'POST'), false);
  assert.equal((denied.errors[0] as ApiError).status, 403);
});

test('Phase 6 422 shows a localized stage and does not leave a successful preview', async () => {
  const ui = view('en', draft, calculationCompany, calculator);
  const details = {code: 'INVALID_ROUNDING_POLICY', stage: 'COMMERCIAL'};
  ui.reject(new ApiError(details.code, 422, undefined, details));
  calculateButton(ui.tree()).props.onClick(); await tick();
  assert.match(text(ui.calculationOutcome(calculationOutcome(ui.tree()).props)), /Commercial calculation · Rounding settings are unavailable/);
  assert.equal(outcome(ui.tree()), undefined);
});

test('Phase 6 commercial failures have matching, nonblank messages in both locales', () => {
  const codes = ['INVALID_ROUNDING_POLICY', 'INVALID_CALCULATION_INPUT', 'INVALID_PRICE_QUANTITY', 'NEGATIVE_EFFECTIVE_PRICE',
    'INVALID_CONDITION_SEQUENCE', 'UNSUPPORTED_CALCULATION_TYPE', 'INVALID_CONDITION_VALUE', 'DECIMAL_OVERFLOW',
    'TAX_CALCULATION_FAILED', 'TAX_INCLUSIVE_CALCULATION_UNSUPPORTED'] as const;
  for (const code of codes) for (const messages of [en.pricingSimulator, it.pricingSimulator]) {
    assert.ok(messages[code].trim());
    assert.notEqual(messages[code], code);
  }
});

test('the workspace scopes server lookups, renders gated trace and sends one simulation only on submit', async () => {
  const ui = view();
  const tree = ui.tree();
  assert.ok(find(tree, n => n.type?.name === 'Switch'));
  assert.equal(ui.calls.length, 0);
  assert.ok(ui.paths.includes('/pricing/determination/lookups?kind=companies&companyId=company&page=1&pageSize=1'));
  assert.ok(ui.paths.includes('/pricing/determination/lookups?kind=units&companyId=company&direction=SALE&itemId=item&page=1&pageSize=25'));
  assert.equal(find(tree, n => n.type?.name === 'RemoteChoice' && n.props.label === 'Business partner').props.path, '/pricing/determination/lookups?kind=partners&companyId=company&direction=SALE');
  assert.equal(find(tree, n => n.type?.name === 'RemoteChoice' && n.props.label === 'Business partner').props.advancedPartnerSearch, true);
  assert.equal(find(tree, n => n.type?.name === 'RemoteChoice' && n.props.path.includes('kind=items')).props.advancedPartnerSearch, undefined);
  submit(tree); submit(tree);
  await tick();
  assert.deepEqual(ui.calls.map(c => [c.method, c.path]), [['GET','/session'], ['GET','/pricing/determination/lookups?kind=companies&companyId=company&page=1&pageSize=1&tenantId=t'], ['POST','/pricing/determination/simulate?tenantId=t']]);
  assert.deepEqual(ui.calls[2].body, lib.simulationRequest(draft, true));
  ui.next.resolve(resolved); await tick();
  assert.equal(outcome(ui.tree()).props.result, resolved);
  assert.equal(ui.storage.size, 0);
  const markup = text(ui.outcome(outcome(ui.tree()).props));
  assert.match(markup, /0\.000000 EUR/);
  assert.match(markup, /Company default price list/);
  assert.match(markup, /No policy by assignment/);
  assert.match(markup, /PARTS.*FLEET/);
  assert.match(markup, /Base price selected/);
  assert.doesNotMatch(markup, /a0b1c2d3/);
});

test('changing or restoring a draft neither leaks a previous result nor replays an in-flight simulation', async () => {
  const ui = view('it');
  const tree = ui.tree();
  submit(tree); await tick();
  find(ui.tree(), n => n.type?.name === 'Field' && n.props.label === 'Q.tà').props.onChange('7');
  assert.equal(ui.calls.at(-1)?.options.signal.aborted, true);
  ui.next.resolve(resolved); await tick();
  assert.equal(outcome(ui.tree()), undefined);
  const saved = ui.storage.get(pricing.pricingKey(actor.id, 't', lib.simulator))!;
  assert.equal(saved.quantity, '7');
  const restored = view('it', saved);
  assert.equal(find(restored.tree(), n => n.type?.name === 'Field' && n.props.label === 'Q.tà').props.value, '7');
  assert.deepEqual(restored.calls, []);
});

test('fresh authorization refuses revoked simulation and trace, and a non-traced result cannot disclose trace', async () => {
  for (const revoke of ['loseSimulate', 'loseTrace'] as const) {
    const ui = view(); ui[revoke](); submit(ui.tree()); await tick();
    assert.equal(ui.calls.some(c => c.method === 'POST'), false);
    assert.equal((ui.errors[0] as ApiError).status, 403);
  }
  const ui = view('en', draft, {...company, permissions: [simulateGrant]});
  assert.equal(find(ui.tree(), n => n.type?.name === 'Switch'), undefined);
  submit(ui.tree()); await tick();
  assert.equal(ui.calls.at(-1)?.body.include_trace, undefined);
  ui.next.resolve(resolved); await tick();
  const props = outcome(ui.tree()).props;
  assert.equal(props.showTrace, false);
  assert.doesNotMatch(text(ui.outcome(props)), /Decision trace/);
});

test('opt-in shared transport retains typed 422 decisions and localized trace but never opens it without permission', async () => {
  const details = {status: 'UNRESOLVED', code: 'BASE_PRICE_NOT_FOUND', trace: [{stage: 'BASE_PRICE', code: 'BASE_PRICE_MISSING'}]};
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (input, init) => {
      if (input === '/api/auth/csrf') return Response.json({token: 'test-csrf'});
      assert.equal(init?.method, 'POST');
      assert.equal(new Headers(init?.headers).get('X-CSRF-TOKEN'), 'test-csrf');
      return Response.json(details, {status: 422});
    };
    await assert.rejects(api(lib.simulationPath, 'POST', {}), e => e instanceof ApiError && e.details === undefined);
    let captured: ApiError | undefined;
    await assert.rejects(api(lib.simulationPath, 'POST', {}, {captureUnprocessable: true}), e => {captured = e as ApiError; assert.deepEqual(captured.details, details); return true;});
    const ui = view('it'); ui.reject(captured!); submit(ui.tree()); await tick();
    const props = outcome(ui.tree()).props;
    assert.match(text(ui.outcome(props)), /Nessun prezzo base valido.*Nessun prezzo applicabile/);
    assert.doesNotMatch(text(ui.outcome({...props, showTrace: false})), /Traccia decisionale/);
    assert.equal(ui.errors.length, 0);
  } finally {globalThis.fetch = originalFetch;}
});

test('simulator locales cover backend decision errors, trace events and permission labels', () => {
  const source = readFileSync(new URL('../../backend/Modules/PricingManagement/Determination/DeterminationModels.cs', import.meta.url), 'utf8');
  assert.deepEqual(Object.keys(en.pricingSimulator).sort(), Object.keys(it.pricingSimulator).sort());
  for (const enumeration of ['DeterminationError', 'PricingTraceCode', 'PolicyResolutionMode']) {
    const body = source.match(new RegExp(`enum ${enumeration}\\s*\\{([^}]+)\\}`))?.[1];
    assert.ok(body);
    for (const key of body.match(/[A-Z][A-Z_]+/g)!) for (const messages of [en.pricingSimulator, it.pricingSimulator]) assert.ok((messages as Record<string, string>)[key]?.trim(), key);
  }
  for (const action of ['execute', 'simulate', 'trace']) {
    const code = `pricing.determination.${action}`;
    assert.match(model.permissionLabel({id: code, code}, en), /^Pricing Simulator · /);
    assert.match(model.permissionLabel({id: code, code}, it), /^Simulatore pricing · /);
  }
});
