import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import React from 'react';
import ts from 'typescript';
import {createTranslator} from 'next-intl';
import {partnerSearchParams} from '../lib/business-partner-search.ts';
import {parameters, referenceLabel} from '../lib/pricing-policy.ts';

import it from '../messages/it.json' with {type: 'json'};
import en from '../messages/en.json' with {type: 'json'};

const source = readFileSync(new URL('../components/pricing-policy-controls.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX}}).outputText;
const require = createRequire(import.meta.url);
function render(locale: 'it' | 'en', overrides: Record<string, unknown> = {}, api = async (..._args: unknown[]): Promise<unknown> => undefined) {
  const primitives = new Proxy({}, {get: (_, name) => {const component = () => null; Object.defineProperty(component, 'name', {value: name}); return component;}});
  const module = {exports: {} as any};
  const resolve = (name: string): any => {
    if (name === 'react') return {...React, useId: () => 'picker', useState: (value: unknown) => [value, () => {}], useCallback: (fn: unknown) => fn};
    if (name === 'next-intl') return {useTranslations: (namespace: keyof typeof it) => createTranslator({locale, messages: locale === 'it' ? it : en, namespace})};
    if (name.startsWith('@/components/ui/')) return primitives;
    if (name === '@/lib/business-partner-search') return {partnerSearchParams};
    if (name === '@/lib/pricing-policy') return {parameters, referenceLabel};
    if (name === '@/lib/api') return {api};
    if (name.startsWith('@/lib/')) return {};
    return require(name);
  };
  runInNewContext(code, {module, exports: module.exports, require: resolve});
  return module.exports.RemoteChoice({label: 'Manufacturer', path: '/lookup', scope: (path: string) => path, value: 'm1', selectedLabel: 'Acme', onChange: () => {}, ...overrides});
}

test('optional remote choice supplies its display label and localized clear action to the field', () => {
  for (const [locale, label] of [['it', it.pricingPolicy.clear], ['en', en.pricingPolicy.clear]] as const) {
    let changed: unknown = 'unchanged';
    const tree = render(locale, {onChange: (value: unknown) => {changed = value;}});
    assert.equal(tree.type.name, 'ServerSearch');
    assert.equal(tree.props.selectedLabel, 'Acme');
    assert.equal(tree.props.clearLabel, label);
    tree.props.onClear();
    assert.equal(changed, null);
  }
});

test('required, readonly and empty references expose no clear action', () => {
  for (const props of [{required: true}, {disabled: true}]) {
    assert.equal(render('it', props).props.onClear, undefined);
  }
  assert.equal(render('it', {value: null}).props.value, undefined);
});

test('advanced identity search uses the same scoped options endpoint as rapid search', async () => {
  const calls: unknown[][] = [];
  const page = {items: [{id: 'p1', code: 'BP-1', name: 'Acme'}], page: 2, pageSize: 20, total: 25};
  const path = '/pricing/price-list-assignments/options?companyId=c1&direction=PURCHASE&kind=partners&action=update';
  const control = render('en', {path, scope: (path: string) => `${path}&tenantId=t`, advancedPartnerSearch: true}, async (...args) => {calls.push(args); return page;});
  assert.equal(control.props.advanced?.profile, 'identity');

  const signal = new AbortController().signal;
  assert.equal(await control.props.advanced.load({criteria: {bpCode: ' BP-1 ', bpName: 'Acme', bpTaxId: 'IT 01.23'}, page: 2, pageSize: 20, signal}), page);
  await control.props.load({search: 'IT 01.23', page: 2, pageSize: 20, signal});
  assert.deepEqual(calls.map(([url, method, body, options]) => ({path: url, method, body, signal: (options as {signal: AbortSignal}).signal})), [
    {path: `${path}&bpCode=BP-1&bpName=Acme&bpTaxId=IT+01.23&page=2&pageSize=20&tenantId=t`, method: 'GET', body: undefined, signal},
    {path: `${path}&search=IT+01.23&page=2&pageSize=20&tenantId=t`, method: 'GET', body: undefined, signal},
  ]);
  assert.equal(render('en', {advancedPartnerSearch: true, disabled: true}).props.advanced, undefined);
  assert.equal(render('en').props.advanced, undefined);
});
