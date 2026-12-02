import test from 'node:test';
import assert from 'node:assert/strict';
import {find, harness, session} from './workspace-harness.ts';
import type {Resource} from '../lib/model.ts';

const resources: Resource[] = ['companies', 'countries', 'cities', 'currencies', 'permissions'].map(key => ({key, fields: [{name: 'is_enabled', type: 'boolean', required: false}]}));
const actor = {...session, permissions: resources.map(resource => `${resource.key}.read`)};
function workspace(key: string, storage = new Map<string, string>(), locale = 'en') {
  const location = {pathname: '/', search: `?view=${key}`};
  const history = {replaceState() {}, pushState() {}};
  const h = harness(locale, {}, (path: string) => path === '/session' ? actor : path === '/resources' ? resources : {items: [], total: 0}, storage,
    {location, history, addEventListener() {}, removeEventListener() {}}, true);
  const render = () => h.tree('default', {});
  const filter = () => {
    const node = find(render(), node => node.props?.['aria-label'] === (locale === 'it' ? 'Stato' : 'Status'));
    assert.ok(node, 'Status filter is rendered');
    return find(render(), node => node.props?.onValueChange && find(node, child => child.props?.['aria-label'] === (locale === 'it' ? 'Stato' : 'Status')));
  };
  async function mount() {for (let i = 0; i < 5; i++) {render(); await h.flush();}}
  const paths = () => h.apiCalls.filter(path => path.startsWith(`/data/${key}?`)).map(path => new URL(path, 'https://workspace.invalid').searchParams);
  return {mount, filter, render, paths, flush: h.flush};
}

for (const key of resources.map(resource => resource.key)) test(`${key} list defaults to all statuses on the API`, async () => {
  const h = workspace(key);
  await h.mount();
  assert.equal(h.paths().at(-1)?.get('status'), 'ALL');
  assert.equal(h.filter().props.value, 'ALL');
});

test('geography status persists through a reload and resets on menu entry', async () => {
  const storage = new Map<string, string>();
  const h = workspace('cities', storage, 'it');
  await h.mount();
  const options = find(h.filter(), node => node.props?.value === 'ALL' && !node.props?.onValueChange);
  assert.equal(options?.props.children, 'Tutti gli stati');
  h.filter().props.onValueChange('INACTIVE');
  await h.mount();
  assert.equal(h.paths().at(-1)?.get('status'), 'INACTIVE');
  assert.equal(h.paths().at(-1)?.get('page'), '1');
  const reload = workspace('cities', storage, 'it');
  await reload.mount();
  assert.equal(reload.paths()[0]?.get('status'), 'INACTIVE');
  assert.equal(reload.filter().props.value, 'INACTIVE');
  const nav = find(reload.render(), node => typeof node.props?.navigate === 'function');
  assert.ok(nav, 'workspace menu is mounted');
  nav.props.navigate('cities');
  await reload.mount();
  assert.equal(reload.paths().at(-1)?.get('status'), 'ALL');
  reload.filter().props.onValueChange('ALL');
  await reload.mount();
  assert.equal(reload.paths().at(-1)?.get('status'), 'ALL');
});
