import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createTranslator} from 'next-intl';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../components/document-workspace.tsx', import.meta.url), 'utf8');

function renderPager(locale: string, total: number, page = 1) {
  const messages = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8'));
  const module = {exports: {} as {Pager: React.ComponentType<any>}};
  const code = ts.transpileModule(source + '\nexport {Pager};', {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true}}).outputText;
  const resolve = (name: string): any => {
    if (name === 'next-intl') return {useTranslations: (namespace: string) => createTranslator({locale, messages, namespace})};
    if (name === '@/lib/documents') return {documentPageSize: 25};
    if (name.startsWith('@/components/ui/')) return {Button: ({children, disabled}: any) => React.createElement('button', {disabled}, children)};
    if (name.startsWith('@/')) return {};
    return require(name);
  };
  runInNewContext(code, {module, exports: module.exports, require: resolve});
  return renderToStaticMarkup(React.createElement(module.exports.Pager, {page, total, onPage() {}}));
}

for (const [locale, examples] of Object.entries({it: [[0, '0 elementi'], [1, '1 elemento'], [13, '13 elementi']], en: [[0, '0 records'], [1, '1 record'], [13, '13 records']]})) {
  for (const [total, expected] of examples) test(`${locale} pagination formats ${total} records`, () => {
    const html = renderPager(locale, total as number);
    assert.ok(html.includes(`>${expected}</span>`), html);
    assert.doesNotMatch(html, /plural|\{count/);
  });
}
test('pagination uses the full server total for its last page and controls', () => {
  const html = renderPager('en', 51, 2);
  assert.match(html, />51 records<\/span>/);
  assert.match(html, />2 \/ 3<\/span>/);
  assert.doesNotMatch(html, /<button disabled/);
});
