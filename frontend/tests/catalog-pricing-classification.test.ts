import assert from 'node:assert/strict';
import {test} from 'node:test';
import {itemHarness, itemSession, root} from './catalog-items-harness.ts';

const category = 'item-commercial-category-code', family = 'item-commercial-family-code';
const writes = (h: ReturnType<typeof itemHarness>) => h.calls.filter(call => call.method !== 'GET');

test('Catalog General saves optional free-text codes in the versioned item update', async () => {
  let observed = root({commercial_category_code:'Old', commercial_family_code:'Old family'});
  const h = itemHarness((path, method, body) => {
    if (!path.startsWith('/catalog/items/item-a?')) return;
    if (method === 'PUT') observed = {...observed, ...body.values, version: 5};
    return observed;
  });
  await h.settle(); h.action('Modifica Item A').props.onClick(); await h.settle();
  assert.equal(h.byId('item-tab-pricing-classification'), undefined);
  assert.equal(h.byId(category)?.props.value, 'Old');
  assert.equal(h.byId(category).props.maxLength, 50);
  await h.edit(category, '  00Ab  '); await h.edit(family, '  ');
  assert.equal(writes(h).length, 0);
  await h.submit();
  assert.equal(writes(h).length, 1);
  assert.equal(writes(h)[0].body.expectedVersion, 4);
  assert.equal(writes(h)[0].body.values.commercial_category_code, '00Ab');
  assert.equal(writes(h)[0].body.values.commercial_family_code, null);
  assert.ok(h.calls.slice(h.calls.indexOf(writes(h)[0]) + 1).some(call => call.method === 'GET' && call.path.startsWith('/catalog/items/item-a?')));
  h.unmount();
});

test('new code drafts recover, require brand on either populated field and submit through create', async () => {
  const h = itemHarness(); await h.settle(); await h.click('catalog-item-new');
  assert.ok(h.byId(family));
  await h.edit('item-name', 'New item'); await h.edit('item-code', 'IT001');
  await h.select('item-category-id', 'category'); await h.select('item-base-uom', 'g');
  await h.select('item-status', 'SUSPENDED'); await h.edit(family, ' 00fA ');
  const recovered = itemHarness((path, method, body) => {
    if (method === 'POST' && path.startsWith('/catalog/items?')) return root({...body.values, version: 1});
  }, {storage:h.storage}); h.unmount(); await recovered.settle();
  assert.equal(recovered.byId(family).props.value, ' 00fA ');
  assert.ok(recovered.find(n => n.props?.htmlFor === 'item-brand-id' && n.props.required));
  await recovered.submit(); assert.equal(writes(recovered).length, 0);
  assert.equal(recovered.byId('item-brand-id').props['aria-invalid'], true);
  await recovered.select('item-brand-id', 'brand');
  await recovered.edit(category, 'X'.repeat(51)); await recovered.submit();
  assert.equal(writes(recovered).length, 0);
  await recovered.edit(category, ''); await recovered.submit();
  assert.equal(writes(recovered).length, 1);
  assert.equal(writes(recovered)[0].body.values.commercial_family_code, '00fA');
  assert.equal(writes(recovered)[0].body.values.commercial_category_code, null);
  recovered.unmount();
});

test('read-only details display codes without a legacy API call or mutations', async () => {
  const h = itemHarness(undefined, {record:root({commercial_category_code:'0ABC'}), session:{...itemSession, permissions:['catalog-items.read']}, locale:'en'});
  await h.settle(); h.action('Details Item A').props.onClick(); await h.settle();
  assert.equal(h.byId(category)?.props.value, '0ABC');
  assert.equal(h.byId(category).props.disabled, true);
  assert.equal(h.byId('item-save'), undefined);
  assert.equal(h.calls.some(call => call.path.includes('/pricing-classification')), false);
  assert.equal(writes(h).length, 0);
  h.unmount();
});
