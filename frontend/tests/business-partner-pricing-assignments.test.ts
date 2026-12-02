import test from 'node:test';
import assert from 'node:assert/strict';
import {partnerHarness, find, session} from './business-partner-harness.ts';

const listRead = 'pricing.price_list_assignments.read';
const policyRead = 'pricing.policy_assignments.read';
const record = {id: 'bp1', version: 5, code: 'BP-1', kind: 'ORGANIZATION', status: 'ACTIVE', legal_name: 'Original', tax_identifiers: [], addresses: [], contact_channels: []};
const byId = (tree: any, id: string) => find(tree, node => node.props?.id === id);
const props = {id: 'bp1' as string | null, session: {...session, permissions: ['business-partners.read', 'business-partners.update', listRead]}, scope: (path: string) => `/tenant-scope${path}`, onError: (reason: unknown) => String(reason), onClose() {}, onSaved() {}};

test('Conditions is lazy, works with read-only identity and preserves an unsaved identity draft', async () => {
  for (const [locale, title] of [['it', 'Condizioni commerciali'], ['en', 'Commercial conditions']]) {
    const h = partnerHarness('business-partner-workspace', locale, () => record);
    const render = (p = props) => h.tree('BusinessPartnerEditor', p);
    render(); await h.flush();
    let tree = render();
    const tab = byId(tree, 'bp-tab-conditions');
    assert.ok(tab, 'A pricing assignment reader should get the Conditions tab');
    assert.equal(tab.props.children, title);
    assert.equal(tab.props.type, 'button');
    assert.equal(byId(tree, 'bp-panel-conditions'), undefined);
    byId(tree, 'bp-legal_name').props.onChange({target: {value: 'Pending identity'}});
    tab.props.onClick(); tree = render();
    const panel = byId(tree, 'bp-panel-conditions');
    assert.equal(panel.props['aria-labelledby'], 'bp-tab-conditions');
    assert.equal(find(panel, node => node.props?.businessPartnerId === 'bp1').props.scope, props.scope);
    assert.equal(find(tree, node => node.props?.type === 'submit'), undefined);
    await tree.props.onSubmit({preventDefault() {}});
    assert.ok(h.calls.every(call => call.method === 'GET' && !call.path.includes('/pricing/')));
    byId(tree, 'bp-tab-general').props.onClick();
    assert.equal(byId(render(), 'bp-legal_name').props.value, 'Pending identity');
    const readonly = {...props, session: {...props.session, permissions: ['business-partners.read', policyRead]}};
    assert.ok(byId(render(readonly), 'bp-tab-conditions'));
    for (const permissions of [['pricing-policy-assignments.read'], ['pricing.policy_assignments.create'], []]) {
      assert.equal(byId(render({...readonly, session: {...readonly.session, permissions: ['business-partners.read', ...permissions]}}), 'bp-tab-conditions'), undefined);
    }
    assert.equal(byId(render({...props, id: null}), 'bp-tab-conditions'), undefined);
  }
});

const panelProps = {businessPartnerId: 'partner / one', session: {...props.session, permissions: ['business-partners.read', policyRead]}, scope: props.scope, onError: props.onError};

test('only the authorized assignment resource is read for each sale and purchase context', async () => {
  for (const [permission, kind, path] of [[listRead, 'lists', 'price-list-assignments'], [policyRead, 'policies', 'policy-assignments']]) {
    for (const direction of ['SALE', 'PURCHASE']) {
      const h = partnerHarness('pricing-partner-assignments', 'en', () => ({items: [], total: 0, page: 1, pageSize: 25}));
      const componentProps = {...panelProps, session: {...panelProps.session, permissions: ['business-partners.read', permission]}};
      const tree = h.tree('PricingPartnerAssignments', componentProps);
      assert.equal(find(tree, node => node.props?.kind === (kind === 'lists' ? 'policies' : 'lists')), undefined);
      const section = find(tree, node => node.props?.kind === kind && node.props?.direction === direction);
      assert.ok(section);
      h.components.TestSection = section.type;
      h.tree('TestSection', section.props); await h.flush();
      const call = h.calls[0];
      assert.equal(call.method, 'GET');
      const url = new URL(call.path, 'https://test.invalid');
      assert.equal(url.pathname, `/tenant-scope/pricing/${path}`);
      assert.deepEqual(Object.fromEntries(url.searchParams), {businessPartnerId: panelProps.businessPartnerId, direction, status: 'PUBLISHED', page: '1', pageSize: '25'});
      assert.equal(h.calls.length, 1);
    }
  }
});

test('policy results distinguish NO_POLICY and company-wide candidates, and support paging and retry', async () => {
  const candidate = {company_name: 'Local company', name: 'Terms', priority: 10, valid_from: '2026-01-01', valid_to: '2026-02-01'};
  let fail = true;
  const h = partnerHarness('pricing-partner-assignments', 'en', path => {
    const page = Number(new URL(path, 'https://test.invalid').searchParams.get('page'));
    if (page === 2 && fail) throw new Error('test read failure');
    return {page, pageSize: 25, total: 26, items: page > 1 ? [] : [
      {...candidate, id: 'a', code: 'A', context_kind: 'DIRECT', assignment_mode: 'NO_POLICY'},
      {...candidate, id: 'b', code: 'B', context_kind: 'COMPANY', assignment_mode: 'APPLY_POLICY', target_code: 'STD', target_name: 'Standard'},
    ]};
  });
  const section = find(h.tree('PricingPartnerAssignments', panelProps), node => node.props?.kind === 'policies' && node.props?.direction === 'SALE');
  h.components.TestSection = section.type;
  const render = () => h.tree('TestSection', section.props);
  const text = (tree: any, label: string) => find(tree, node => node.props?.children === label);
  render(); await h.flush();
  let tree = render();
  for (const label of ['Direct', 'Company-wide', 'No commercial policy', 'STD · Standard', 'Valid until (exclusive)']) assert.ok(text(tree, label), label);
  assert.equal(find(tree, node => node.type === 'a').props.href, '?view=pricing-policy-assignments');
  text(tree, 'Next').props.onClick(); render(); await h.flush();
  render(); await h.flush(); tree = render();
  assert.ok(text(tree, 'Error: test read failure'));
  fail = false;
  const retry = text(tree, 'Refresh');
  assert.equal(retry.props.type, 'button');
  retry.props.onClick(); render(); await h.flush();
  assert.equal(text(render(), 'Error: test read failure'), undefined);
  assert.deepEqual(h.calls.map(call => new URL(call.path, 'https://test.invalid').searchParams.get('page')), ['1', '2', '2']);
});
