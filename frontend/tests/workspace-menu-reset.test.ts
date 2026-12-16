import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {clearCompanyTaxDrafts} from '../lib/company-tax.ts';
import * as model from '../lib/model.ts';
import {pricingKey, resetPricing} from '../lib/pricing.ts';
import {resetPricingItems} from '../lib/pricing-items.ts';
import {resetStructureArea, structureKey} from '../lib/document-structure.ts';

function harness(active: string, extraPermissions: string[] = []) {
  const source = readFileSync(new URL('../components/workspace.tsx', import.meta.url), 'utf8');
  const file = ts.createSourceFile('workspace.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let navigation: ts.FunctionDeclaration | undefined;
  let visibility: ts.FunctionDeclaration | undefined;
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'navigate') navigation = node;
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'canOpenResource') visibility = node;
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(navigation, 'navigate exists');
  assert.ok(visibility, 'shared route guard exists');
  const code = ts.transpileModule(`${visibility.getText(file)}\n${navigation.getText(file)}\nmodule.exports = navigate;`, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText;
  const state: Record<string, unknown> = {active, editor: 'open', deleting: 'open', profileOpen: true, resetUser: 'open', search: 'abc', query: 'abc', page: 3, listStatus: 'INACTIVE', notice: 'notice', error: 'error', partnerWorkspaceVersion: 0, workspaceVersion: 0};
  const history: string[] = [], recoveries: string[] = [];
  const saved = new Map<string, string>();
  const storage = {get length() {return saved.size;}, key: (i: number) => [...saved.keys()][i] ?? null, getItem: (key: string) => saved.get(key) ?? null, removeItem: (key: string) => {saved.delete(key);}};
  const context: Record<string, unknown> = {...model, clearCompanyTaxDrafts, sessionStorage: storage, pricingKey, resetPricing: (key: string) => resetPricing(key, storage), resetPricingItems: (key: string) => resetPricingItems(key, storage as Storage), module: {exports: null}, active, editor: {resource: {key: active}}, clearRecordRecovery: () => {}, clearProfileRecovery: () => {}, session: {id: 'user',isSuperAdmin:false,tenantId:'tenant',permissions:['companies.read','business-partner-numbering.read','pricing.determination.simulate']}, tenant: 'tenant', window: {location: {pathname: '/'}, history: {pushState: (_a: unknown, _b: unknown, url: string) => history.push(url)}}, resetBusinessPartnerRecovery: () => recoveries.push('reset'), resetBusinessPartnerNumberingRecovery: () => recoveries.push('numbering')};
  for (const key of Object.keys(state)) context[`set${key[0].toUpperCase()}${key.slice(1)}`] = (value: unknown) => {state[key] = typeof value === 'function' ? value(state[key]) : value;};
  Object.assign(context,{resetStructureArea,documentTypeId:'',setDocumentTypeId:(value: string) => {state.documentTypeId = value;}});
  (context.session as model.Session).permissions.push(...extraPermissions);
  runInNewContext(code, context);
  return {navigate: (context.module as {exports: (key: string) => void}).exports, state, history, recoveries, saved};
}

test('menu navigation closes workspace dialogs and clears filters even on the current view', () => {
  const h = harness('companies');
  h.navigate('companies');
  assert.equal(h.state.editor, null);
  assert.equal(h.state.deleting, null);
  assert.equal(h.state.profileOpen, false);
  assert.equal(h.state.resetUser, null);
  assert.equal(h.state.search, '');
  assert.equal(h.state.query, '');
  assert.equal(h.state.page, 1);
  assert.equal(h.state.listStatus, 'ALL');
  assert.equal(h.state.error, '');
  assert.deepEqual(h.history, []);
});


test('reselecting numbering remounts its local editor state', () => {
  const h = harness('business-partner-numbering');
  h.navigate('business-partner-numbering');
  assert.equal(h.state.workspaceVersion, 1);
  assert.deepEqual(h.recoveries,['numbering']);
  const source = readFileSync(new URL('../components/workspace.tsx', import.meta.url), 'utf8');
  assert.match(source, /<BusinessPartnerNumbering key=\{`\$\{tenant\}:\$\{workspaceVersion\}`} /);
});

test('menu re-entry clears only the current user and tenant simulator draft', () => {
  for (const route of ['pricing', 'pricing-simulator']) {
    const h = harness('pricing-simulator');
    const own = pricingKey('user', 'tenant', 'pricing-simulator');
    const others = [pricingKey('other', 'tenant', 'pricing-simulator'), pricingKey('user', 'other', 'pricing-simulator')];
    for (const key of [own, ...others]) h.saved.set(key, '{"quantity":"7"}');
    h.navigate(route);
    assert.equal(h.state.active, route);
    assert.equal(h.state.workspaceVersion, 1);
    assert.deepEqual([...h.saved.keys()], others);
  }
});

test('menu re-entry resets typed drafts only for the selected document area and tenant', () => {
  const h = harness('sales-documents',['document-structure.preview']);
  const own = [structureKey('user','tenant','sales'), structureKey('user','tenant','sales','order'), structureKey('user','tenant','sales','invoice')];
  const others = [structureKey('user','other','sales','order'), structureKey('user','tenant','purchases','order')];
  for (const key of [...own, ...others]) h.saved.set(key,'{}');
  h.navigate('sales');
  assert.equal(h.state.active,'sales');
  assert.equal(h.state.workspaceVersion,1);
  assert.deepEqual([...h.saved.keys()],others);
});
