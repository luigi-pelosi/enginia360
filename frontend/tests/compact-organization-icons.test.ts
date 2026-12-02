import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source = (name: string) => readFileSync(new URL(`../components/${name}.tsx`, import.meta.url), 'utf8');
test('compact coverage actions are icon-only and named', () => {
 const s=source('purchasing-coverage-editor');
 assert.match(s, /aria-label=\{`\$\{t\("add"\)\} \$\{f\("company_id"\)\}`\}/);
 assert.match(s, /<Plus size=\{16\} aria-hidden/);
 assert.match(s, /<Trash2 size=\{16\} aria-hidden/);
 assert.match(s, /title=\{`\$\{t\("remove"\)\}/);
});
test('permission details use an accessible eye icon', () => {
 const s=source('workspace');
 assert.match(s, /title=\{`\$\{t\("details"\)\} \$\{localizedRowLabel\(active, row, locale\)\}`\} onClick=\{\(\) => setEditor\(\{resource, row\}\)\}>\s*<Eye size=\{16\} aria-hidden/);
});
test('compact partner and catalog association actions have icon-only labels and titles', () => {
 for (const [file,marker] of [['business-partner-workspace','data-action={`add-${kind}`}'],['business-partner-companies','data-action="associate-company"'],['catalog-item-company-drafts','id="catalog-company-draft-add"'],['catalog-item-companies','id="catalog-company-associate"']]) {
  const s=source(file); const start=s.lastIndexOf('<Button',s.indexOf(marker)); const end=s.indexOf('</Button>',start); const button=s.slice(start,end);
  assert.match(button,/aria-label=/,file); assert.match(button,/title=/,file); assert.match(button,/<Plus size=\{16\} aria-hidden/,file); assert.doesNotMatch(button,/<Plus[^>]*\/>\s*\{t\(/,file);
 }
});
