import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,root} from './tax-rules-harness.ts';

test('condition add is an accessible icon and still adds a draft condition', async () => {
  const h = harness('rules'); await h.settle();
  await h.byId('tax-rule-open-'+root.id).props.onClick(); await h.settle();
  const button = h.byId('tax-rule-condition-add');
  assert.equal(button.props.size, 'icon');
  assert.ok(button.props['aria-label']);
  assert.equal(button.props.title, button.props['aria-label']);
  button.props.onClick(); await h.settle();
  assert.equal(h.state.editor.versionDraft.conditions.length, 1);
  h.unmount();
});
