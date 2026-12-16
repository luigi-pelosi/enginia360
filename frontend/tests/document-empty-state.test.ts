import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as documents from '../lib/documents.ts';

const source = readFileSync(new URL('../components/document-workspace.tsx', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
function render(which: 'list'|'history', data: any, error = '') {
  const values = which === 'list' ? [documents.initialDocumentState, true, undefined, data, undefined, '', error] : [1, data, error];
  let index = 0;
  const ui = new Proxy({}, {get: (_target, name: string) => (props: any) => {
    const tags: Record<string,string> = {Table:'table', TableHeader:'thead', TableBody:'tbody', TableRow:'tr', TableCell:'td', TableHead:'th', Button:'button'};
    const tag = tags[name] || 'div';
    const safe = Object.fromEntries(Object.entries(props).filter(([key]) => ['children','className','colSpan','role'].includes(key) || key.startsWith('aria-')));
    return React.createElement(tag, safe);
  }});
  const module = {exports: {} as any};
  const code = ts.transpileModule(source + '\nexport {SeriesHistory};', {compilerOptions: {target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS, jsx:ts.JsxEmit.ReactJSX, esModuleInterop:true}}).outputText;
  const resolve = (name:string):any => {
    if (name === 'react') return {...React, useState:(initial:any) => {const i=index++; return [i < values.length ? values[i] : typeof initial === 'function' ? initial() : initial, () => {}]}, useEffect:()=>{}, useRef:(value:any)=>({current:value}), useCallback:(f:any)=>f};
    if (name === 'next-intl') return {useLocale:()=> 'it', useTranslations:()=>Object.assign((key:string)=>key,{has:()=>false})};
    if (name === '@/lib/documents') return documents;
    if (name === '@/lib/locales') return require('../lib/locales.ts');
    if (name === '@/lib/api') return {ApiError:class extends Error {}, api:()=>{}};
    if (name.startsWith('@/components/')) return ui;
    return require(name);
  };
  runInNewContext(code, {module,exports:module.exports,require:resolve, URLSearchParams, AbortController, setTimeout, clearTimeout});
  const component = which === 'list' ? module.exports.DocumentWorkspace : module.exports.SeriesHistory;
  const props = which === 'list' ? {section:'document-types',session:{id:'u',permissions:[]},tenant:'t',scope:(p:string)=>p,onError:()=>'',heading:'Documents'} : {scope:(p:string)=>p, companyId:'c',id:'s'};
  return renderToStaticMarkup(React.createElement(component, props));
}
for (const which of ['list','history'] as const) {
  for (const [label,data,error,expected] of [['empty',{items:[],total:0},'', 'empty'],['loading',undefined,'','loading'],['error',undefined,'lookup failed','lookup failed']] as const) {
    test(`${which}: ${label} uses a compact accessible empty row`, () => {
      const html = render(which,data,error);
      assert.ok(html.includes(`<td colSpan="${which === 'list' ? 9 : 2}"><div class="sticky left-0 w-[min(100%,calc(100vw-4.5rem))] text-center text-muted-foreground" role="status">${expected}</div></td>`));
      assert.doesNotMatch(html, /py-10/);
    });
  }
  test(`${which}: populated rows do not show an empty status`, () => {
    const row = which === 'list' ? {id:'1',code:'DOC',name:'Document',isActive:true} : {id:'1',periodKey:'2026',lastNumber:4};
    const html = render(which,{items:[row],total:1});
    assert.doesNotMatch(html, /role="status"/);
  });
}
