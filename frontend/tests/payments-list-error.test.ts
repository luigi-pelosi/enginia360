import test from 'node:test';
import assert from 'node:assert/strict';
import {partnerHarness, session, find} from './business-partner-harness.ts';

test('failed payment list shows error without empty state or false total and refresh retries', async () => {
 let fail = true;
 const h = partnerHarness('payments-workspace', 'en', path => {
  if (path === '/payment-companies') return {items:[{id:'c',name:'Company',permissions:['payment-methods.read']}]};
  if (path.startsWith('/companies/c/payment-methods?')) {if (fail) throw new Error('List unavailable'); return {items:[],total:0};}
  return {items:[],total:0};
 });
 const props={session,scope:(x:string)=>x,onError:(e:any)=>e.message};
 const tree=()=>h.tree('PaymentsWorkspace',props);
 for(let i=0;i<5;i++){tree();await h.flush();}
 let view=tree();
 assert.ok(find(view,n=>n.props?.children==='List unavailable'));
 assert.equal(find(view,n=>n.props?.children==='No results'),undefined);
 assert.equal(find(view,n=>n.props?.className==='pagination'),undefined);
 fail=false;
 find(view,n=>n.props?.['aria-label']==='Refresh').props.onClick();
 for(let i=0;i<3;i++){tree();await h.flush();}
 view=tree();
 assert.equal(find(view,n=>n.props?.children==='List unavailable'),undefined);
 assert.ok(find(view,n=>n.props?.children==='No results'));
 assert.ok(find(view,n=>n.props?.className==='pagination'));
});


test('company and section changes hide previous rows and failed terms never show empty totals', async () => {
 let failTerms = false;
 const h=partnerHarness('payments-workspace','en',path=>{
  if(path==='/payment-companies') return {items:['c','d'].map(id=>({id,name:id,permissions:['payment-methods.read','payment-terms.read']}))};
  if(path.startsWith('/companies/c/payment-methods?')) return {items:[{id:'m',code:'OLD',name:'Old',direction:'BOTH',isActive:true}],total:1};
  if(path.startsWith('/companies/d/payment-methods?')) return {items:[],total:0};
  if(path.includes('/payment-terms?') && failTerms) throw new Error('Terms unavailable');
  return {items:[],total:0};
 });
 const props={session,scope:(x:string)=>x,onError:(e:any)=>e.message};
 const tree=()=>h.tree('PaymentsWorkspace',props);
 const settle=async()=>{for(let i=0;i<5;i++){tree();await h.flush();}};
 await settle(); let view=tree(); assert.ok(find(view,n=>n.props?.children==='OLD'));
 const company=find(view,n=>n.props?.onValueChange && n.props.children?.some?.((x:any)=>x?.props?.id==='payment-company'));
 company.props.onValueChange('d'); view=tree();
 assert.equal(find(view,n=>n.props?.children==='OLD'),undefined);
 assert.equal(find(view,n=>n.props?.children==='No results'),undefined);
 assert.equal(find(view,n=>n.props?.className==='pagination'),undefined);
 await settle(); view=tree(); assert.ok(find(view,n=>n.props?.children==='No results'));
 failTerms=true; find(view,n=>n.props?.onClick && n.props?.children==='Payment terms').props.onClick();
 view=tree(); assert.equal(find(view,n=>n.props?.children==='No results'),undefined);
 await settle(); view=tree();
 assert.ok(find(view,n=>n.props?.children==='Terms unavailable'));
 assert.equal(find(view,n=>n.props?.children==='No results'),undefined);
 assert.equal(find(view,n=>n.props?.className==='pagination'),undefined);
});
