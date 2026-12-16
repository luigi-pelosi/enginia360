import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createTranslator} from 'next-intl';
import ts from 'typescript';
import * as documents from '../lib/documents.ts';
import * as model from '../lib/model.ts';
import * as structure from '../lib/document-structure.ts';
import {ApiError} from '../lib/api.ts';
import {find, session} from './workspace-harness.ts';

const operator = {...session, permissions:[structure.structurePermission]};
const company = {id:'company-1',name:'Authorized company',permissions:[structure.structurePermission]};
const ref = (id:string, name = id) => ({id,name});
const draft: structure.StructureDraft = {
  ...structure.blankStructure(), company, documentDate:'2026-12-04', type:{...ref('type-1'),commercialContextType:'SALES'},
  organization:ref('sales-1'), currency:ref('EUR'), externalReference:'Working reference', internalNotes:'INTERNAL-HEADER', publicNotes:'Public header note',
  parties:[{role:'ISSUER',sourceType:'COMPANY',partner:ref('discard'),address:ref('discard')},{role:'BILL_TO',sourceType:'BUSINESS_PARTNER',partner:ref('partner-1'),address:ref('address-1')}],
  lines:[
    {...structure.blankStructureLine('local-row-1','ITEM'), item:{...ref('item-1'),code:'LOGISTIC-CODE'}, unit:ref('unit-1'), quantity:'999999999999.12345678', displayItemCode:'COMMERCIAL-CODE', internalNotes:'INTERNAL-ITEM', publicNotes:'Public item note'},
    {...structure.blankStructureLine('local-row-2','TEXT'), description:'INTERNAL-TEXT', textVisibility:'INTERNAL', item:ref('discard'), publicNotes:'discard'},
  ],
};

const wire = <T>(x:T):T => JSON.parse(JSON.stringify(x));
const completeDraft = {...draft,parties:structure.completeSalesParties([...draft.parties,{role:'SOLD_TO',sourceType:'COMPANY'}])};

test('commercial partner requirements cannot be switched off and flags add required roles', () => {
  const empty = {...draft,parties:[]};
  assert.deepEqual(structure.structureRequirements(empty,undefined).parties,['ISSUER','SOLD_TO','SHIP_TO','BILL_TO','PAYER']);
  const purchase = {...empty,type:{...draft.type!,commercialContextType:'PURCHASE'}};
  assert.deepEqual(structure.structureRequirements(purchase,{customization:{requiredPartyRoles:['CARRIER','SUPPLIER']}}).parties,['ISSUER','SUPPLIER','CARRIER']);
});

test('issuer defaults to the document company once and preserves explicit or recovered assignments', () => {
  const profile = {customization:{}};
  const read = (draft: structure.StructureDraft) => structure.readStructureDraft({getItem:()=>JSON.stringify({draft})},'document').draft;
  for (const commercialContextType of ['SALES','PURCHASE']) {
    const empty = {...draft,type:{...draft.type!,commercialContextType},parties:[]};
    const issuer = {role:'ISSUER',sourceType:'COMPANY'};
    assert.deepEqual(structure.applyStructureDefaults(empty,profile,'it').parties,[issuer]);
    assert.deepEqual(read(empty).parties,[issuer]);
    const explicit = {...empty,parties:[{role:'ISSUER',sourceType:'BUSINESS_PARTNER',partner:ref('billing-company')} as const]};
    assert.deepEqual(structure.applyStructureDefaults(explicit,profile,'it').parties,explicit.parties);
    assert.deepEqual(read(explicit).parties,explicit.parties);
    assert.deepEqual(structure.applyStructureDefaults({...empty,company:undefined},profile,'it').parties,[]);
  }
});

test('sales derives partners from either main role and never overwrites a manual assignment', () => {
  for (const role of ['SOLD_TO','SHIP_TO'] as const) {
    const seed = {role,sourceType:'BUSINESS_PARTNER',partner:ref('customer'),address:ref('address')} as const;
    const initial = structure.completeSalesParties([seed]);
    assert.deepEqual(new Set(initial.map(p=>p.role)), new Set(['SOLD_TO','SHIP_TO','BILL_TO','PAYER']));
    assert.ok(initial.every(p=>p.partner?.id==='customer' && p.address?.id==='address'));
    const manual = {role:'BILL_TO',sourceType:'BUSINESS_PARTNER',partner:ref('billing')} as const;
    const changed = structure.completeSalesParties(initial.map(p=>p.role===role ? {...seed,partner:ref('new')} : p.role==='BILL_TO' ? manual : p));
    assert.deepEqual(changed.find(p=>p.role==='BILL_TO'),manual);
    assert.ok(changed.filter(p=>p.role!=='BILL_TO').every(p=>p.partner?.id==='new'));
    assert.deepEqual(structure.completeSalesParties(changed.filter(p=>p.role!==role)),[manual]);
  }
});

test('preview does not emit a hidden role or local inheritance metadata', () => {
  const completed = {...draft,parties:[...draft.parties,{role:'PAYER',sourceType:'COMPANY',inherited:true} as const]};
  const command = wire(structure.structureCommand('sales',completed,'OPERATIONAL',{customization:{}}));
  assert.deepEqual(command.body.parties,[{role:'ISSUER',sourceType:'COMPANY'},{role:'BILL_TO',sourceType:'BUSINESS_PARTNER',businessPartnerId:'partner-1',sourceAddressId:'address-1'},{role:'PAYER',sourceType:'COMPANY'}]);
});

test('preview sends only supported fields in order, preserving decimal and separating logistics and commercial identity', () => {
  const moved = structure.moveStructureLine(draft.lines,1,-1);
  assert.deepEqual(draft.lines.map(x=>x.id), ['local-row-1','local-row-2']);
  const command = wire(structure.structureCommand('sales',{...draft,lines:moved},'PUBLIC',{customization:{requiredPartyRoles:['ISSUER']}}));
  assert.equal(command.path,'/document/structure/sales/preview?companyId=company-1');
  assert.equal(command.body.view,'PUBLIC');
  assert.equal(command.body.currencyCode,'EUR');
  assert.equal(command.body.salesOrganizationId,'sales-1');
  assert.ok(!Object.hasOwn(command.body,'purchasingOrganizationId'));
  assert.deepEqual(command.body.parties,[{role:'ISSUER',sourceType:'COMPANY'},{role:'BILL_TO',sourceType:'BUSINESS_PARTNER',businessPartnerId:'partner-1',sourceAddressId:'address-1'}]);
  assert.deepEqual(command.body.lines,[
    {lineType:'TEXT',textVisibility:'INTERNAL',description:'INTERNAL-TEXT'},
    {lineType:'ITEM',itemId:'item-1',uomId:'unit-1',quantity:'999999999999.12345678',displayItemCode:'COMMERCIAL-CODE',internalNotes:'INTERNAL-ITEM',publicNotes:'Public item note'},
  ]);
  assert.equal(command.body.internalNotes,'INTERNAL-HEADER');
  assert.ok(!JSON.stringify(command).includes('LOGISTIC-CODE'));
});

test('changing purchasing site invalidates the purchasing organization only', () => {
  const purchase = {...ref('type-2'),commercialContextType:'PURCHASE'};
  assert.equal(structure.setStructureSite(draft,ref('site-1')).organization,draft.organization);
  const changed = structure.setStructureSite({...draft,type:purchase,organization:ref('purchase-1')},ref('site-1'));
  assert.equal(changed.organization,undefined);
  const command = wire(structure.structureCommand('purchases',{...changed,organization:ref('purchase-2')},'OPERATIONAL'));
  assert.equal(command.path,'/document/structure/purchases/preview?companyId=company-1');
  assert.equal(command.body.purchasingOrganizationId,'purchase-2');
  assert.ok(!Object.hasOwn(command.body,'salesOrganizationId'));
});

test('quantity validation retains exact supported strings and rejects ambiguous or overprecision input', () => {
  for (const v of ['0','-0.12345678','999999999999.12345678','1.2000']) assert.ok(structure.validStructureQuantity(v),v);
  for (const v of ['','01','1,2','1e2','--1','1.123456789','1000000000000']) assert.ok(!structure.validStructureQuantity(v),v);
});

test('recovery is isolated by authenticated user and tenant, validates input and restores an unfinished editor', () => {
  const key = structure.structureKey('user','tenant','sales'), otherTenant = structure.structureKey('user','other','sales'), otherUser = structure.structureKey('user2','tenant','sales');
  const editor = {kind:'line',draft:{...draft.lines[0],displayItemCode:'Not applied'}};
  const data = new Map([[key,JSON.stringify({draft,editor})],[otherTenant,'{"draft":{"lines":[null]}}'],[otherUser,JSON.stringify({draft})]]);
  const storage = {get length(){return data.size;}, key:(i:number)=>[...data.keys()][i] ?? null,getItem:(key:string)=>data.get(key) ?? null, removeItem:(key:string)=>{data.delete(key);}};
  assert.deepEqual(structure.readStructureDraft(storage,key),{draft:wire(draft),editor});
  assert.equal(structure.readStructureDraft(storage,otherTenant).draft.company,undefined);
  structure.resetStructureDraft(storage,key);
  assert.equal(structure.readStructureDraft(storage,key).draft.company,undefined);
  assert.ok(data.has(otherTenant) && data.has(otherUser));
  structure.clearUserStructureDrafts(storage,'user');
  assert.deepEqual([...data.keys()],[otherUser]);
});

test('typed recovery uses the catalog type and ignores a different stored type', () => {
  const key = structure.structureKey('user','tenant','sales','type-1');
  const storage = {getItem: () => JSON.stringify({draft})};
  const accepted = {...draft.type!, name:'Catalog label'};
  assert.equal(structure.readStructureDraft(storage,key,accepted).draft.type,accepted);
  assert.equal(structure.readStructureDraft(storage,key,accepted).draft.externalReference,draft.externalReference);
  const other = ref('type-2');
  assert.equal(structure.readStructureDraft(storage,key,other).draft.type,other);
  assert.equal(structure.readStructureDraft(storage,key,other).draft.company,undefined);
});

test('panel sizes and tab recover separately from the draft and follow its scope and reset', () => {
  const key = structure.structureKey('user','tenant','sales','type-1');
  const purchase = structure.structureKey('user','tenant','purchases','type-1');
  const data = new Map<string,string>([[key,JSON.stringify({draft})]]);
  const storage = {getItem:(id:string)=>data.get(id) ?? null, setItem:(id:string,value:string)=>data.set(id,value), removeItem:(id:string)=>data.delete(id)};
  const layout = {headerWidth:32, widgetsHeight:25, tab:'partner' as const};
  structure.writeStructureLayout(storage,key,layout);
  assert.deepEqual(structure.readStructureLayout(storage,key),layout);
  assert.equal(structure.readStructureLayout(storage,purchase).tab,'lines');
  assert.equal(structure.readStructureDraft(storage,key).draft.company?.id,company.id);
  assert.equal(structure.readStructureLayout({getItem:()=>'{"headerWidth":-10,"widgetsHeight":200,"tab":"other"}'},key).headerWidth,undefined);
  structure.resetStructureDraft(storage,key);
  assert.equal(data.size,0);
});

test('a recovered draft discards the retired subject while retaining other fields', () => {
  const recovered = structure.readStructureDraft({getItem: () => JSON.stringify({draft: {...draft, subject:'Legacy only'}})}, 'legacy');
  assert.equal(recovered.draft.publicNotes, draft.publicNotes);
  assert.ok(!Object.hasOwn(recovered.draft,'subject'));
  assert.ok(!Object.hasOwn(wire(structure.structureCommand('sales',recovered.draft,'PUBLIC')).body,'subject'));
});

test('company customization proposes defaults and excludes hidden values from previews', () => {
  const profile: structure.CompanyDocumentProfile = {
    customization: {fields:{externalReference:{mode:'REQUIRED',defaultValue:'Proposed'},currencyCode:{mode:'OPTIONAL',defaultValue:'EUR'},internalNotes:{mode:'HIDDEN'}},requiredPartyRoles:['ISSUER','SHIP_TO']},
    customizationReferences:{currencyCode:ref('EUR','Euro')},
  };
  const initial = structure.applyStructureDefaults({...structure.blankStructure(),company,type:draft.type}, profile, 'it');
  assert.equal(initial.externalReference,'Proposed');
  assert.equal(initial.currency?.id,'EUR');
  const changed = {...initial,externalReference:'',currency:undefined,internalNotes:'must not leave the browser'};
  assert.deepEqual(structure.structureRequirements(changed,profile),{context:['salesOrganizationId'],fields:['externalReference'],parties:['SOLD_TO','SHIP_TO','BILL_TO','PAYER']});
  const command = wire(structure.structureCommand('sales',changed,'OPERATIONAL',profile));
  assert.equal(command.body.currencyCode,undefined);
  assert.equal(command.body.externalReference,undefined);
  assert.equal(command.body.internalNotes,undefined);
});

test('new document language follows the interface unless configured or hidden', () => {
  const draft = structure.blankStructure();
  const apply = (locale: string, fields: structure.CompanyDocumentCustomization['fields'] = {}) =>
    structure.applyStructureDefaults(draft, {customization: {fields}}, locale).languageCode;
  assert.equal(apply('it'), 'it');
  assert.equal(apply('en'), 'en');
  assert.equal(apply('en', {languageCode:{mode:'OPTIONAL', defaultValue:'it'}}), 'it');
  assert.equal(apply('en', {languageCode:{mode:'REQUIRED', defaultValue:'fr'}}), 'en');
  assert.equal(apply('en', {languageCode:{mode:'HIDDEN'}}), '');
  const recovered = (languageCode: string) => structure.readStructureDraft({getItem: () => JSON.stringify({draft:{...draft, languageCode}})}, 'saved').draft;
  assert.equal(recovered('it').languageCode, 'it');
  assert.equal(recovered('').languageCode, '');
  assert.equal(recovered('fr').languageCode, '');
});

test('typed route recovery accepts only one well-formed document type identifier', () => {
  const id = '0fba2c39-aaf9-468b-859d-fb721118a7b3';
  assert.equal(structure.structureTypeFromSearch(`?view=sales-documents&documentType=${id}`),id);
  for (const search of ['', '?documentType=SALES_ORDER', `?documentType=${id}&documentType=${id}`]) {
    assert.equal(structure.structureTypeFromSearch(search),'');
  }
});

test('type tiles use all pages of the contextual catalog and need an authorized company', async () => {
  const rows = Array.from({length:101},(_,index) => ref(`type-${index}`));
  const calls: string[] = [];
  async function read<T>(path:string): Promise<documents.DocumentPage<T>> {
    calls.push(path);
    const items = path.includes('/companies') ? [company] : rows.slice(path.includes('page=1&') ? 0 : 100, path.includes('page=1&') ? 100 : 101);
    return {items:items as T[], total:path.includes('/companies') ? 1 : rows.length};
  }
  assert.deepEqual(await structure.loadStructureTypes('purchases',read),{types:rows,hasCompany:true});
  assert.deepEqual(calls,[
    '/document/structure/companies?page=1&pageSize=1',
    '/document/structure/purchases/options?kind=types&companyId=company-1&page=1&pageSize=100',
    '/document/structure/purchases/options?kind=types&companyId=company-1&page=2&pageSize=100',
  ]);
  let count = 0;
  assert.deepEqual(await structure.loadStructureTypes('sales',async () => {count++;return {items:[],total:0};}),{types:[],hasCompany:false});
  assert.equal(count,1);
});

const source = readFileSync(new URL('../components/document-structure-workspace.tsx',import.meta.url),'utf8');
const require = createRequire(import.meta.url);
const code = ts.transpileModule(source,{compilerOptions:{esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
type Call = {path:string; method:string; body?:unknown; signal?:AbortSignal};
function harness(locale:string, respond:(call:Call)=>unknown, recovery:structure.StructureRecovery = {draft:completeDraft}, verifiedCompany = company.id,
  profile:structure.CompanyDocumentProfile = {customization:{}}) {
  const messages = JSON.parse(readFileSync(new URL(`../messages/${locale}.json`,import.meta.url),'utf8'));
  const translator = (namespace:string) => createTranslator({locale,messages,namespace});
  const calls:Call[] = [], slots:unknown[] = [recovery,verifiedCompany,undefined,'OPERATIONAL',false,'',0,'',{companyId:company.id,profile}];
  const refs: {current:unknown}[] = [];
  let slot=0, refSlot=0, renderingChildren=false;
  const tags:Record<string,string> = {Button:'button',Table:'table',TableHeader:'thead',TableBody:'tbody',TableRow:'tr',TableHead:'th',TableCell:'td',Label:'label',Input:'input',Textarea:'textarea'};
  const ui = new Proxy({}, {get:(_target,name:string)=>(props:Record<string,unknown>)=>React.createElement(tags[name] ?? 'div',
    Object.fromEntries(Object.entries(props).filter(([key])=>['children','role','className','value','colSpan','scope','disabled'].includes(key) || key.startsWith('aria-') || key.startsWith('data-')).map(([key,value])=> key==='value' && ['Input','Textarea'].includes(name) ? ['defaultValue',value] : [key,value])))});
  const module = {exports:{} as {DocumentStructureWorkspace:(props:object)=>React.ReactNode}};
  runInNewContext(code,{module,exports:module.exports,AbortController,sessionStorage:{setItem(){}},require:(name:string)=>{
    if (name==='react') return {...React,useCallback:(fn:unknown)=>fn,useState:(initial:unknown)=>{
      if (renderingChildren) return [initial,()=>{}];
      const index=slot++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index],(value:unknown)=>{slots[index]=value;}];
    },useEffect:()=>{},useRef:(current:unknown)=>(refs[refSlot++] ??= {current}),useSyncExternalStore:()=>true};
    if (name==='next-intl') return {useLocale:()=>locale,useTranslations:translator};
    if (name==='@/lib/api') return {ApiError,api:async (path:string,method:string,body:unknown,options:{signal?:AbortSignal})=>{
      const call={path,method,body,signal:options?.signal}; calls.push(call);return respond(call);
    }};
    if (name==='@/lib/document-structure') return structure;
    if (name==='@/lib/documents') return documents;
    if (name==='@/lib/model') return model;
    if (name==='@/lib/locales') return require('../lib/locales.ts');
    if (name==='@/components/document-language-select') return {DocumentLanguageSelect:()=>null};
    if (name==='@/components/business-partner-search') return {partnerSearchParams:(criteria:Record<string,string>)=>criteria};
    if (name.startsWith('@/components/ui/')) return ui;
    return require(name);
  }});
  const tree = () => {slot=0;refSlot=0;return module.exports.DocumentStructureWorkspace({area:recovery.draft.type?.commercialContextType === 'PURCHASE' ? 'purchases' : 'sales',session:operator,tenant:'t',documentType:recovery.draft.type ?? draft.type,scope:(path:string)=>`${path}${path.includes('?')?'&':'?'}tenantId=t`,onError:()=> 'API refusal'});};
  const button = (label:string) => find(tree(),node=>Array.isArray(node.props?.children) ? node.props.children.includes(label) && typeof node.props.onClick==='function' : node.props?.children===label && typeof node.props.onClick==='function');
  const render = () => {
    const root = tree();
    renderingChildren = true;
    try {return renderToStaticMarkup(root);} finally {renderingChildren = false;}
  };
  return {tree,button,calls,render};
}
const tick = () => new Promise(resolve=>setImmediate(resolve));
const pendingWizard = {draft, wizard:{step:'header' as const, original:{...structure.blankStructure(),type:draft.type}}};

test('document composition puts its commands in the bottom summary without another back control', () => {
  const h = harness('en',()=>null);
  const tree = h.tree();
  const summary = find(tree,node=>node.type === 'footer' && node.props['aria-label'] === 'Summary');
  assert.ok(find(summary,node=>node.props?.children === 'Preview'), 'preview action belongs to the bottom summary');
  assert.equal(h.button('Document types'),undefined);
  assert.equal(find(tree,node=>node.props?.id === 'structure-document-type'),undefined);
});

test('composition has nested resize groups, neutral header fields, and line tabs in both locales', () => {
  for (const [locale, lines, more] of [['it','Linee','Altre informazioni'], ['en','Lines','More information']]) {
    const tree = harness(locale,()=>null).tree();
    const layout = find(tree,node=>Object.hasOwn(node.props ?? {},'data-structure-layout'));
    const horizontal = find(layout,node=>node.props?.orientation === 'horizontal');
    assert.ok(horizontal);
    assert.deepEqual(wire(horizontal.props.defaultLayout),{'document-header-pane':17,'document-detail-pane':83});
    assert.ok(find(layout,node=>node.props?.orientation === 'vertical'));
    const widgets = find(layout,node=>Object.hasOwn(node.props ?? {},'data-structure-widgets'));
    assert.ok(widgets);
    assert.ok(find(layout,node=>node.props?.variant === 'line' && find(node,tab=>tab.props?.value === 'lines' && tab.props?.children === lines)));
    assert.ok(find(layout,node=>node.props?.value === 'partner' && node.props?.children === 'Partner'));
    assert.ok(find(layout,node=>node.props?.kind === 'companies'));
    assert.equal(find(layout,node=>node.props?.variant === 'muted'),undefined);
    assert.equal(find(layout,node=>node.props?.children === more),undefined);
    assert.ok(find(layout,node=>Object.hasOwn(node.props ?? {},'data-document-header-separator')));
    assert.equal(find(layout,node=>node.type === 'details'),undefined);
  }
});

test('partner widget uses a shadcn Item link and opens the existing tab', () => {
  for (const [locale, context, role, label, area] of [
    ['it','SALES','SOLD_TO','Cliente','sales'], ['en','PURCHASE','SUPPLIER','Supplier','purchases'],
  ] as const) {
    const assigned = {role,sourceType:'BUSINESS_PARTNER',partner:ref('widget-partner','Selected party'),address:ref('selected-address')} as const;
    const draftWithParty = {...completeDraft,type:{...draft.type!,commercialContextType:context},parties:[assigned,...completeDraft.parties]};
    const h = harness(locale,()=>null,{draft:draftWithParty});
    const pane = find(h.tree(), node=>Object.hasOwn(node.props ?? {},'data-structure-widgets'));
    const details = find(pane,node=>node.type?.name === 'PartyOverview');
    const path = new URL(details.props.path, 'https://fixture.invalid');
    assert.equal(path.pathname,`/document/structure/${area}/party-summary`);
    assert.equal(path.searchParams.get('businessPartnerId'),'widget-partner');
    assert.equal(path.searchParams.get('sourceAddressId'),'selected-address');
    assert.equal(path.searchParams.get('tenantId'),'t');
    const html = h.render();
    assert.match(html, /data-document-partner-widget[^>]*>(?:<div[^>]*>)*<a[^>]*href="#document-partner-tabs"/);
    assert.match(html, /data-partner-widget-compact/);
    assert.match(html, /data-partner-widget-full/);
    assert.ok(details.props.widget.actionLabel.includes(label));
    details.props.widget.onOpen();
    assert.equal(find(h.tree(),node=>typeof node.props?.onValueChange === 'function' && ['lines','partner'].includes(node.props.value)).props.value,'partner');
    assert.deepEqual(h.calls,[]);
  }
  assert.doesNotMatch(harness('en',()=>null,{...pendingWizard,draft:completeDraft}).render(), /data-document-partner-widget/);
});

test('commercial widgets stay visible without an assigned party and do not load unverified details', () => {
  const purchase = {...structure.blankStructure(),type:{...draft.type!,commercialContextType:'PURCHASE' as const}};
  for (const [locale, recovery, verifiedCompany, role] of [
    ['it',{draft},company.id,'Cliente'],
    ['en',{draft:purchase},company.id,'Supplier'],
    ['en',{draft:completeDraft},'unverified','Customer'],
  ] as const) {
    const h = harness(locale,()=>null,recovery,verifiedCompany);
    const pane = find(h.tree(), node=>Object.hasOwn(node.props ?? {},'data-structure-widgets'));
    const widget = find(pane,node=>node.type?.name === 'PartyOverview');
    assert.ok(widget, `${role} widget remains visible`);
    assert.equal(widget.props.widget.label,role);
    assert.equal(widget.props.name,'—');
    assert.equal(widget.props.code,undefined);
    assert.equal(widget.props.path,undefined);
    assert.match(h.render(), /data-document-partner-widget/);
  }
  const nonCommercial = {...draft,type:{...draft.type!,commercialContextType:'NONE' as const}};
  assert.doesNotMatch(harness('en',()=>null,{draft:nonCommercial}).render(), /data-document-partner-widget/);
});

test('Partner edits the same document draft without a separate card, wizard or remote write', () => {
  const h = harness('en',()=>null,{draft},company.id,{customization:{requiredPartyRoles:['ISSUER']}});
  const panel = () => find(h.tree(), node=>node.props?.value === 'partner' && !!find(node,child=>child.type?.name === 'PartyRoleTable'));
  const roles = () => find(panel(),node=>node.type?.name === 'PartyRoleTable');
  assert.ok(panel());
  assert.equal(find(h.tree(),node=>node.props?.title === 'Parties'),undefined);
  assert.equal(roles().props.parties[1].address.id,'address-1');
  roles().props.onChange(1,undefined);
  assert.equal(roles().props.parties.length,1);
  assert.equal(h.button('Apply'),undefined);
  assert.match(h.render(), /LOGISTIC-CODE/);
  assert.match(h.render(), /Public header note/);
  assert.deepEqual(h.calls.filter(call=>call.method !== 'GET'),[]);
});

test('Partner shows one table ordered by commercial context and enabled flags', () => {
  const roles = (h: ReturnType<typeof harness>) =>
    find(h.tree(), node=>node.type?.name === 'PartyRoleTable' && node.props.title === 'Partner')?.props.roles;
  assert.deepEqual(wire(roles(harness('en',()=>null))),['SOLD_TO','SHIP_TO','ISSUER','BILL_TO','PAYER']);
  const purchase = {...draft,type:{...draft.type!,commercialContextType:'PURCHASE'}};
  assert.deepEqual(wire(roles(harness('en',()=>null,{draft:purchase}))),['SUPPLIER','ISSUER']);
  const configured = harness('en',()=>null,{draft:purchase},company.id,{customization:{requiredPartyRoles:['CARRIER']}});
  assert.deepEqual(wire(roles(configured)),['SUPPLIER','ISSUER','CARRIER']);
});

test('wizard keeps its collapsed disclosure, while Partner has a single table without section headings', () => {
  for (const [locale, title, other, customer] of [['it','Ruoli partner','Altri ruoli partner','Cliente'],['en','Partner roles','Other partner roles','Customer']]) {
    const h = harness(locale,()=>null,{...pendingWizard,wizard:{...pendingWizard.wizard,step:'parties'}});
    const html = h.render();
    assert.match(html,new RegExp(`<h2[^>]*>${title}</h2>`));
    assert.doesNotMatch(html,/<h[23][^>]*>(Soggetti|Parties|Partner principale|Main partner)<\/h[23]>/);
    assert.match(html,new RegExp(`<details(?![^>]*\\bopen\\b)[^>]*><summary[^>]*>${other}`));
    assert.match(html,new RegExp(`id="wizard-party-SOLD_TO-label">${customer}</span>`));
    assert.doesNotMatch(html,/>\*<\/span>/);
    const direct = harness(locale,()=>null).render();
    assert.doesNotMatch(direct,new RegExp(`<details|>${title}<|>${other}<`));
    assert.equal(direct.match(/data-party-role-table/g)?.length,1);
    assert.match(direct,/<table[^>]*data-party-role-table[^>]*aria-label="Partner"/);
  }
});

test('wizard has two steps in a modal above the unchanged document workspace', () => {
  const h = harness('en', () => null, pendingWizard);
  const html = h.render();
  assert.match(html, /data-document-wizard/);
  assert.match(html, /data-structure-layout/);
  assert.doesNotMatch(html, /Lines and preview/);
  assert.doesNotMatch(html, /structure-document-type|Document type<|value="Sales order"/);
  assert.doesNotMatch(html, /More information/);
  assert.match(html, /data-document-header-separator/);
  assert.match(html, /aria-current="step"[^>]*>.*Header/);
});

test('direct editing omits required-field and role reminders without relaxing preview checks', () => {
  const profile: structure.CompanyDocumentProfile = {customization:{requiredPartyRoles:['ISSUER']}};
  for (const [locale, preview, headerReminder, partyReminder] of [
    ['it','Anteprima','Campi obbligatori da compilare','Soggetti obbligatori mancanti'],
    ['en','Preview','Complete these required fields','Missing required parties'],
  ]) {
    const incomplete = {draft:{...draft,organization:undefined,parties:[]}};
    const h = harness(locale,()=>null,incomplete,company.id,profile);
    const html = h.render();
    assert.doesNotMatch(html,/data-document-wizard/);
    assert.ok(!html.includes(headerReminder), headerReminder);
    assert.ok(!html.includes(partyReminder), partyReminder);
    const organization = find(h.tree(), node=>node.props?.kind === 'sales-organizations');
    assert.equal(organization.props.required,true);
    assert.equal(h.button(preview).props.disabled,true);
    const missingRole = harness(locale,()=>null,{draft:{...draft,parties:[]}},company.id,profile);
    assert.equal(missingRole.button(preview).props.disabled,true);
    assert.equal(harness(locale,()=>null,{draft:completeDraft},company.id,profile).button(preview).props.disabled,false);
  }
});

test('wizard keeps date, site and commercial organization visible and disabled before company selection', () => {
  const h = harness('en', () => null, {...pendingWizard,draft:pendingWizard.wizard.original});
  const tree = h.tree();
  for (const selector of [{id:'date'}, {kind:'sites'}, {kind:'sales-organizations'}]) {
    const field = find(tree,node=>Object.entries(selector).every(([key,value])=>node.props?.[key]===value));
    assert.ok(field,JSON.stringify(selector));
    assert.equal(field.props.disabled,true,JSON.stringify(selector));
  }
  assert.equal(h.button('Next').props.disabled,true);
});

for (const [context, organization] of [['SALES','sales-organizations'], ['PURCHASE','purchasing-organizations']] as const) {
  test(`${context} header puts organization, site and date after company`, () => {
    const composition = {...draft, type:{...draft.type!, commercialContextType:context}};
    for (const wizard of [undefined, {...pendingWizard.wizard, original:composition}]) {
      const {tree} = harness('en',()=>null,{draft:composition,wizard});
      const order: string[] = [];
      find(tree(), node => {
        const field = node.props?.kind ?? node.props?.id;
        if (['companies',organization,'sites','date'].includes(field)) order.push(field);
        return false;
      });
      assert.deepEqual(order,['companies',organization,'sites','date'], wizard ? 'wizard' : 'direct editor');
    }
  });
}

test('wizard shows additional fields without disclosure or a redundant missing-field summary', () => {
  const h = harness('en', () => null, {...pendingWizard,draft:{...draft,organization:undefined}}, company.id,
    {customization:{fields:{internalNotes:{mode:'HIDDEN'}}}});
  const html = h.render();
  assert.doesNotMatch(html,/<details|Complete these required fields/);
  assert.match(html,/External reference/);
  assert.doesNotMatch(html,/Internal note/);
  assert.equal(h.button('Next').props.disabled,true);
});

test('wizard checks each step independently and never previews on Next', () => {
  const h = harness('en', () => {throw new Error('wizard must not submit');}, pendingWizard, company.id,
    {customization:{requiredPartyRoles:['SHIP_TO']}});
  assert.match(h.render(), /aria-current="step"[^>]*>.*Header/);
  assert.equal(h.button('Customer view').props.disabled, true);
  h.button('Next').props.onClick();
  assert.match(h.render(), /id="wizard-party-SHIP_TO-label">Ship-to party<\/span>/);
  const finish = h.button('Apply');
  assert.equal(finish.props.disabled, true);
  finish.props.onClick();
  assert.equal(h.button('Customer view').props.disabled, true);
  assert.deepEqual(h.calls, []);
});

test('wizard searches partners without addresses and opens a separate address action', async () => {
  const h = harness('en', () => ({items:[],total:0}), pendingWizard, company.id,
    {customization:{requiredPartyRoles:['ISSUER','SHIP_TO']}});
  h.button('Next').props.onClick();
  const table = (title='Partner roles') => {
    const node = find(h.tree(), element=>element.type?.name === 'PartyRoleTable' && element.props.title === title);
    assert.ok(node);
    return node.type(node.props);
  };
  const lookup = (id: string) => find(table(), node=>node.props?.id === id);
  const shipTo = lookup('wizard-party-SHIP_TO');
  assert.equal(shipTo.props.required, true);
  assert.equal(lookup('wizard-party-SUPPLIER'), undefined);
  assert.ok(find(table('Other partner roles'), node=>node.props?.path?.includes('sourceAddressId=address-1')));
  assert.equal(lookup('wizard-party-BILL_TO-address'), undefined);
  assert.equal(find(table('Other partner roles'), node=>node.props?.id === 'wizard-party-ISSUER').props.company.name, 'Authorized company');
  assert.doesNotMatch(h.render(), /Add party|Confirm party/);
  const box = shipTo.type(shipTo.props);
  await box.props.load({search:'transport',page:1,pageSize:25,signal:new AbortController().signal});
  assert.match(h.calls[0].path, /kind=business-partners/);
  assert.equal(box.props.advanced.profile,'geography');
  await box.props.advanced.load({criteria:{bpCode:'VETT',bpCity:'Torino'},page:2,pageSize:25,signal:new AbortController().signal});
  const advancedUrl = new URL(h.calls[1].path,'https://fixture.invalid');
  for (const [key,value] of Object.entries({kind:'business-partners',companyId:company.id,documentTypeId:draft.type!.id,bpCode:'VETT',bpCity:'Torino',page:'2'})) {
    assert.equal(advancedUrl.searchParams.get(key),value,key);
  }
  assert.equal(box.props.getGroup, undefined);
  const partner = ref('transport-partner', 'Transport partner');
  shipTo.props.onChange({partner});
  assert.equal(lookup('wizard-party-SHIP_TO').props.value.partner, partner);
  assert.ok(find(table(), node=>node.props?.['aria-label'] === 'Addresses: Ship-to party'));
  assert.equal(h.button('Apply').props.disabled, true);
  assert.deepEqual(h.calls.map(call=>call.method), ['GET','GET']);
});

test('party table presents a summary column and localized examples for every role', () => {
  for (const [locale, heading, example] of [['it','Dati e contatti','Es.'],['en','Details and contacts','E.g.']]) {
    const h = harness(locale, () => null, {...pendingWizard,wizard:{...pendingWizard.wizard,step:'parties'}},company.id,
      {customization:{requiredPartyRoles:[...structure.partyRoles]}});
    const html = h.render();
    assert.ok(html.includes(heading));
    assert.equal(html.split(example).length - 1, structure.partyRoles.length);
    const table = find(h.tree(), node=>node.type?.name === 'PartyRoleTable' && node.props.roles.includes('BILL_TO'));
    const rows = table.type(table.props);
    const issuer = find(rows, node=>node.props?.path?.includes('/party-summary') && !node.props.path.includes('businessPartnerId='));
    assert.ok(issuer);
    const billTo = find(rows, node=>node.props?.path?.includes('businessPartnerId=partner-1'));
    assert.ok(billTo.props.path.includes('sourceAddressId=address-1'));
    assert.ok(billTo.props.path.includes('documentTypeId=type-1'));
    assert.ok(billTo.props.path.includes('documentDate=2026-12-04'));
    assert.ok(billTo.props.path.includes('tenantId=t'));
  }
});

test('recovery retains an open wizard but does not reopen a completed legacy draft', () => {
  const profile: structure.CompanyDocumentProfile = {customization:{fields:{externalReference:{mode:'REQUIRED'}},requiredPartyRoles:['SHIP_TO']}};
  const read = (input:unknown) => structure.readStructureDraft({getItem:()=>JSON.stringify(input)}, 'scoped');
  const restored = read({...pendingWizard,wizard:{...pendingWizard.wizard,step:'parties'}});
  assert.equal(restored.wizard?.step, 'parties');
  assert.equal(harness('en',()=>null,restored,company.id,profile).button('Apply').props.disabled, true);
  const missingHeader = harness('en',()=>null,{...restored,draft:{...draft,externalReference:' '}},company.id,profile);
  assert.equal(missingHeader.button('Next').props.disabled,true);
  assert.equal(find(missingHeader.tree(),node=>node.props?.id==='header-externalReference')?.props.required,true);
  assert.doesNotMatch(missingHeader.render(), /Complete these required fields/);
  assert.equal(missingHeader.button('Customer view').props.disabled,true);
  assert.equal(read({draft,step:'lines'}).wizard, undefined);
  assert.equal(read({draft,step:'lines'}).draft.lines.length, 2);
  assert.equal(read({draft,step:'parties'}).wizard?.step, 'parties');
  assert.equal(read({...restored,editor:{kind:'party',draft:draft.parties[0]}}).editor, undefined);
  assert.equal(read(null).wizard?.step, 'header');
});

test('recover legacy party-only wizard edits as part of the shared workspace draft', () => {
  const staged = {...draft,publicNotes:'Not an editable field',lines:[],parties:[draft.parties[0]]};
  const restored = structure.readStructureDraft({getItem:()=>JSON.stringify({draft:staged,wizard:{step:'parties',partiesOnly:true,original:draft}})},'scoped');
  assert.equal(restored.wizard,undefined);
  assert.deepEqual(restored.draft,wire({...draft,parties:staged.parties}));
  const h = harness('en',()=>null,restored,company.id,{customization:{fields:{siteId:{mode:'REQUIRED'}}}});
  assert.equal(h.button('Next'),undefined);
  assert.equal(h.button('Apply'),undefined);
  assert.equal(h.button('Customer view').props.disabled,true);
  assert.match(h.render(),/LOGISTIC-CODE/);
  assert.doesNotMatch(h.render(),/address-1|Not an editable field/);
});

test('Apply transfers the staged draft, Cancel does not', () => {
  const applied = harness('en',()=>null,{...pendingWizard,draft:completeDraft});
  assert.doesNotMatch(applied.render(), /LOGISTIC-CODE/);
  applied.button('Next').props.onClick();
  applied.button('Apply').props.onClick();
  assert.doesNotMatch(applied.render(), /data-document-wizard/);
  assert.match(applied.render(), /LOGISTIC-CODE/);
  assert.equal(applied.button('Customer view').props.disabled,false);
  assert.equal(applied.calls.length,0);

  const cancelled = harness('en',()=>null,pendingWizard);
  cancelled.button('Cancel').props.onClick();
  assert.doesNotMatch(cancelled.render(), /data-document-wizard|LOGISTIC-CODE/);
  assert.equal(cancelled.button('Customer view').props.disabled,true);
  assert.equal(cancelled.calls.length,0);
});
const publicResult = {
  header:{externalReference:'Customer reference',documentDate:'2026-12-04',currencyCode:'EUR',publicNotes:'Public header note'},
  parties:[{role:'BILL_TO',legalName:'Customer name',address:{city:'Torino'}}],
  lines:[{lineType:'ITEM',description:'Customer item',quantity:'1.25',uomCode:'NR',displayItemCode:'COMMERCIAL-CODE',publicNotes:'Public item note'}],
};

test('customer view calls the separate server projection and renders only its fields and count', async () => {
  for (const [locale,button,quantity,oneLine] of [['it','Vista cliente','1,25','1 riga'],['en','Customer view','1.25','1 line']]) {
    const h=harness(locale, call=>call.path==='/session' ? operator : publicResult);
    const initial=h.render();
    assert.match(initial,/LOGISTIC-CODE/);
    assert.match(initial,/INTERNAL-TEXT/);
    assert.ok(initial.includes(locale==='it' ? 'Q.tà' : 'Q.ty'));
    h.button(button).props.onClick();
    await tick();
    assert.deepEqual(h.calls.map(x=>x.path),['/session','/document/structure/sales/preview?companyId=company-1&tenantId=t']);
    assert.equal((h.calls[1].body as {view:string}).view,'PUBLIC');
    const html=h.render();
    for (const text of ['Customer reference','Customer name','Customer item','COMMERCIAL-CODE','Public item note',quantity,oneLine]) assert.ok(html.includes(text),text);
    for (const text of ['Working reference','LOGISTIC-CODE','INTERNAL-HEADER','INTERNAL-ITEM','INTERNAL-TEXT','Authorized company']) assert.ok(!html.includes(text),text);
  }
});

test('preview is unavailable for an unverified workspace company or a revoked session', async () => {
  const unverified=harness('en',()=>{throw new Error('must not fetch');},{draft},'different-company');
  assert.equal(unverified.button('Customer view').props.disabled,true);
  assert.equal(unverified.calls.length,0);
  const revoked=harness('en',()=>({...operator,permissions:['document-types.read']}));
  revoked.button('Customer view').props.onClick();
  await tick();
  assert.deepEqual(revoked.calls.map(x=>x.path),['/session']);
  assert.match(revoked.render(),/API refusal/);
});

test('leaving customer preview aborts its request and ignores a late result', async () => {
  let finish:(value:unknown)=>void = ()=>{};
  const pending=new Promise(resolve=>{finish=resolve;});
  const h=harness('en',call=>call.path==='/session' ? operator : pending);
  h.button('Customer view').props.onClick();
  await tick();
  const request = h.calls.find(x=>x.method==='POST');
  assert.ok(request);
  h.button('Operational view').props.onClick();
  assert.equal(request.signal?.aborted,true);
  finish(publicResult);
  await tick();
  assert.match(h.render(),/INTERNAL-TEXT/);
  assert.doesNotMatch(h.render(),/Customer reference/);
});
