import test from 'node:test';
import assert from 'node:assert/strict';
import {partnerHarness, session, find} from './business-partner-harness.ts';

const scope = (path: string) => path;
const onError = (error: Error) => error.message;
const props = {session: {...session, permissions: ['business-partners.read', 'business-partner-companies.read']}, scope, onError};
const select = (tree: any, id: string): any => {
  const match = (n: any) => typeof n.props?.onValueChange === 'function' && find(n, x => x.props?.id === id);
  return find(tree, match) ?? find(tree, n => n.props?.fields)?.props.fields.map((field: any) => find(field.content, match)).find(Boolean);
};
const page = {items: [], total: 0, page: 1, pageSize: 25};
function memory() {
  const entries = new Map<string,string>();
  return {getItem: (key:string) => entries.get(key) ?? null, setItem: (key:string, value:string) => {entries.set(key, value);}, removeItem: (key:string) => {entries.delete(key);}, clear: () => entries.clear(), key: (i:number) => [...entries.keys()][i] ?? null, get length() {return entries.size;}};
}
async function settle(render: () => any, flush: () => Promise<void>) {
  for (let i=0; i<5; i++) {render(); await flush();}
  return render();
}

test('payment methods and terms default to all statuses and restore independent selections', async () => {
  const storage = memory();
  const create = () => partnerHarness('payments-workspace', 'en', path => path === '/payment-companies' ? {items:[{id:'c', name:'Company', permissions:['payment-methods.read', 'payment-terms.read']}]} : page, storage);
  const p = {...props, effectiveTenant:'tenant'};
  let h = create();
  const render = () => h.tree('PaymentsWorkspace', p);
  let tree = await settle(render, h.flush);
  select(tree,'payment-company').props.onValueChange('c');
  tree = await settle(render, h.flush);
  const status = () => select(tree,'payments-status');
  assert.equal(status()?.props.value,'ALL');
  const last = (resource:string) => new URL(h.calls.findLast(c => c.path.includes(`/${resource}?`))!.path, 'http://fixture').searchParams;
  assert.equal(last('payment-methods').get('status'),'ALL');
  status().props.onValueChange('INACTIVE');
  tree = await settle(render, h.flush);
  assert.equal(last('payment-methods').get('status'),'INACTIVE');
  assert.equal(last('payment-methods').get('page'),'1');
  find(tree,n => n.props?.onClick && n.props.children === 'Payment terms')!.props.onClick();
  tree = await settle(render, h.flush);
  assert.equal(status().props.value,'ALL');
  assert.equal(last('payment-terms').get('status'),'ALL');
  status().props.onValueChange('ACTIVE');
  tree = await settle(render, h.flush);
  h = create();
  tree = await settle(render, h.flush);
  assert.equal(status().props.value,'ACTIVE');
  assert.equal(last('payment-terms').get('status'),'ACTIVE');
  find(tree,n => n.props?.onClick && n.props.children === 'Payment methods')!.props.onClick();
  tree = await settle(render, h.flush);
  assert.equal(status().props.value,'INACTIVE');
  assert.equal(last('payment-methods').get('status'),'INACTIVE');
});

for (const [component, file, endpoint, id, key, selection] of [
  ['BusinessPartnerWorkspace','business-partner-workspace','/data/business-partners','bp-list-status','status','ARCHIVED'],
  ['CompanyBusinessPartners','company-business-partners','/business-partner-companies','company-partner-status','status','BLOCKED'],
] as const) test(`${component} restores an explicit status and defaults to all statuses after reset`, async () => {
  const storage = memory();
  const p = {...props, session:{...props.session, isSuperAdmin:false, tenantId:'tenant'}, recoveryKey:'company-recovery', onOpenPartner: () => {}};
  const create = () => partnerHarness(file, 'en', path => path.endsWith('/options') ? {items:[]} : page, storage);
  let h = create();
  const render = () => h.tree(component, p);
  const last = () => new URL(h.calls.findLast(c => c.path.startsWith(`${endpoint}?`))!.path, 'http://fixture').searchParams;
  let tree = await settle(render, h.flush);
  assert.equal(select(tree,id)?.props.value,'ALL');
  assert.equal(last().get(key),'ALL');
  select(tree,id).props.onValueChange(selection);
  tree = await settle(render,h.flush);
  assert.equal(last().get(key),selection);
  h = create();
  tree = await settle(render,h.flush);
  assert.equal(select(tree,id).props.value,selection);
  assert.equal(last().get(key),selection);
  if (component === 'BusinessPartnerWorkspace') h.components.resetBusinessPartnerRecovery(p.session,'tenant');
  else storage.removeItem(p.recoveryKey);
  h = create();
  tree = await settle(render,h.flush);
  assert.equal(last().get(key),'ALL');
});
