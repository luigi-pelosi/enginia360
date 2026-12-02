import test from 'node:test';
import assert from 'node:assert/strict';
import {partnerHarness,session,find} from './business-partner-harness.ts';

test('choosing a company without read rights displays no access and never reads its data',async()=>{
 const p={session,scope:(x:string)=>x,onError:(e:any)=>e.message};
 const h=partnerHarness('payments-workspace','en',path=>path==='/payment-companies'?{items:[{id:'a',name:'Allowed',permissions:['payment-methods.read']},{id:'b',name:'Other',permissions:[]}]}:{items:[],total:0});
 let v;for(let i=0;i<5;i++){v=h.tree('PaymentsWorkspace',p);await h.flush();}
 v=h.tree('PaymentsWorkspace',p);const select=find(v,n=>n.props?.onValueChange && n.props.children?.some?.((x:any)=>x?.props?.id==='payment-company'));select.props.onValueChange('b');
 for(let i=0;i<3;i++){v=h.tree('PaymentsWorkspace',p);await h.flush();}v=h.tree('PaymentsWorkspace',p);
 assert.ok(find(v,n=>n.props?.children==='No resources available'));
 assert.equal(h.calls.some(x=>x.path.startsWith('/companies/b/')),false);
});
