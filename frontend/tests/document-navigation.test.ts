import test from 'node:test';
import assert from 'node:assert/strict';
import {can, navigationPath, groupPermissions, permissionRows} from '../lib/model.ts';
import {harness, find, session} from './workspace-harness.ts';

test('a purchasing settings reader traverses only its own Documents branch', () => {
  const code = 'document-purchasing-settings.read';
  const operator = {...session, permissions: [code]};
  const path = ['settings', 'documents', 'document-commercial-settings', 'document-purchasing-settings'];
  assert.deepEqual(navigationPath(path.at(-1)!), path);
  const h = harness('en', {0: operator, 1: false, 5: [], 6: 'settings', 7: 't'});
  for (const key of path) assert.ok(h.components.canOpenResource(operator, key), key);
  for (const key of ['document-types', 'document-sales-settings', 'document-series', 'document-simulation']) assert.equal(h.components.canOpenResource(operator, key), false, key);
  assert.equal(can(operator, path.at(-1)!, 'update'), false);
  const tree = groupPermissions([{id: 'p', code}]);
  assert.equal(tree[0].key, 'administration');
  assert.equal(tree[0].resources[0].children[0].key, 'documents');
  assert.deepEqual(permissionRows(tree[0].resources[0]).map(row => row.code), [code]);
  const tile = find(h.components.default(), node => node.type === 'h2' && node.props.children === 'Documents');
  assert.ok(tile);
});

test('document simulation is navigable only with its finite simulate grant, not lookalike read', () => {
  const h = harness();
  for (const [action, expected] of [['simulate', true], ['read', false]] as const) {
    const operator = {...session, permissions: [`document-simulation.${action}`]};
    assert.equal(h.components.canOpenResource(operator, 'documents'), expected);
    assert.equal(can(operator, 'document-simulation', action), expected);
  }
  assert.equal(can({...session, isSuperAdmin: true, tenantId: null}, 'document-series', 'allocate'), false);
});

test('operational Documents requires its own preview grant, independently of Foundation settings', () => {
  const h = harness();
  for (const [permissions, operational, foundation] of [
    [['document-structure.preview'], true, false],
    [['document-types.read'], false, true],
    [['document-structure.read'], false, false],
  ] as const) {
    const operator = {...session, permissions: [...permissions]};
    for (const route of ['sales', 'purchases', 'sales-documents', 'purchase-documents'])
      assert.equal(h.components.canOpenResource(operator, route), operational, route);
    assert.equal(h.components.canOpenResource(operator, 'document-structure'), false);
    assert.equal(h.components.canOpenResource(operator, 'documents'), foundation);
    assert.equal(can(operator, 'document-structure', 'create'), false);
  }
  assert.deepEqual(navigationPath('sales-documents'), ['sales', 'sales-documents']);
  assert.deepEqual(navigationPath('purchase-documents'), ['purchases', 'purchase-documents']);
  const tree = groupPermissions([{id: 'p', code: 'document-structure.preview'}]);
  assert.equal(tree[0].key, 'commercial');
  assert.deepEqual(tree[0].resources.flatMap(permissionRows).map(row => row.code), ['document-structure.preview']);
});
