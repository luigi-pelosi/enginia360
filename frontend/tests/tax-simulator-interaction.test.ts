import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,identity,uuid,root,version} from './tax-rules-harness.ts';
import {emptyTaxDeterminationInput} from '../lib/tax-rules.ts';
test('draft preview includes shared rules and excludes other companies without truncating pagination',async()=>{const other={...root,id:uuid(20),company_id:uuid(99),versions:[{...version,id:uuid(21)}]},company={...root,id:uuid(30),company_id:uuid(6),versions:[{...version,id:uuid(31)}]};const h=harness('simulator',{initial:initial(),handler:(p:string)=>{if(p.startsWith('/tax/rules?')){const q=new URLSearchParams(p.split('?')[1]);assert.equal(q.has('company_id'),false,'an exact company filter would silently exclude shared rules');return {items:[root,other,company],total:3,page:1,pageSize:20};}if(p==='/tax/rules/'+other.id)return other;if(p==='/tax/rules/'+company.id)return company;}});await h.settle();h.byId('tax-sim-preview-select').props.onClick();await h.settle();assert.ok(h.find(n=>n.props?.type==='checkbox'&&n.props?.['data-version-id']===version.id));assert.equal(h.find(n=>n.props?.['data-version-id']===uuid(21)),undefined);h.unmount();});
const initial=()=>({input:{...emptyTaxDeterminationInput(),company_id:uuid(6),business_partner_id:uuid(7),item_id:uuid(9),tax_type_id:root.tax_type_id,tax_date:'2026-11-27'},drafts:[],submitted:null,comparison:null,tab:'context'});
test('fresh company selection waits for type and valid date before contextual registration lookup',async()=>{const h=harness('simulator');await h.settle();h.change('tax-sim-company',uuid(6));await h.settle();assert.equal(h.calls.filter(c=>c.path.includes('determination-lookups')&&c.path.includes('company_id=')).length,0);h.change('tax-sim-type',root.tax_type_id);await h.settle();assert.ok(h.calls.some(c=>c.path.includes('determination-lookups')&&c.path.includes('company_id=')&&c.path.includes('tax_type_id=')));h.unmount();});
test('missing source read authority disables authorized source search and execution',async()=>{const h=harness('simulator',{initial:initial(),session:{...identity,permissions:identity.permissions.filter(p=>p!=='catalog-items.read')}});await h.settle();assert.equal(h.byId('tax-sim-choose-item').props.disabled,true);assert.equal(h.byId('tax-sim-run'),undefined);assert.equal(h.calls.some(c=>c.path.includes('determination-options')),false);h.unmount();});
test('fiscal advanced search cannot open or request options without a company and partner read authority',async()=>{
 const draft=initial();
 for(const options of [{initial:{...draft,input:{...draft.input,company_id:''}}},{initial:draft,session:{...identity,permissions:identity.permissions.filter(p=>p!=='business-partners.read')}}]){
  const h=harness('simulator',options);await h.settle();
  const trigger=h.byId('tax-sim-choose-partner');assert.equal(trigger.props.disabled,true);trigger.props.onClick();await h.settle();
  assert.equal(h.find(n=>n.type?.name==='BusinessPartnerSearch'),undefined);
  assert.ok(h.calls.every(c=>!c.path.includes('determination-options')));h.unmount();
 }
});
test('real component submits unknown facts unchanged and does not infer source facts',async()=>{const h=harness('simulator',{initial:initial()});await h.settle();await h.byId('tax-sim-run').props.onClick();await h.settle();const posted=h.calls.find(c=>c.method==='POST');assert.equal(posted.body.partner_acting_as_taxable_person,null);assert.equal(posted.body.transaction_facts.ordinary_vat_territory_confirmed,null);assert.equal(posted.body.transaction_facts.special_tax_treatment,null);assert.equal(h.state.submitted.output.outcome,'INCOMPLETE_CONTEXT');h.unmount();});
test('refresh and remount preserve submitted/comparison snapshots with no POST',async()=>{const storage=new Map<string,string>(),h=harness('simulator',{storage,initial:initial()});await h.settle();await h.byId('tax-sim-run').props.onClick();await h.settle();h.byId('tax-sim-pin').props.onClick();await h.settle();h.change('tax-sim-source-reference','Changed');await h.settle();assert.ok(h.byId('tax-sim-stale'));assert.equal(h.state.submitted.input.transaction_facts.source_reference,null);assert.equal(h.state.comparison.input.transaction_facts.source_reference,null);h.unmount();const recovered=harness('simulator',{storage});await recovered.settle();recovered.byId('tax-sim-refresh').props.onClick();await recovered.settle();assert.equal(recovered.calls.some(c=>c.method==='POST'),false);assert.equal(recovered.state.comparison.output.outcome,'INCOMPLETE_CONTEXT');recovered.unmount();});
test('determine never includes selected draft IDs and renders real 422 trace',async()=>{const h=harness('simulator',{initial:{...initial(),drafts:[version.id]},fetch:()=>({ok:false,status:422,json:async()=>({error:'tax_determination_no_matching_rule',outcome:'NO_MATCHING_RULE',trace:{candidates:[{ruleId:root.id,priority:100,result:'NO_MATCH'}]}})})});await h.settle();await h.byId('tax-sim-determine').props.onClick();await h.settle();const post=h.calls.find(c=>c.method==='POST');assert.equal('draft_version_ids' in post.body,false);assert.equal(h.state.submitted.output.outcome,'NO_MATCHING_RULE');assert.equal(h.state.submitted.output.trace.candidates[0].priority,100);h.unmount();});
test('source selection uses authorized paged search and stable tax identifier IDs',async()=>{const h=harness('simulator',{initial:initial()});await h.settle();h.byId('tax-sim-choose-partner').props.onClick();await h.settle();h.change('tax-sim-source-search','paged query');await h.settle();assert.ok(h.calls.some(c=>c.path.includes('kind=partner')&&c.path.includes('search=paged+query')&&c.path.includes('pageSize=20')));h.byId('tax-sim-source-'+uuid(7)).props.onClick();await h.settle();h.change('tax-sim-partner-identifier',uuid(8));await h.settle();assert.equal(h.state.input.partner_tax_identifier_id,uuid(8));assert.equal(h.state.input.partner_acting_as_taxable_person,null);h.unmount();});
test('advanced fiscal partner lookup keeps company scope, uses paged fiscal criteria, and commits only an explicit selection',async()=>{
 const draft=initial();
 const partner={id:uuid(71),code:'PARTNER-71',name:'Fiscal Partner',tax_identifiers:[{id:uuid(72),country_code:'IT',country_id:uuid(4),identifier_type:'VAT'}]};
 const h=harness('simulator',{initial:{...draft,input:{...draft.input,partner_tax_identifier_id:uuid(8)}},handler:(path:string)=>{
  if(path.includes('bpTaxId='))return {items:[partner],total:42,page:2,pageSize:20};
 }});
 const search=()=>h.find(n=>n.type?.name==='BusinessPartnerSearch');
 await h.settle();
 assert.equal(search(),undefined);
 h.byId('tax-sim-choose-item').props.onClick();await h.settle();assert.equal(search(),undefined);
 h.byId('tax-sim-choose-partner').props.onClick();await h.settle();
 assert.equal(search()?.props.profile,'fiscal');
 const signal=new AbortController().signal;
 const page=await search().props.load({criteria:{bpCode:'PARTNER',bpName:'Fiscal Partner',bpTaxId:'IT 01.23',bpTaxType:'VAT',bpTaxCountry:'it'},page:2,pageSize:20,signal});
 const call=h.calls.at(-1);
 assert.equal(call.method,'GET');assert.equal(call.signal,signal);
 const url=new URL(call.path,'https://test.invalid');
 assert.equal(url.pathname,'/tax/determination-options');
 assert.deepEqual(Object.fromEntries(url.searchParams),{kind:'partner',company_id:uuid(6),bpCode:'PARTNER',bpName:'Fiscal Partner',bpTaxId:'IT 01.23',bpTaxType:'VAT',bpTaxCountry:'IT',page:'2',pageSize:'20'});
 assert.equal(page.total,42);assert.equal(h.state.input.business_partner_id,uuid(7));assert.equal(h.state.input.partner_tax_identifier_id,uuid(8));
 search().props.onSelect(page.items[0]);await h.settle();
 assert.equal(search(),undefined);assert.equal(h.state.input.business_partner_id,partner.id);assert.equal(h.state.input.partner_tax_identifier_id,null);
 assert.deepEqual(h.state.selectedSources.partner,partner);
 h.change('tax-sim-partner-identifier',uuid(72));await h.settle();assert.equal(h.state.input.partner_tax_identifier_id,uuid(72));
 assert.ok(h.calls.every(c=>c.method==='GET'));h.unmount();
});
test('simulator-only reader does not need rule or editor permissions',async()=>{const h=harness('simulator',{initial:initial(),session:{...identity,permissions:identity.permissions.filter(p=>!p.startsWith('tax-rules.')&&p!=='tax-determination.determine')},simPermissions:['read','simulate']});await h.settle();assert.ok(h.byId('tax-sim-run'));assert.equal(h.byId('tax-sim-determine'),undefined);assert.equal(h.byId('tax-sim-preview-select'),undefined);await h.byId('tax-sim-run').props.onClick();await h.settle();assert.equal(h.calls.filter(c=>c.method==='POST').length,1);h.unmount();});
test('fresh same-company action revocation prevents simulate POST',async()=>{let checks=0;const h=harness('simulator',{initial:initial(),handler:(p:string)=>p.includes('/determination-lookups')?{countries:[],types:[],companies:[],registrations:[],permissions:++checks===1?['read','simulate']:['read']}:undefined});await h.settle();await h.byId('tax-sim-run').props.onClick();await h.settle();assert.equal(h.calls.some(c=>c.method==='POST'),false);h.unmount();});
test('simulator fresh facts boolean control distinguishes unknown false and true',async()=>{const h=harness('simulator',{initial:initial()});await h.settle();h.change('tax-sim-taxable-person','false');await h.settle();assert.equal(h.state.input.partner_acting_as_taxable_person,false);h.change('tax-sim-ordinary-territory','false');await h.settle();assert.equal(h.state.input.transaction_facts.ordinary_vat_territory_confirmed,false);h.change('tax-sim-taxable-person','__unknown__');await h.settle();assert.equal(h.state.input.partner_acting_as_taxable_person,null);h.unmount();});
test('navigation and component actions share one bar and busy callback reflects reads',async()=>{const h=harness('simulator',{initial:initial(),navigation:'NAVIGATION'});await h.settle();assert.ok(h.find(n=>n.props?.role==='tablist'&&String(n.props.children?.[0])==='NAVIGATION'));assert.ok(h.busy.includes(true));assert.equal(h.busy.at(-1),false);h.unmount();});
