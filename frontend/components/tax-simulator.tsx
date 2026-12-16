"use client";
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {useTranslations} from 'next-intl';
import {Play,RefreshCw,Scale,Calculator,Trash2} from 'lucide-react';
import {api,ApiError,refreshCsrf} from '@/lib/api';
import {can,type Session,type Row} from '@/lib/model';
import {BusinessPartnerSearch} from '@/components/business-partner-search';
import {partnerSearchParams,type PartnerSearchOptions} from '@/lib/business-partner-search';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Badge} from '@/components/ui/badge';
import {Card} from '@/components/ui/card';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogFooter} from '@/components/ui/dialog';
import {Table,TableBody,TableCell,TableHead,TableHeader,TableRow} from '@/components/ui/table';
import {emptyTaxDeterminationInput,taxSimulatorRecoveryKey,taxDeterminationCommand,taxSimulationStale,taxDate,taxOptionLabel,type TaxUIProps,type TaxDeterminationInput,type TaxFacts,type TaxDeterminationOutcome,type TaxSimulationSnapshot,type TaxPage,type DeterminationLookups,type TaxRule} from '@/lib/tax-rules';
import {TaxCalculationPanel} from '@/components/tax-calculation-panel';
import {
 emptyTaxCalculation,recoverTaxCalculation,appendTaxCalculationScenario,postTaxCalculation,TaxCalculationError,
 type TaxCalculationState,type TaxCalculationPolicyResponse,
} from '@/lib/tax-calculation';
type State={input:TaxDeterminationInput;drafts:string[];submitted:TaxSimulationSnapshot|null;comparison:TaxSimulationSnapshot|null;tab:string;calculation:TaxCalculationState;selectedSources?:{item?:Row;partner?:Row}};
const sourceReadResources=['companies','company-tax-configurations','catalog-items','business-partners','tax-item-profiles','tax-partner-profiles'];
const initial=():State=>({input:emptyTaxDeterminationInput(),drafts:[],submitted:null,comparison:null,tab:'context',calculation:emptyTaxCalculation()});
function recover(key:string):State{
 try{
  const x=JSON.parse(sessionStorage.getItem(key)||'null');
  return x?.input?.transaction_facts&&Array.isArray(x.drafts)?{...x,calculation:recoverTaxCalculation(x.calculation)}:initial();
 }catch{return initial();}
}
export type TaxSimulatorProps=TaxUIProps & {navigation?:ReactNode;onBusyChange?:(busy:boolean)=>void};
export function TaxSimulator({session,tenantId,scope,onError,navigation,onBusyChange}:TaxSimulatorProps){
 const t=useTranslations('taxSimulator'),a=useTranslations('app'),tenant=session.isSuperAdmin?tenantId:session.tenantId||'',key=taxSimulatorRecoveryKey(session.id,tenant);
 const [state,setState]=useState<State>(()=>typeof sessionStorage==='undefined'?initial():recover(key)),[refs,setRefs]=useState<DeterminationLookups>({countries:[],types:[],companies:[],registrations:[]}),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[revision,setRevision]=useState(0),[source,setSource]=useState<'item'|'partner'|null>(null),[sourceSearch,setSourceSearch]=useState(''),[sourcePage,setSourcePage]=useState(1),[sourceResult,setSourceResult]=useState<TaxPage<Row>>({items:[],total:0,page:1,pageSize:20}),[sourceLoading,setSourceLoading]=useState(false),[draftRules,setDraftRules]=useState<TaxRule[]>([]),[previewSearch,setPreviewSearch]=useState(''),[previewPage,setPreviewPage]=useState(1),[previewTotal,setPreviewTotal]=useState(0),[previewOpen,setPreviewOpen]=useState(false),[previewLoading,setPreviewLoading]=useState(false),[compareOpen,setCompareOpen]=useState(false);
 const c=useTranslations('taxCalculation');
 const [calculationPolicy,setCalculationPolicy]=useState<TaxCalculationPolicyResponse|null>(null);
 const [calculationError,setCalculationError]=useState<TaxCalculationError|null>(null);
 const lock=useRef(false),active=useRef(key),mounted=useRef(true);active.current=key;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{onBusyChange?.(busy||loading||sourceLoading||previewLoading);return()=>onBusyChange?.(false);},[busy,loading,sourceLoading,previewLoading,onBusyChange]);
 const input=state.input,readable=!!tenant&&can(session,'tax-determination','read'),blocked=busy||loading;
 const canChooseSource=(kind:'item'|'partner')=>readable&&!!input.company_id&&can(session,kind==='item'?'catalog-items':'business-partners','read');
 const sourceVisible=source!==null&&canChooseSource(source);
 const partnerOptions='/tax/determination-options?'+new URLSearchParams({kind:'partner',company_id:input.company_id});
 const loadAdvancedPartner=useCallback<PartnerSearchOptions<Row>['load']>(({criteria,page,pageSize,signal})=>{
  const query=new URLSearchParams({...partnerSearchParams(criteria),page:String(page),pageSize:String(pageSize)});
  return api<TaxPage<Row>>(scope(`${partnerOptions}&${query}`),'GET',undefined,{signal});
 },[partnerOptions,scope]);
 const allowed=(action:'simulate'|'determine')=>(session.isSuperAdmin||(refs.permissions??[]).includes(action))&&sourceReadResources.every(resource=>can(session,resource,'read'));
 function persist(next:State){try{sessionStorage.setItem(key,JSON.stringify(next));setState(next);}catch{setError(t('storageUnavailable'));}}
 function edit(field:keyof TaxDeterminationInput,value:unknown){if(blocked)return;const next={...input,[field]:value};if(field==='company_id'){next.item_id='';next.business_partner_id='';next.company_tax_registration_id=null;next.partner_tax_identifier_id=null;}if(field==='business_partner_id')next.partner_tax_identifier_id=null;persist({...state,input:next,selectedSources:field==='company_id'?{}:state.selectedSources,drafts:field==='company_id'||field==='tax_type_id'||field==='tax_date'||field==='operation_type'?[]:state.drafts});}
 function selectSource(row:Row){
  if(!source||!sourceVisible||blocked||lock.current)return;
  const next=source==='item'?{...input,item_id:row.id}:{...input,business_partner_id:row.id,partner_tax_identifier_id:null};
  persist({...state,input:next,selectedSources:{...state.selectedSources,[source]:row}});
  setSource(null);
 }
 function fact(field:keyof TaxFacts,value:unknown){edit('transaction_facts',{...input.transaction_facts,[field]:value});}
 function fail(e:unknown){const code=e instanceof ApiError?e.code:'',field=e instanceof ApiError?e.field:undefined;const message=code&&t.has(code)?t(code):code.startsWith('tax_')?t('boundedError',{code}):onError(e);setError(message+(field?` · ${t.has(field)?t(field):field}`:''));}
 async function fresh(action:'read'|'simulate'|'determine'){const identity=await api<Session>('/session');if(identity.id!==session.id||identity.mustChangePassword||!identity.isSuperAdmin&&identity.tenantId!==tenant)throw new ApiError('forbidden',403);if(!can(identity,'tax-determination','read')||action!=='read'&&sourceReadResources.some(resource=>!can(identity,resource,'read')))throw new ApiError('forbidden',403);const query=new URLSearchParams();if(input.company_id&&input.tax_type_id&&taxDate(input.tax_date))query.set('company_id',input.company_id);if(input.tax_date)query.set('date',input.tax_date);if(input.tax_type_id)query.set('tax_type_id',input.tax_type_id);const lookup=await api<DeterminationLookups>(scope('/tax/determination-lookups?'+query));if(action!=='read'&&!identity.isSuperAdmin&&!(lookup.permissions??[]).includes(action))throw new ApiError('forbidden',403);return lookup;}
 useEffect(()=>{setState(typeof sessionStorage==='undefined'?initial():recover(key));setRefs({countries:[],types:[],companies:[],registrations:[]});},[key]);
 useEffect(()=>{if(!readable){setLoading(false);return;}let alive=true;setLoading(true);setError('');fresh('read').then(r=>{if(alive)setRefs(r);}).catch(e=>{if(alive)fail(e);}).finally(()=>{if(alive)setLoading(false);});return()=>{alive=false;};},[key,readable,scope,input.company_id,input.tax_type_id,input.tax_date,input.business_partner_id,revision]);
 useEffect(()=>{if(!source||!sourceVisible){setSourceLoading(false);return;}let alive=true;const controller=new AbortController();setSourceLoading(true);setSourceResult({items:[],total:0,page:sourcePage,pageSize:20});const query=new URLSearchParams({kind:source,company_id:input.company_id,search:sourceSearch,page:String(sourcePage),pageSize:'20'});api<TaxPage<Row>>(scope('/tax/determination-options?'+query),'GET',undefined,{signal:controller.signal}).then(r=>{if(alive)setSourceResult(r);}).catch(e=>{if(alive)fail(e);}).finally(()=>{if(alive)setSourceLoading(false);});return()=>{alive=false;controller.abort();};},[source,sourceVisible,sourceSearch,sourcePage,input.company_id,key,scope]);
  useEffect(()=>{if(!previewOpen||!can(session,'tax-rules','read')){setPreviewLoading(false);return;}let alive=true;setPreviewLoading(true);setDraftRules([]);(async()=>{
   const query=new URLSearchParams({search:previewSearch,status:'DRAFT',page:'1',pageSize:'100'});if(input.tax_type_id)query.set('tax_type_id',input.tax_type_id);if(input.tax_date)query.set('date',input.tax_date);
   const collected=new Map<string,TaxRule>();let page=1,total=0;
   do{query.set('page',String(page));const result=await api<TaxPage<TaxRule>>(scope('/tax/rules?'+query));if(!alive)return;total=result.total;if(total>10000)throw new ApiError('lookupOverflow',422);const previous=collected.size;for(const r of result.items)collected.set(r.id,r);if(collected.size<total&&collected.size===previous)throw new ApiError('lookupOverflow',422);page++;}while(collected.size<total);
   if(collected.size!==total)throw new ApiError('lookupOverflow',422);
   const roots=[...collected.values()].filter(r=>(r.company_id===null||r.company_id===input.company_id)&&r.versions.some(v=>v.status==='DRAFT'&&v.operation_type===input.operation_type&&v.valid_from<=input.tax_date&&(!v.valid_to||v.valid_to>=input.tax_date)));
   if(alive){setDraftRules(roots);setPreviewTotal(roots.length);}
  })().catch(e=>{if(alive)fail(e);}).finally(()=>{if(alive)setPreviewLoading(false);});return()=>{alive=false;};},[previewOpen,previewSearch,key,scope,input.company_id,input.tax_type_id,input.tax_date,input.operation_type]);
 async function run(simulation:boolean){if(blocked||lock.current)return;if(!input.company_id||!input.business_partner_id||!input.item_id||!input.tax_type_id||!taxDate(input.tax_date)){setError(t('requiredFields'));return;}lock.current=true;setBusy(true);setError('');const origin=key,snapshotInput=structuredClone(input),drafts=simulation?[...state.drafts]:[];try{await fresh(simulation?'simulate':'determine');if(active.current!==origin||!mounted.current)return;const body=taxDeterminationCommand(snapshotInput,simulation?drafts:undefined);let output:TaxDeterminationOutcome;if(simulation)output=await api<TaxDeterminationOutcome>(scope('/tax/determinations/simulate'),'POST',body);else{const csrf=await refreshCsrf();const response=await fetch('/api'+scope('/tax/determinations'),{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-CSRF-TOKEN':csrf!},body:JSON.stringify(body)});const payload=await response.json();if(!response.ok&&!(response.status===422&&payload.trace))throw new ApiError(payload.code||'server_error',response.status,payload.field);output=response.ok?payload:{outcome:payload.outcome??payload.trace?.outcome??String(payload.code??'').replace(/^tax_determination_/,'').toUpperCase(),result:null,trace:payload.trace,isSimulation:false};}
 if(active.current!==origin||!mounted.current)return;persist({...state,submitted:{input:snapshotInput,draftVersionIds:drafts,output},tab:'result'});}catch(e){if(active.current===origin&&mounted.current)fail(e);}finally{lock.current=false;if(active.current===origin&&mounted.current)setBusy(false);}}
 const calculationReadable=readable&&can(session,'tax-calculation','read');
 const calculationAllowed=calculationReadable&&can(session,'tax-calculation','simulate')&&allowed('simulate')
  &&(session.isSuperAdmin||(calculationPolicy?.permissions??[]).includes('simulate'));
 function captureScenario(){
  if(blocked||lock.current||!calculationReadable||!state.submitted)return;
  try{
   const draft=appendTaxCalculationScenario(state.calculation.draft,state.submitted);
   persist({...state,calculation:{...state.calculation,draft},tab:'calculation'});
   setCalculationError(null);
  }catch(e){setCalculationError(e instanceof TaxCalculationError?e:new TaxCalculationError(e instanceof ApiError?e.code:'server_error',422));}
 }
 useEffect(()=>{
  let alive=true;
  setCalculationPolicy(null);
  setCalculationError(null);
  if(!calculationReadable||!input.company_id)return;
  const query=new URLSearchParams({company_id:input.company_id,currency:'EUR'});
  api<TaxCalculationPolicyResponse>(scope('/tax/calculation-policy?'+query)).then(policy=>{
   if(alive)setCalculationPolicy(policy);
  }).catch(e=>{if(alive)setCalculationError(new TaxCalculationError(e instanceof ApiError?e.code:'server_error',e instanceof ApiError?e.status:0,e instanceof ApiError?e.field:undefined));});
  return()=>{alive=false;};
 },[key,calculationReadable,input.company_id,scope,revision]);
 async function calculateDocument(){
  if(blocked||lock.current||!calculationAllowed||!state.calculation.draft.lines.length)return;
  if(state.calculation.draft.company_id!==input.company_id){setCalculationError(new TaxCalculationError('contextMismatch',422));return;}
  lock.current=true;
  setBusy(true);
  setCalculationError(null);
  const origin=key,snapshot=structuredClone(state.calculation.draft);
  try{
   const identity=await api<Session>('/session');
   if(identity.id!==session.id||identity.mustChangePassword||!identity.isSuperAdmin&&identity.tenantId!==tenant
    ||!can(identity,'tax-calculation','read')||!can(identity,'tax-calculation','simulate'))throw new ApiError('forbidden',403);
   await fresh('simulate');
   const query=new URLSearchParams({company_id:snapshot.company_id,currency:snapshot.currency});
   const policy=await api<TaxCalculationPolicyResponse>(scope('/tax/calculation-policy?'+query));
   if(!identity.isSuperAdmin&&!policy.permissions.includes('simulate'))throw new ApiError('forbidden',403);
   if(active.current!==origin||!mounted.current)return;
   const output=await postTaxCalculation(scope('/tax/calculations/simulate'),snapshot);
   if(active.current!==origin||!mounted.current)return;
   setCalculationPolicy(policy);
   persist({...state,calculation:{...state.calculation,submitted:{input:snapshot,output}}});
  }catch(e){
   if(active.current===origin&&mounted.current){
    setCalculationError(e instanceof TaxCalculationError?e:new TaxCalculationError(e instanceof ApiError?e.code:'server_error',e instanceof ApiError?e.status:0,e instanceof ApiError?e.field:undefined));
    onError(e);
   }
  }finally{
   lock.current=false;
   if(active.current===origin&&mounted.current)setBusy(false);
  }
 }
 const options=(rows:Row[])=>rows.map(x=>({value:x.id,label:taxOptionLabel(x)}));
 function select(id:string,label:string,value:string,items:{value:string;label:string}[],change:(v:string)=>void,required=false,empty='unknown'){return <div className="space-y-2"><Label htmlFor={id} required={required}>{t(label)}</Label><Select searchable value={value||'__unknown__'} disabled={blocked} onValueChange={v=>change(v==='__unknown__'?'':v)}><SelectTrigger id={id} className="w-full"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="__unknown__">{t(empty)}</SelectItem>{value&&!items.some(x=>x.value===value)&&<SelectItem value={value}>{value}</SelectItem>}{items.map(x=><SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}</SelectContent></Select></div>;}
 function bool(id:string,label:string,value:boolean|null,change:(v:boolean|null)=>void){return select(id,label,value===null?'':String(value),[{value:'true',label:t('true')},{value:'false',label:t('false')}],v=>change(v===''?null:v==='true'));}
 const country=(field:'dispatch_country_id'|'destination_country_id'|'service_location_country_id')=>select('tax-sim-'+field,field,input[field]??'',options(refs.countries??[]),v=>edit(field,v||null));
 const factCountry=(field:'partner_establishment_country_id'|'goods_location_country_id')=>select('tax-sim-'+field,field,input.transaction_facts[field]??'',options(refs.countries??[]),v=>fact(field,v||null));
 function translated(key:string){const safe=key.replaceAll('.','_');return t.has(safe)?t(safe):key.replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('_',' ');}
 function readableValue(value:unknown,depth=0):ReactNode{if(value===null||value===undefined)return <span className="text-muted-foreground">{t('unknown')}</span>;if(typeof value==='boolean')return t(value?'yes':'no');if(typeof value!=='object'){const text=String(value),normalized=text.replaceAll('.','_');return t.has(normalized)?t(normalized):text;}if(depth>8)return '—';if(Array.isArray(value))return value.length?<ol className="space-y-2">{value.map((v,i)=><li key={i} className="border-l-2 pl-3">{readableValue(v,depth+1)}</li>)}</ol>:<span>—</span>;return <dl className="grid gap-2 sm:grid-cols-[minmax(9rem,1fr)_minmax(0,3fr)]">{Object.entries(value).map(([k,v])=><div key={k} className="contents"><dt className="text-sm text-muted-foreground break-words">{translated(k)}</dt><dd className="text-sm break-words min-w-0">{readableValue(v,depth+1)}</dd></div>)}</dl>;}
 function result(snapshot:TaxSimulationSnapshot,id:string){const output=snapshot.output;const trace=output.trace??{};return <div id={id} className="space-y-4"><div className="flex gap-2 items-center"><Badge variant={output.outcome==='SUCCESS'?'default':'secondary'}>{t.has(output.outcome)?t(output.outcome):output.outcome}</Badge><Badge variant="outline">{t(output.isSimulation?'simulation':'determination')}</Badge></div><p className="text-sm text-muted-foreground">{t('snapshotHint')}</p><details><summary className="cursor-pointer font-medium">{t('submittedInput')}</summary><div className="rounded border p-3 mt-2">{readableValue(snapshot.input)}</div>{snapshot.draftVersionIds.length>0&&<p className="text-sm mt-2">{t('draftVersions')}: {snapshot.draftVersionIds.join(' · ')}</p>}</details>{output.result&&<Card className="p-4"><h3 className="font-semibold">{t('taxResult')}</h3>{readableValue(Object.fromEntries(Object.entries(output.result).filter(([k])=>k!=='determinationTrace')))}</Card>}<div className="space-y-3"><h3 className="font-semibold">{t('trace')}</h3>{Object.entries(trace).map(([step,value],index)=><details key={step} open={['territoriality','missingFields','candidates','sourceSnapshot'].includes(step)} className="rounded border p-3"><summary className="cursor-pointer font-medium">{index+1}. {translated(step)}</summary><div className="pt-3">{readableValue(value)}</div></details>)}</div></div>;}
 if(!tenant)return <p>{a('selectTenant')}</p>;if(!readable)return null;
 return <section id="tax-simulator-section" className="space-y-3" aria-busy={loading||busy}><div className="flex flex-wrap items-center gap-2 border-b pb-3" role="tablist">{navigation??<h2 className="text-lg font-semibold">{t('title')}</h2>}<div className="ml-auto flex flex-wrap gap-2" role="group" aria-label={a('actions')}>{allowed('simulate')&&<Button id="tax-sim-run" disabled={blocked} onClick={()=>run(true)}><Play className="size-4 shrink-0"/>{t('simulate')}</Button>}{allowed('determine')&&<Button id="tax-sim-determine" variant="outline" disabled={blocked} onClick={()=>run(false)}><Calculator className="size-4 shrink-0"/>{t('determine')}</Button>}<Button id="tax-sim-refresh" size="icon" variant="ghost" aria-label={a('refresh')} disabled={busy} onClick={()=>setRevision(x=>x+1)}><RefreshCw className="size-4"/></Button><Button id="tax-sim-reset" size="icon" variant="ghost" aria-label={t('reset')} disabled={busy} onClick={()=>persist(initial())}><Trash2 className="size-4"/></Button></div></div><p className="text-sm text-muted-foreground">{t('supportHint')}</p>{error&&<p role="alert" className="text-destructive">{error}</p>}{taxSimulationStale(state.submitted,input,state.drafts)&&<Badge id="tax-sim-stale" variant="secondary">{t('stale')}</Badge>}
 <Card className="p-4"><div><div className="flex flex-wrap gap-2 border-b pb-2" role="tablist">{(calculationReadable?['context','facts','preview','result','calculation']:['context','facts','preview','result']).map(tab=><Button key={tab} id={tab==='calculation'?'tax-calc-tab':undefined} role="tab" aria-selected={state.tab===tab} variant={state.tab===tab?'default':'ghost'} onClick={()=>persist({...state,tab})}>{tab==='calculation'?c('title'):t(tab==='preview'?'draftPreview':tab)}</Button>)}</div>
 <div role="tabpanel" hidden={state.tab!=='context'} className="space-y-4 pt-4"><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{select('tax-sim-company','company_id',input.company_id,options(refs.companies??[]),v=>edit('company_id',v),true)}{select('tax-sim-type','tax_type_id',input.tax_type_id,options(refs.types??[]),v=>edit('tax_type_id',v),true)}<div className="space-y-2"><Label htmlFor="tax-sim-date" required>{t('tax_date')}</Label><Input id="tax-sim-date" type="date" value={input.tax_date} disabled={blocked} onChange={e=>edit('tax_date',e.target.value)}/></div>{select('tax-sim-operation','operation_type',input.operation_type,['SALE','PURCHASE'].map(v=>({value:v,label:t(v)})),v=>edit('operation_type',v),true)}{select('tax-sim-registration','company_tax_registration_id',input.company_tax_registration_id??'',options((refs.registrations??[]).map(row=>({...row,name:`${taxOptionLabel((refs.countries??[]).find(c=>c.id===row.country_id)??{id:String(row.country_id??'')})} · ${t.has(String(row.registration_type))?t(String(row.registration_type)):String(row.registration_type??'')} · ${row.valid_from??''} — ${row.valid_to??'∞'}`}))),v=>edit('company_tax_registration_id',v||null),false,'automaticRegistration')}{(['item','partner'] as const).map(kind=><div key={kind} className="space-y-2"><Label required>{t(kind==='item'?'item_id':'business_partner_id')}</Label><div className="flex gap-2 items-center"><span id={'tax-sim-selected-'+kind} className="text-sm min-w-0 break-all flex-1">{state.selectedSources?.[kind]?taxOptionLabel(state.selectedSources[kind]!):input[kind==='item'?'item_id':'business_partner_id']||t('unknown')}</span><Button id={'tax-sim-choose-'+kind} variant="outline" disabled={blocked||!canChooseSource(kind)} onClick={()=>{if(!blocked&&canChooseSource(kind)){setSourceSearch('');setSourcePage(1);setSource(kind);}}}>{a('search')}</Button></div></div>)}{select('tax-sim-partner-identifier','partner_tax_identifier_id',input.partner_tax_identifier_id??'',options((state.selectedSources?.partner?.tax_identifiers as Row[]??[]).map(row=>({...row,name:`${row.identifier_type??''} ${row.country_code??''}`}))),v=>edit('partner_tax_identifier_id',v||null))}</div><p className="text-sm text-muted-foreground">{t('sourcePermissionsHint')}</p></div>
 <div role="tabpanel" hidden={state.tab!=='facts'} className="space-y-4 pt-4"><p className="text-sm text-muted-foreground">{t('factsHint')}</p><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{bool('tax-sim-taxable-person','partner_acting_as_taxable_person',input.partner_acting_as_taxable_person,v=>edit('partner_acting_as_taxable_person',v))}{factCountry('partner_establishment_country_id')}{select('tax-sim-operation-category','operation_category',input.transaction_facts.operation_category??'',['ORDINARY_MOVABLE_GOODS','GENERAL_SERVICES'].map(v=>({value:v,label:t(v)})),v=>fact('operation_category',v||null))}{bool('tax-sim-ordinary-territory','ordinary_vat_territory_confirmed',input.transaction_facts.ordinary_vat_territory_confirmed,v=>fact('ordinary_vat_territory_confirmed',v))}{select('tax-sim-special-treatment','special_tax_treatment',input.transaction_facts.special_tax_treatment??'',['NONE','REVERSE_CHARGE','SPLIT_PAYMENT','EXEMPT','MARGIN','OTHER'].map(v=>({value:v,label:t(v)})),v=>fact('special_tax_treatment',v||null))}{factCountry('goods_location_country_id')}{country('dispatch_country_id')}{country('destination_country_id')}{country('service_location_country_id')}{select('tax-sim-customs-status','goods_customs_status',input.transaction_facts.goods_customs_status??'',['NATIONAL_OR_UNION','OTHER'].map(v=>({value:v,label:t(v)})),v=>fact('goods_customs_status',v||null))}<div className="space-y-2 sm:col-span-2"><Label htmlFor="tax-sim-source-reference">{t('source_reference')}</Label><Input id="tax-sim-source-reference" maxLength={255} value={input.transaction_facts.source_reference??''} disabled={blocked} onChange={e=>fact('source_reference',e.target.value||null)}/></div></div></div>
 <div role="tabpanel" hidden={state.tab!=='preview'} className="space-y-4 pt-4"><p className="text-sm text-muted-foreground">{t('previewHint')}</p>{can(session,'tax-rules','read')?<Button id="tax-sim-preview-select" variant="outline" disabled={blocked||!input.company_id||!input.tax_type_id||!taxDate(input.tax_date)} onClick={()=>setPreviewOpen(true)}>{t('chooseDraftVersions')}</Button>:<p>{t('previewReadRequired')}</p>}<ul className="space-y-2">{state.drafts.map(id=><li key={id} className="flex gap-2 items-center"><Badge variant="outline">{t('DRAFT')}</Badge><span className="text-sm break-all">{id}</span><Button variant="ghost" size="icon" disabled={blocked} aria-label={t('remove')} onClick={()=>persist({...state,drafts:state.drafts.filter(v=>v!==id)})}><Trash2 className="size-4"/></Button></li>)}</ul></div>
 <div role="tabpanel" hidden={state.tab!=='result'} className="space-y-4 pt-4">{state.submitted?<><div className="flex flex-wrap gap-2">{calculationReadable&&state.submitted.output.outcome==='SUCCESS'&&state.submitted.output.result&&<Button id="tax-calc-add-scenario" variant="outline" disabled={blocked} onClick={captureScenario}>{c('addScenario')}</Button>}<Button id="tax-sim-pin" variant="outline" onClick={()=>persist({...state,comparison:structuredClone(state.submitted)})}><Scale className="size-4"/>{t('pinComparison')}</Button><Button id="tax-sim-compare" variant="outline" disabled={!state.comparison} onClick={()=>setCompareOpen(true)}>{t('compare')}</Button>{state.comparison&&<Button variant="ghost" onClick={()=>persist({...state,comparison:null})}>{t('clearComparison')}</Button>}</div>{result(state.submitted,'tax-sim-result')}</>:<p className="text-sm text-muted-foreground">{t('noResult')}</p>}</div>
 {calculationReadable&&<div role="tabpanel" hidden={state.tab!=='calculation'}>
  <TaxCalculationPanel state={state.calculation} policy={calculationPolicy} disabled={blocked} canRun={calculationAllowed}
   currentCompany={input.company_id} error={calculationError} onCalculate={calculateDocument}
   onChange={calculation=>{if(!blocked&&!lock.current)persist({...state,calculation});}}/>
 </div>}
 </div></Card>
 <Dialog open={sourceVisible} onOpenChange={open=>{if(!open)setSource(null);}}>
  <DialogContent aria-describedby={undefined} className="sm:max-w-3xl max-h-[85vh] overflow-auto">
   <DialogHeader><DialogTitle>{t(source==='item'?'chooseItem':'choosePartner')}</DialogTitle></DialogHeader>{error&&<p role="alert">{error}</p>}
   <div className="flex flex-wrap items-end gap-2">
    <div className="grid min-w-0 flex-1 gap-1.5"><Label htmlFor="tax-sim-source-search">{a('search')}</Label><Input id="tax-sim-source-search" value={sourceSearch} maxLength={200} onChange={e=>{setSourceSearch(e.target.value);setSourcePage(1);}}/></div>
    {source==='partner'&&sourceVisible&&<BusinessPartnerSearch profile="fiscal" scope={scope} disabled={blocked} load={loadAdvancedPartner} getId={row=>row.id} getLabel={taxOptionLabel} onSelect={selectSource}/>}
   </div>
   <Table><TableHeader><TableRow><TableHead>{t('code')}</TableHead><TableHead>{t('name')}</TableHead><TableHead>{t('select')}</TableHead></TableRow></TableHeader><TableBody>{sourceResult.items.map(row=><TableRow key={row.id}><TableCell>{String(row.code??'')}</TableCell><TableCell>{taxOptionLabel(row)}</TableCell><TableCell><Button id={'tax-sim-source-'+row.id} disabled={blocked||sourceLoading} onClick={()=>selectSource(row)}>{t('select')}</Button></TableCell></TableRow>)}{!sourceResult.items.length&&<TableRow><TableCell colSpan={3}>{sourceLoading?a('loading'):a('empty')}</TableCell></TableRow>}</TableBody></Table>
   <div className="pagination"><span>{sourceResult.total} · {a('page')} {sourcePage}</span><div><Button variant="outline" disabled={sourceLoading||sourcePage<=1} onClick={()=>setSourcePage(p=>p-1)}>{a('previous')}</Button><Button variant="outline" disabled={sourceLoading||sourcePage*20>=sourceResult.total} onClick={()=>setSourcePage(p=>p+1)}>{a('next')}</Button></div></div>
   <DialogFooter><Button variant="outline" onClick={()=>setSource(null)}>{a('close')}</Button></DialogFooter>
  </DialogContent>
 </Dialog>
 <Dialog open={previewOpen} onOpenChange={setPreviewOpen}><DialogContent aria-describedby={undefined} className="sm:max-w-4xl max-h-[85vh] overflow-auto"><DialogHeader><DialogTitle>{t('chooseDraftVersions')}</DialogTitle></DialogHeader><p>{t('previewHint')}</p>{error&&<p role="alert" className="text-destructive">{error}</p>}{previewLoading&&<p role="status">{a('loading')}</p>}<Label htmlFor="tax-sim-preview-search">{a('search')}</Label><Input id="tax-sim-preview-search" value={previewSearch} onChange={e=>{setPreviewSearch(e.target.value);setPreviewPage(1);}}/><div className="space-y-2">{draftRules.slice((previewPage-1)*20,previewPage*20).flatMap(r=>r.versions.filter(v=>v.status==='DRAFT'&&v.operation_type===input.operation_type&&v.valid_from<=input.tax_date&&(!v.valid_to||v.valid_to>=input.tax_date)).map(v=><label key={v.id} className="flex gap-3 rounded border p-3"><input type="checkbox" data-version-id={v.id} checked={state.drafts.includes(v.id)} disabled={busy||!state.drafts.includes(v.id)&&state.drafts.length>=20} onChange={e=>persist({...state,drafts:e.target.checked?[...state.drafts.filter(id=>!r.versions.some(v=>v.id===id)),v.id]:state.drafts.filter(id=>id!==v.id)})}/><span>{r.code} · {t('version')} {v.version_number} · {v.id} · {v.valid_from} · {t('priority')} {v.priority}</span></label>))}</div><div className="pagination"><span>{previewTotal} · {a('page')} {previewPage}</span><div><Button variant="outline" disabled={previewPage<=1} onClick={()=>setPreviewPage(p=>p-1)}>{a('previous')}</Button><Button variant="outline" disabled={previewPage*20>=previewTotal} onClick={()=>setPreviewPage(p=>p+1)}>{a('next')}</Button></div></div><DialogFooter><Button onClick={()=>setPreviewOpen(false)}>{a('close')}</Button></DialogFooter></DialogContent></Dialog>
 <Dialog open={compareOpen} onOpenChange={setCompareOpen}><DialogContent aria-describedby={undefined} className="sm:max-w-7xl max-h-[90vh] overflow-auto"><DialogHeader><DialogTitle>{t('compare')}</DialogTitle></DialogHeader><div className="grid gap-6 lg:grid-cols-2">{state.comparison&&<div><h3 className="font-semibold mb-3">{t('pinnedSnapshot')}</h3>{result(state.comparison,'tax-sim-comparison-left')}</div>}{state.submitted&&<div><h3 className="font-semibold mb-3">{t('currentSnapshot')}</h3>{result(state.submitted,'tax-sim-comparison-right')}</div>}</div><DialogFooter><Button variant="outline" onClick={()=>setCompareOpen(false)}>{a('close')}</Button></DialogFooter></DialogContent></Dialog>
 </section>;
}
