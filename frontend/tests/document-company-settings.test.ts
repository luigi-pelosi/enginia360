import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import React from 'react';
import ts from 'typescript';
import {ApiError} from '../lib/api.ts';
import * as documents from '../lib/documents.ts';
import type {DocumentCustomization, DocumentState} from '../lib/documents.ts';

const section = 'document-company-settings';
const companyId = 'company-a';
const row: documents.DocumentRow = {id:'setting-a',version:7,documentTypeId:'type-a',documentTypeName:'Sales order',commercialContextType:'SALES',isActive:true,
  customization:{fields:{siteId:{mode:'REQUIRED',defaultValue:'site-a'}},requiredPartyRoles:['ISSUER','SHIP_TO']},
  customizationReferences:{siteId:{id:'site-a',name:'Main site',code:'MAIN'}}};

test('company customization is written in the root versioned command only when changed', () => {
  const {blankDocumentEditor,documentCommand,documentRowEditor}=documents;
  const editor=documentRowEditor(section,row,'update');
  assert.equal(documentCommand(section,companyId,editor,'update').body?.customization,undefined);
  const change:DocumentCustomization={fields:{siteId:{mode:'OPTIONAL',defaultValue:'site-b'}},requiredPartyRoles:['SHIP_TO']};
  const command=documentCommand(section,companyId,{...editor,customization:change},'update');
  assert.equal(command.path,'/document/document-company-settings/setting-a?companyId=company-a');
  assert.equal(command.body?.expectedVersion,7);
  assert.deepEqual(command.body?.customization,change);
  assert.deepEqual(documentCommand(section,companyId,{...editor,customization:{}},'update').body?.customization,{});
  for(const kind of ['document-sales-settings','document-purchasing-settings','document-series'] as const) {
    assert.equal(documentCommand(kind,companyId,{...blankDocumentEditor(kind),customization:change},'create').body?.customization,undefined);
  }
});

const source=readFileSync(new URL('../components/document-workspace.tsx',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const require=createRequire(import.meta.url);
const company={id:companyId,name:'Company A',permissions:['read','create','update'].map(action=>`${section}.${action}`)};
const initialState:DocumentState={...documents.initialDocumentState,company,status:'ACTIVE',search:'Order',page:2};
type Call={path:string; method:string; body?:Record<string,unknown>};
type Element=React.ReactElement<Record<string, any>>;
const tag=(node:Element)=>typeof node.type==='function'?node.type.name:node.type;
const wire=(value:unknown)=>JSON.parse(JSON.stringify(value));

function renderWorkspace({state=initialState,permissions=company.permissions,reply}: {
  state?:DocumentState;permissions?:string[];reply?:(call:Call)=>unknown;
}={}) {
  const slots:any[]=[state,true,{...company,permissions},{items:[row],total:40}];
  const calls:Call[]=[], authorityChecks:string[]=[];
  const storage=new Map<string,string>();
  const ui=new Proxy({}, {get:(_target,name:string)=>name});
  const module={exports:{} as {DocumentWorkspace:(props:object)=>Element}};
  let slot=0, focused='';
  const document={getElementById:(id:string)=>({focus:()=>{focused=id;}})};
  runInNewContext(code,{module,exports:module.exports,document,sessionStorage:{setItem:(key:string,json:string)=>storage.set(key,json)},require:(name:string)=>{
    if(name==='react') return {...React,useCallback:(fn:unknown)=>fn,useEffect:()=>{},useRef:(value:unknown)=>({current:value}),useState:(value:any)=>{
      const index=slot++;
      if(!(index in slots)) slots[index]=typeof value==='function'?value():value;
      return [slots[index],(next:any)=>{slots[index]=typeof next==='function'?next(slots[index]):next;}];
    }};
    if(name==='next-intl') return {useLocale:()=> 'it',useTranslations:()=>Object.assign((key:string)=>key,{has:()=>false})};
    if(name==='@/lib/documents') return {...documents,requireDocumentAuthority:async (_session:unknown,_tenant:unknown,_scope:unknown,section:string,company:documents.DocumentCompany,action:string)=>{authorityChecks.push(`${section}/${company.id}/${action}`);}};
    if(name==='@/lib/api') return {ApiError,api:async (path:string,method='GET',body?:Call['body'])=>{const call={path,method,body};calls.push(call);return reply?.(call);}};
    if(name==='@/lib/locales') return require('../lib/locales.ts');
    if(name==='@/components/document-language-select') return {DocumentLanguageSelect:'DocumentLanguageSelect'};
    if(name.startsWith('@/components/ui/')) return ui;
    return require(name);
  }});
  function collect(node:React.ReactNode):Element[] {
    if(Array.isArray(node)) return node.flatMap(collect);
    if(!React.isValidElement(node)) return [];
    const element=node as Element;
    return [element,...collect(typeof element.type==='function'?(element.type as (props:Element['props'])=>React.ReactNode)(element.props):element.props.children)];
  }
  function all() {
    slot=0;
    return collect(module.exports.DocumentWorkspace({section,session:{id:'user-a',tenantId:'tenant-a',permissions:company.permissions},tenant:'tenant-a',scope:(p:string)=>p,heading:'List heading',onError:()=> 'API refusal'}));
  }
  const find=(predicate:(node:Element)=>boolean)=>all().find(predicate)?.props;
  const button=(label:string)=>find(node=>tag(node)==='Button' && (node.props['aria-label']===label || React.Children.toArray(node.props.children).includes(label)));
  const id=(key:string)=>find(node=>node.props.id===key && typeof node.type==='string');
  const tab=(key:string)=>id(`document-tab-${key}`)!;
  const submit=()=>find(node=>tag(node)==='form')!.onSubmit({preventDefault(){}});
  return {button,find,id,tab,submit,calls,authorityChecks,storage,state:()=>slots[0] as DocumentState,focused:()=>focused};
}

test('New opens a dedicated tabbed page, not the list or a modal; close retains list filters', () => {
  const ui=renderWorkspace();
  assert.ok(ui.find(node=>tag(node)==='Table' && node.props.children));
  ui.button('new')!.onClick();
  assert.equal(ui.find(node=>tag(node)==='section' && 'data-document-company-settings-editor' in node.props)?.['aria-labelledby'],'document-company-settings-title');
  assert.equal(ui.find(node=>['Table','Dialog','FilterBar'].includes(String(tag(node)))),undefined);
  assert.equal(ui.id('document-setting-company')?.value,'Company A');
  ui.tab('general').onKeyDown({key:'ArrowRight',preventDefault(){}});
  assert.equal(ui.focused(),'document-tab-customization');
  assert.equal(ui.tab('customization')['aria-selected'],true);
  assert.ok(ui.button('save'));
  ui.button(section)!.onClick();
  assert.equal(ui.state().editor,undefined);
  assert.equal(ui.state().search,'Order');
  assert.equal(ui.state().status,'ACTIVE');
  assert.equal(ui.state().page,2);
  assert.deepEqual(ui.calls,[]);
});

const fixedRolesByContext:Record<string,readonly string[]>={SALES:['ISSUER','SOLD_TO','SHIP_TO','BILL_TO','PAYER'],PURCHASE:['ISSUER','SUPPLIER'],NONE:[]};
for (const [context,fixed] of Object.entries(fixedRolesByContext)) {
  test(`New shows only ${context} fixed roles checked and immutable`, () => {
    const ui=renderWorkspace();
    ui.button('new')!.onClick();
    ui.find(node=>tag(node)==='ServerSearch'&&node.props.id==='document-documentTypeId')!.onSelect({id:'type-a',name:'Document type',commercialContextType:context});
    ui.tab('customization').onClick();
    for (const role of documents.documentRequiredPartyRoles) {
      const checkbox=ui.id(`document-required-party-${role}`)!;
      const isFixed=fixed.includes(role);
      assert.equal(checkbox.checked,isFixed,`${role} checked`);
      assert.equal(checkbox.disabled,isFixed,`${role} disabled`);
      if (isFixed) checkbox.onCheckedChange(false);
    }
    assert.equal(ui.state().editor?.customization,undefined);
    ui.id('document-required-party-CARRIER')!.onCheckedChange(true);
    assert.equal(ui.id('document-required-party-CARRIER')?.checked,true);
    assert.deepEqual(wire(ui.state().editor?.customization),{requiredPartyRoles:['CARRIER']});
    ui.id('document-required-party-CARRIER')!.onCheckedChange(false);
    assert.equal(ui.id('document-required-party-CARRIER')?.checked,false);
    assert.deepEqual(ui.calls,[]);
  });
}

test('scoped reader sees saved reference labels and cannot submit the Details page', () => {
  const ui=renderWorkspace({permissions:[`${section}.read`]});
  assert.equal(ui.button('new'),undefined);
  assert.equal(ui.button('edit Sales order'),undefined);
  ui.button('details Sales order')!.onClick();
  ui.tab('customization').onClick();
  assert.equal(ui.find(node=>node.props.id==='document-customization-mode-subject'),undefined);
  const site=ui.find(node=>tag(node)==='ServerSearch' && node.props.id==='document-customization-default-siteId');
  assert.equal(site?.selectedLabel,'MAIN · Main site');
  assert.equal(site?.disabled,true);
  assert.equal(ui.id('document-required-party-ISSUER')?.checked,true);
  assert.equal(ui.id('document-required-party-ISSUER')?.disabled,true);
  assert.equal(ui.id('document-required-party-SOLD_TO')?.checked,true);
  assert.equal(ui.id('document-required-party-SOLD_TO')?.disabled,true);
  ui.id('document-required-party-ISSUER')!.onCheckedChange(false);
  assert.equal(ui.state().editor?.customization,undefined);
  assert.equal(ui.button('save'),undefined);
  ui.submit();
  assert.deepEqual(ui.calls,[]);
});

test('company-scoped site and currency lookups send the selected company and bounded search', async () => {
  const ui=renderWorkspace({reply:()=>({items:[],total:0})});
  ui.button('edit Sales order')!.onClick();
  ui.tab('customization').onClick();
  for(const [field,kind] of [['siteId','sites'],['currencyCode','currencies']]) {
    const picker=ui.find(node=>tag(node)==='ServerSearch' && node.props.id===`document-customization-default-${field}`)!;
    await picker.load({search:' Main ',page:2,pageSize:5});
    assert.equal(ui.calls.at(-1)?.path,`/document/options?section=${section}&companyId=${companyId}&kind=${kind}&q=Main&page=2&pageSize=5`);
  }
});

test('General and Personalizzazione stage one write; mismatched readback retains pending command', async () => {
  let wrote=false;
  const customization={fields:{siteId:{mode:'HIDDEN'}},requiredPartyRoles:['ISSUER','SHIP_TO','CARRIER']};
  const ui=renderWorkspace({reply:({method})=>{
    if(method==='PUT') {wrote=true;return {...row,version:8,customization};}
    return wrote?{...row,version:8}:row;
  }});
  ui.button('edit Sales order')!.onClick();
  ui.id('document-isActive')!.onCheckedChange(false);
  ui.tab('customization').onClick();
  assert.ok(ui.find(node=>tag(node)==='dt'&&node.props.children==='salesOrganizationId'));
  ui.find(node=>tag(node)==='EnumField'&&node.props.id==='document-customization-mode-siteId')!.onChange('HIDDEN');
  ui.id('document-required-party-CARRIER')!.onCheckedChange(true);
  assert.equal(ui.find(node=>tag(node)==='ServerSearch'&&node.props.id==='document-customization-default-siteId'),undefined);
  assert.equal(ui.id('document-customization-default-externalDocumentNumber'),undefined);
  assert.equal(ui.calls.length,0);
  await ui.submit();
  assert.deepEqual(ui.calls.map(call=>call.method),['GET','PUT','GET']);
  assert.deepEqual(ui.authorityChecks,[`${section}/${companyId}/update`]);
  assert.equal(ui.calls[1].body?.isActive,false);
  assert.equal(ui.calls[1].body?.expectedVersion,7);
  assert.deepEqual(wire(ui.calls[1].body?.customization),customization);
  assert.deepEqual(ui.state().pending?.command.body,ui.calls[1].body);
  const restored=documents.readDocumentRecovery({getItem:key=>ui.storage.get(key)??null},documents.documentKey('user-a','tenant-a',section));
  assert.equal(restored.editor?.tab,'customization');
  assert.equal(restored.pending?.accepted?.version,8);
  assert.equal(renderWorkspace({state:restored}).button('save'),undefined);
});

test('outcome review lists the effective union of saved and fixed required roles', async () => {
  const customization:DocumentCustomization={requiredPartyRoles:['SHIP_TO','CARRIER']};
  const accepted={...row,version:8,customization};
  const editor=documents.documentRowEditor(section,row,'update');
  const command=documents.documentCommand(section,companyId,{...editor,customization},'update');
  const ui=renderWorkspace({state:{...initialState,pending:{companyId,command,action:'update',row,accepted}},reply:()=>accepted});
  ui.button('checkOutcome')!.onClick();
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.deepEqual(ui.calls.map(call=>[call.method,call.path]),[['GET',`/document/${section}/${row.id}?companyId=${companyId}`]]);
  const detail=ui.find(node=>tag(node)==='dd'&&typeof node.props.children==='string'&&node.props.children.includes('CARRIER'));
  assert.ok(detail,'review shows the saved CARRIER flag');
  assert.deepEqual(detail.children.split(', ').sort(),['BILL_TO','CARRIER','ISSUER','PAYER','SHIP_TO','SOLD_TO']);
});

test('New saves both tabs in one POST and closes only after verified customization', async () => {
  let saved:documents.DocumentRow|undefined;
  const ui=renderWorkspace({reply:({method,body})=>{
    if(method==='POST') saved={...row,id:'created',version:1,customization:body?.customization as DocumentCustomization};
    return saved;
  }});
  ui.button('new')!.onClick();
  ui.find(node=>tag(node)==='ServerSearch'&&node.props.id==='document-documentTypeId')!.onSelect({id:'type-a',name:'Sales order',numberingMode:'INTERNAL',commercialContextType:'SALES'});
  ui.tab('customization').onClick();
  ui.find(node=>tag(node)==='ServerSearch'&&node.props.id==='document-customization-default-currencyCode')!.onSelect({id:'JPY',code:'JPY',name:'Japanese yen'});
  ui.tab('general').onClick();
  ui.tab('customization').onClick();
  assert.equal(ui.find(node=>tag(node)==='ServerSearch'&&node.props.id==='document-customization-default-currencyCode')?.selectedLabel,'JPY · Japanese yen');
  await ui.submit();
  assert.deepEqual(ui.calls.map(call=>[call.method,call.path]),[['POST',`/document/${section}`],['GET',`/document/${section}/created?companyId=${companyId}`]]);
  assert.deepEqual(ui.calls[0].body?.customization,{fields:{currencyCode:{mode:'OPTIONAL',defaultValue:'JPY'}}});
  assert.equal(ui.calls[0].body?.customizationReferences,undefined);
  assert.equal(ui.state().pending,undefined);
  assert.equal(ui.state().editor,undefined);
});

test('lost read authority on the selected company prevents sending the command', async t => {
  const session={id:'user-a',tenantId:'tenant-a',isSuperAdmin:false,mustChangePassword:false,permissions:company.permissions} as Parameters<typeof documents.requireDocumentAuthority>[0];
  t.mock.method(globalThis,'fetch',async (path:string)=>Response.json(path==='/api/session'?session:{items:[{...company,permissions:[`${section}.create`]}],total:1}));
  await assert.rejects(documents.requireDocumentAuthority(session,'tenant-a',p=>p,section,company,'create'),{status:403});
});

test('server customization errors activate Personalizzazione without losing the revision', async () => {
  const ui=renderWorkspace({reply:({method})=>{
    if(method==='PUT') throw new ApiError('document_invalid_field',400,'customization.fields.siteId.defaultValue');
    return row;
  }});
  ui.button('edit Sales order')!.onClick();
  await ui.submit();
  assert.equal(ui.state().pending,undefined);
  assert.equal(ui.state().editor?.tab,'customization');
  assert.equal(ui.state().editor?.row?.version,7);
});