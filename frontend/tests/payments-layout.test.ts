import test from 'node:test';
import assert from 'node:assert/strict';
import {partnerHarness,session,find} from './business-partner-harness.ts';

test('selects the first company with payment read authority and loads its active list', async()=>{
 const p={session,scope:(x:string)=>x,onError:(e:any)=>e.message};
 const h=partnerHarness('payments-workspace','en',path=>path==='/payment-companies'?{items:[{id:'no',name:'No access',permissions:[]},{id:'yes',name:'Allowed',permissions:['payment-methods.read']}]}:path.startsWith('/companies/yes/payment-methods?')?{items:[{id:'m',code:'M',name:'Allowed method',direction:'BOTH',isActive:true}],total:1}:{items:[],total:0});
 let tree;for(let i=0;i<6;i++){tree=h.tree('PaymentsWorkspace',p);await h.flush();}tree=h.tree('PaymentsWorkspace',p);
 assert.ok(find(tree,n=>n.props?.['aria-label']==='Details Allowed method'));
 assert.ok(h.calls.some(x=>x.path.startsWith('/companies/yes/payment-methods?status=ALL')));
 assert.equal(h.calls.some(x=>x.path.startsWith('/companies/no/')),false);
 assert.ok(find(tree,n=>n.props?.id==='payments-filters'));
});

test('shows explicit empty-company state without requesting company data',async()=>{
 const p={session,scope:(x:string)=>x,onError:(e:any)=>e.message};
 const h=partnerHarness('payments-workspace','en',path=>path==='/payment-companies'?{items:[]}:{items:[],total:0});
 let tree;for(let i=0;i<4;i++){tree=h.tree('PaymentsWorkspace',p);await h.flush();}tree=h.tree('PaymentsWorkspace',p);
 assert.ok(find(tree,n=>n.props?.['data-payment-no-company']===true));
 assert.equal(h.calls.some(x=>x.path.startsWith('/companies/')),false);
});
