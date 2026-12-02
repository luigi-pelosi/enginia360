import test from 'node:test';
import assert from 'node:assert/strict';
import {can, groupPermissions, navigationPath, permissionLabel, permissionMatches} from '../lib/model.ts';
import {find, harness, session} from './workspace-harness.ts';
import it from '../messages/it.json' with {type: 'json'};
import en from '../messages/en.json' with {type: 'json'};

const grants = ['pricing.price_lists.read', 'pricing.price_lists.create', 'pricing.price_lists.update', 'pricing.price_lists.activate', 'pricing.price_lists.deactivate', 'pricing.price_lists.archive', 'pricing.settings.read', 'pricing.settings.update'];
const global = {...session, isSuperAdmin: true, tenantId: null};

test('Phase 6 calculation grants remain independent, nested and non-navigable', () => {
  const {canOpenResource} = harness().components;
  for (const action of ['execute', 'simulate', 'breakdown.read']) {
    const code = `pricing.calculation.${action}`;
    const actor = {...session, permissions: [code]};
    assert.equal(can(actor, 'pricing-calculation', action), true);
    assert.equal(can(actor, 'pricing-simulator', 'simulate'), false);
    assert.equal(canOpenResource(actor, 'pricing-calculation'), false);
    assert.equal(canOpenResource(actor, 'pricing'), false);
    assert.equal(can({...actor, permissions: [`pricing-calculation.${action}`]}, 'pricing-calculation', action), false);
    assert.equal(can(actor, 'pricing-calculation', 'read'), false);
    const row = {id: code, code};
    assert.match(permissionLabel(row, en), /^Pricing calculation · /);
    assert.match(permissionLabel(row, it), /^Calcolo pricing · /);
    assert.equal(permissionMatches(row, 'Simulatore pricing', [it, en]), true);
    assert.equal(groupPermissions([row])[0].resources[0].children[0].children[0].key, 'pricing-calculation');
  }
});

test('only simulate opens the Pricing Simulator and its parent without granting execute or trace', () => {
  const {canOpenResource} = harness().components;
  const simulator = {...session, permissions: ['pricing.determination.simulate']};
  assert.equal(canOpenResource(simulator, 'pricing'), true);
  assert.equal(canOpenResource(simulator, 'pricing-simulator'), true);
  assert.equal(can(simulator, 'pricing-simulator', 'trace'), false);
  assert.equal(can(simulator, 'pricing-simulator', 'execute'), false);
  assert.equal(can(global, 'pricing-simulator', 'read'), false);
  for (const action of ['execute', 'trace']) {
    const actor = {...session, permissions: [`pricing.determination.${action}`]};
    assert.equal(can(actor, 'pricing-simulator', action), true);
    assert.equal(canOpenResource(actor, 'pricing-simulator'), false);
    assert.equal(canOpenResource(actor, 'pricing'), false);
  }
  assert.deepEqual(navigationPath('pricing-simulator'), ['pricing', 'pricing-simulator']);
});

test('assignment-only readers traverse Pricing and Assignments without opening unrelated resources', () => {
  const {canOpenResource} = harness().components;
  const reader = {...session, permissions: ['pricing.price_list_assignments.read']};
  for (const route of ['pricing', 'pricing-assignments', 'pricing-price-list-assignments']) assert.equal(canOpenResource(reader, route), true, route);
  for (const route of ['pricing-policies', 'pricing-price-lists', 'pricing-policy-assignments', 'pricing-settings']) assert.equal(canOpenResource(reader, route), false, route);
  assert.equal(can(reader, 'pricing-assignments', 'read'), false);
  assert.equal(can(global, 'pricing-price-list-assignments', 'clone'), false);
  assert.deepEqual(navigationPath('pricing-policy-assignments'), ['pricing', 'pricing-assignments', 'pricing-policy-assignments']);
});

test('Phase 3 uses independent read gates and nests condition permissions without making a route', () => {
  const {canOpenResource} = harness().components;
  const condition = {...session, permissions: ['pricing.conditions.read']};
  const classification = {...session, permissions: ['pricing.item_groups.read']};
  assert.equal(canOpenResource(condition, 'pricing'), true);
  assert.equal(canOpenResource(condition, 'pricing-policies'), true);
  assert.equal(canOpenResource(condition, 'pricing-conditions'), false);
  assert.equal(can(condition, 'pricing-policies', 'read'), false);
  assert.equal(canOpenResource(classification, 'pricing-item-groups'), false);
  assert.equal(canOpenResource(classification, 'pricing'), false);
  assert.equal(can(global, 'pricing-item-groups', 'read'), false);
  assert.deepEqual(groupPermissions(['read', 'manage'].map(action => ({id: action, code: `pricing.item_groups.${action}`}))), []);
  assert.equal(canOpenResource(classification, 'pricing-policies'), false);
  assert.deepEqual(navigationPath('pricing-conditions'), ['pricing', 'pricing-policies', 'pricing-conditions']);
  assert.equal(can(global, 'pricing-conditions', 'activate'), false);
  assert.equal(can({...session, permissions: ['pricing-conditions.read']}, 'pricing-conditions', 'read'), false);
  const tree = harness('it', {0: classification, 1: false, 5: ['pricing', 'pricing-item-groups', 'pricing-policies'].map(key => ({key, fields: []})), 6: 'pricing', 7: 't'}).tree('default', {});
  assert.equal(find(tree, node => node.type === 'h2' && node.props.children === 'Gruppi commerciali articoli'), undefined);
  assert.equal(find(tree, node => node.type === 'h2' && node.props.children === 'Politiche commerciali'), undefined);
  const conditionTree = harness('en', {0: condition, 1: false, 5: ['pricing', 'pricing-item-groups', 'pricing-policies'].map(key => ({key, fields: []})), 6: 'pricing', 7: 't'}).tree('default', {});
  assert.ok(find(conditionTree, node => node.type === 'h2' && node.props.children === 'Commercial policies'));
  assert.equal(find(conditionTree, node => node.type === 'h2' && node.props.children === 'Item pricing groups'), undefined);
  assert.equal(permissionLabel({id: 'p', code: 'pricing.conditions.publish'}, en), 'Commercial conditions · Publish conditions');
});

test('item readers can enter existing Price lists without inheriting General read or a standalone page', () => {
  const reader = {...session, permissions: ['pricing.price_list_items.read', 'pricing.price_versions.publish']};
  const {canOpenResource} = harness().components;
  assert.equal(canOpenResource(reader, 'pricing-price-lists'), true);
  assert.equal(canOpenResource(reader, 'pricing-price-list-items'), false);
  assert.equal(can(reader, 'pricing-price-lists', 'read'), false);
  assert.equal(can(reader, 'pricing-price-list-items', 'read'), true);
  assert.equal(can(reader, 'pricing-price-versions', 'publish'), true);
  assert.equal(can(reader, 'pricing-price-versions', 'close'), false);
  assert.deepEqual(navigationPath('pricing-price-versions'), ['pricing', 'pricing-price-lists', 'pricing-price-versions']);
});

test('Pricing has a standalone container with independent child read gates', () => {
  const {canOpenResource} = harness().components;
  const settingsReader = {...session, permissions: ['pricing.settings.read']};
  assert.equal(canOpenResource(session, 'pricing'), false);
  assert.equal(canOpenResource(settingsReader, 'pricing'), true);
  assert.equal(canOpenResource(settingsReader, 'pricing-settings'), true);
  assert.equal(canOpenResource(settingsReader, 'pricing-price-lists'), false);
  assert.deepEqual(navigationPath('pricing-settings'), ['pricing', 'pricing-settings']);
  assert.equal(can(global, 'pricing', 'read'), false);
  const tree = harness('it', {0: settingsReader, 1: false, 5: ['pricing', 'pricing-settings', 'pricing-price-lists'].map(key => ({key, fields: []})), 6: 'pricing', 7: 't'}).tree('default', {});
  assert.ok(find(tree, node => node.type === 'h2' && node.props.children === 'Configurazione aziendale'));
  assert.equal(find(tree, node => node.type === 'h2' && node.props.children === 'Listini'), undefined);
});

test('Pricing permission labels and drill-down use exact dotted codes without granting CRUD on the container', () => {
  const rows = grants.map(code => ({id: code, code}));
  const [domain] = groupPermissions(rows);
  assert.equal(domain.key, 'commercial');
  assert.deepEqual(domain.resources.map(branch => [branch.key, branch.rows.length, branch.children.map(child => [child.key, child.rows.length])]), [['pricing', 0, [['pricing-price-lists', 6], ['pricing-settings', 2]]]]);
  assert.equal(permissionLabel(rows[3], it), 'Listini · Attiva');
  assert.ok(permissionMatches(rows[6], 'Company settings', [it, en]));
  assert.equal(can({isSuperAdmin: false, permissions: ['pricing-price-lists.read']}, 'pricing-price-lists', 'read'), false);
  assert.equal(can(global, 'pricing-price-lists', 'delete'), false);
  assert.equal(can(global, 'pricing-settings', 'create'), false);
});
