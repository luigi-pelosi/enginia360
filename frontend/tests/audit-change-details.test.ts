import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const module = {exports: {} as typeof import('../components/audit-change-details')};
const file = new URL('../components/audit-change-details.tsx', import.meta.url);

function render(changes: import('../components/audit-change-details').AuditChange[] | null) {
  runInNewContext(ts.transpileModule(readFileSync(file, 'utf8'), {compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
  }}).outputText, {module, exports: module.exports,
    require: (name: string) => name === 'next-intl' ? {useTranslations: () => (key: string) => key} : require(name)});
  return renderToStaticMarkup(React.createElement(module.exports.AuditChangeDetails, {changes, fieldLabel: field => `label:${field}`}));
}

test('audit shows the persisted previous and next values with field labels', () => {
  const html = render([{field: 'value', before: '20', after: '25'}, {field: 'priority', before: null, after: 0}]);
  assert.match(html, /previous/);
  assert.match(html, /next/);
  assert.match(html, /label:value.*>20<.*>25</s);
  assert.match(html, /label:priority.*>absent<.*>0</s);
});

test('unavailable history is distinct from a recorded event with no changes', () => {
  assert.match(render(null), />unavailable</);
  assert.match(render([]), />unchanged</);
});
