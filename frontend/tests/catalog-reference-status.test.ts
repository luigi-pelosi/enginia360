import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogHarness,catalogSession,findCatalog} from './catalog-harness.ts';

for (const resource of ['catalog-units','catalog-categories','catalog-types','catalog-brands']) {
 test(`${resource} starts active, sends all status choices to the server and restores only until menu reset`,async()=>{
  const session={...catalogSession,permissions:[...catalogSession.permissions,'catalog-brands.read']};
  const key=`catalog:v1:u:t:${resource}`;
  const storage=new Map([[key,JSON.stringify({search:'needle',page:4,kindFilterVersion:1,kind:'GOOD'})]]);
  const screen=()=>catalogHarness(resource,path=>path==='/session'?session:{items:[],total:100},storage,'en',session);
  const query=(h:ReturnType<typeof screen>)=>new URL(h.calls.filter(c=>c.path.startsWith(`/catalog/${resource.slice(8)}?`)).at(-1)!.path,'http://fixture').searchParams;
  const filter=(h:ReturnType<typeof screen>)=>findCatalog(h.tree,n=>n.props?.onValueChange&&findCatalog(n,k=>k.props?.id==='catalog-reference-status'));
  const h=screen();await h.settle();
  assert.equal(filter(h)?.props.value,'ALL');
  assert.equal(query(h).get('status'),'ALL');
  assert.equal(query(h).get('page'),'1');
  assert.equal(query(h).get('search'),'needle');
  if(resource==='catalog-types')assert.equal(query(h).get('kind'),'GOOD');
  for(const status of ['INACTIVE','ALL']){
   filter(h).props.onValueChange(status);await h.settle();assert.equal(query(h).get('status'),status);
  }
  const reload=screen();await reload.settle();assert.equal(filter(reload).props.value,'ALL');
  h.helpers.resetCatalog({getItem:(k:string)=>storage.get(k)??null,removeItem:(k:string)=>storage.delete(k),setItem:(k:string,v:string)=>storage.set(k,v)},key);
  const reset=screen();await reset.settle();assert.equal(filter(reset).props.value,'ALL');
  h.unmount();reload.unmount();reset.unmount();
 });
}

test('numbering does not acquire a lifecycle status filter',async()=>{
 const h=catalogHarness('catalog-numbering',path=>path==='/session'?catalogSession:{items:[],total:0});await h.settle();
 assert.equal(h.byId('catalog-reference-status'),undefined);
 assert.ok(h.calls.every(c=>!c.path.includes('status=')));h.unmount();
});