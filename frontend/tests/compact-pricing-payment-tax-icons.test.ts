import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const cases = [
  ['pricing-items.tsx', "t('addTier')"],
  ['pricing-conditions.tsx', "t('add')"],
  ['pricing-conditions.tsx', "t('addCriterion')"],
  ['payments-workspace.tsx', "a('add')"],
  ['tax-calculation-panel.tsx', "t('addAdjustment')"],
] as const;
for (const [file, label] of cases) test(`${file} ${label} has an accessible compact add action`, () => {
  const source = readFileSync(new URL(`../components/${file}`, import.meta.url), 'utf8');
  const buttons = [...source.matchAll(/<Button\b([\s\S]*?)<\/Button>/g)].map(m => m[0]);
  const button = buttons.find(s => s.includes(`aria-label={${label}}`));
  assert.ok(button, `missing localized aria-label ${label}`);
  assert.ok(button.includes(`title={${label}}`));
  assert.match(button, /size="icon"/);
  assert.match(button, /<Plus aria-hidden="true"\s*\/>/);
  assert.ok(!button.includes(`>${`{${label}}`}`), 'label must not be visible');
});
