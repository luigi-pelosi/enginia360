"use client";

import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {RefreshCw} from 'lucide-react';
import {Choice, Field, Paging, RemoteChoice, useRead, useRecovery, type Scope} from '@/components/pricing-policy-controls';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {api, ApiError} from '@/lib/api';
import {can, type Session} from '@/lib/model';
import {directions, pricingKey, type Direction, type Page} from '@/lib/pricing';
import {referenceLabel} from '@/lib/pricing-assignments';
import {PricingCalculationOutcome, PricingFiscalFacts} from '@/components/pricing-simulation-calculation';
import {
  calculationFailure, calculationPath, calculationRequest, canCalculate, canSimulateFiscal, canTrace, emptyFiscalDraft,
  exactDisplay, fiscalLookup, hasCalculationGrant, initialSimulation, lookup, lookupSize, selectOption, simulationFailure, simulationPath,
  simulationRequest, simulator, traceReference, updateSimulation, validSimulationQuantity,
  type CalculationFailure, type Option, type PricingCalculation, type SimulationFailure, type SimulationResult, type SimulatorDraft, type Trace,
} from '@/lib/pricing-simulator';

type Props = {session: Session; tenant: string; scope: Scope; heading: ReactNode; parentBack: ReactNode; onError: (reason: unknown) => string};
type Outcome = {result: SimulationResult | SimulationFailure; companyId: string; traceRequested: boolean; unit: string};
type OutcomeView = Pick<Outcome, 'result' | 'unit'> & {showTrace: boolean};
type CalculationOutcome = Omit<Outcome, 'result'> & {result: PricingCalculation | CalculationFailure; breakdown: boolean; fiscal: boolean};

export function PricingSimulator({session, tenant, scope, heading, parentBack, onError}: Props) {
  const t = useTranslations('pricingSimulator'), a = useTranslations('app');
  const [draft, patch] = useRecovery<SimulatorDraft>(pricingKey(session.id, tenant, simulator), initialSimulation);
  const [revision, bump] = useState(0);
  const [companyPage, setCompanyPage] = useState(1);
  const [unitPage, setUnitPage] = useState(1);
  const [outcome, setOutcome] = useState<Outcome>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [calculation, setCalculation] = useState<CalculationOutcome>();
  const permitted = !!tenant && can(session, simulator, 'simulate');
  useEffect(() => () => {pending.current?.abort(); pending.current = null;}, [tenant, session.id, permitted]);

  const page = (page: number) => ({page, pageSize: lookupSize});
  const companies = useRead<Page<Option>>(scope, permitted ? lookup('companies', page(companyPage)) : undefined, revision);
  const selectedCompanyPath = draft.company ? lookup('companies', {companyId: draft.company.id, page: 1, pageSize: 1}) : undefined;
  const selectedCompanies = useRead<Page<Option>>(scope, permitted ? selectedCompanyPath : undefined, revision);
  const company = selectedCompanies?.data?.items.find(row => row.id === draft.company?.id);
  const context = company ? {companyId: company.id, direction: draft.direction} : undefined;
  const currencies = useCurrencyOptions(scope, company?.id, draft.direction, revision);
  const units = useRead<Page<Option>>(scope, context && draft.item ? lookup('units', {...context, itemId: draft.item.id, ...page(unitPage)}) : undefined, revision);
  const traceAllowed = canTrace(session, company);
  const body = simulationRequest(draft, traceAllowed);
  const calculationAllowed = canCalculate(session, company);
  const breakdownAllowed = hasCalculationGrant(session, 'breakdown.read', company);
  const fiscalAllowed = calculationAllowed && draft.currency?.id === 'EUR' && canSimulateFiscal(session);
  const calculationBody = calculationRequest(draft, traceAllowed && breakdownAllowed);
  const canRunCalculation = calculationAllowed && !!calculationBody && (!draft.fiscal || fiscalAllowed);
  const notice = (message: string) => <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert>;

  function invalidate() {
    pending.current?.abort(); pending.current = null;
    setBusy(false); setOutcome(undefined); setCalculation(undefined); setError('');
  }
  function change(change: Partial<SimulatorDraft>) {
    if (!permitted) return;
    invalidate();
    const next = updateSimulation(draft, change);
    if (next.item?.id !== draft.item?.id) setUnitPage(1);
    patch(next);
  }

  async function simulate(calculate = false) {
    if (pending.current || !permitted || !company || !body || calculate && !canRunCalculation) return;
    const command = calculate ? calculationBody : null;
    const pricing = command?.pricing ?? body;
    const fiscal = !!command?.tax_context;
    invalidate();
    const controller = new AbortController();
    pending.current = controller;
    const {signal} = controller;
    setBusy(true);
    const current = () => pending.current === controller && !signal.aborted;
    const submitted = {companyId: pricing.company_id, traceRequested: pricing.include_trace === true, unit: draft.unit?.code || draft.unit?.name || '—'};
    let breakdown = false;
    try {
      const fresh = await api<Session>('/session', 'GET', undefined, {signal});
      if (!current()) return;
      if (fresh.id !== session.id || fresh.mustChangePassword || (!fresh.isSuperAdmin && fresh.tenantId !== tenant) || !can(fresh, simulator, 'simulate')) throw new ApiError('forbidden', 403);
      if (command || submitted.traceRequested) {
        const authorized = await api<Page<Option>>(scope(selectedCompanyPath!), 'GET', undefined, {signal});
        if (!current()) return;
        const exactCompany = authorized.items.find(row => row.id === pricing.company_id);
        breakdown = !!command && breakdownAllowed && hasCalculationGrant(fresh, 'breakdown.read', exactCompany);
        if (command && !canCalculate(fresh, exactCompany)) {bump(n => n + 1); throw new ApiError('forbidden', 403);}
        if (submitted.traceRequested && (!canTrace(fresh, exactCompany) || command && !breakdown)) {
          patch({trace: false}); bump(n => n + 1);
          throw new ApiError('forbidden', 403);
        }
      }
      if (command) {
        if (command.tax_context) {
          if (!canSimulateFiscal(fresh)) throw new ApiError('forbidden', 403);
          const refs = await api<{permissions: string[]}>(scope(fiscalLookup(command.tax_context, pricing.company_id)), 'GET', undefined, {signal});
          if (!current()) return;
          if (!refs.permissions?.includes('simulate')) throw new ApiError('forbidden', 403);
          const policy = await api<{permissions: string[]}>(scope(`/tax/calculation-policy?company_id=${encodeURIComponent(pricing.company_id)}&currency=EUR`), 'GET', undefined, {signal});
          if (!current()) return;
          if (!policy.permissions?.includes('simulate')) throw new ApiError('forbidden', 403);
        }
        const result = await api<PricingCalculation>(scope(calculationPath), 'POST', command, {signal, captureUnprocessable: true});
        if (!current()) return;
        if (result?.status !== 'CALCULATED') throw new ApiError('server_error', 500);
        setCalculation({...submitted, breakdown, fiscal, result: breakdown ? result : {...result, snapshot: null,
          commercial: {...result.commercial, applied_conditions: undefined},
          determination: {...result.determination, pricing_policy: undefined, resolved_conditions: [], trace: undefined}}});
        return;
      }
      const result = await api<SimulationResult>(scope(simulationPath), 'POST', body, {signal, captureUnprocessable: true});
      if (current()) {
        if (result?.status !== 'RESOLVED') throw new ApiError('server_error', 500);
        setOutcome({...submitted, result});
      }
    } catch (reason) {
      if (!current()) return;
      const details = reason instanceof ApiError && reason.status === 422 ? reason.details : null;
      const failure = !command && simulationFailure(details);
      const rejected = command && calculationFailure(details);
      if (failure) setOutcome({...submitted, result: failure});
      else if (rejected) setCalculation({...submitted, result: rejected, breakdown: false, fiscal});
      else if (reason instanceof ApiError && reason.code === 'pricing_invalid_field') {
        setError(`${t('pricing_invalid_field')}${reason.field && t.has(reason.field) ? ` · ${t(reason.field)}` : ''}`);
      } else setError(onError(reason));
    } finally {
      if (current()) {pending.current = null; setBusy(false);}
    }
  }

  function choices(label: string, value: SimulatorDraft['company'], rows: Page<Option> | undefined, select: (row: Option) => void, changePage: (p: number) => void, disabled = false) {
    const options = (rows?.items ?? []).map(row => ({id: row.id, label: referenceLabel(row)}));
    if (value && !options.some(option => option.id === value.id)) options.unshift({id: value.id, label: referenceLabel(value)});
    return <div className="grid min-w-0 content-start gap-2">
      <Choice label={label} value={value?.id ?? ''} options={options} disabled={disabled || !rows} required onChange={id => {const row = rows?.items.find(item => item.id === id); if (row) select(row);}}/>
      <Paging data={rows} onPage={changePage}/>
      {!disabled && rows && rows.total === 0 && <p role="status" className="text-sm text-muted-foreground">{a('empty')}</p>}
    </div>;
  }

  if (!permitted) return null;
  const lookupErrors = [companies?.error, selectedCompanies?.error, currencies?.error, units?.error].filter(Boolean);
  return <div className="grid min-w-0 gap-4">
    <div>{parentBack}</div>
    <div className="page-heading">{heading}<Button type="button" variant="outline" size="icon" aria-label={a('refresh')} title={a('refresh')} onClick={() => {invalidate(); bump(n => n + 1);}}><RefreshCw size={17}/></Button></div>
    {lookupErrors.length > 0 && <LookupError reason={lookupErrors[0]} onError={onError}/>}
    {draft.company && selectedCompanies?.data && !company && notice(t('companyUnavailable'))}
    <Card className="min-w-0 gap-0 p-4 sm:p-6">
      <form className="grid min-w-0 gap-4" onSubmit={event => {event.preventDefault(); void simulate();}}>
        <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {choices(t('company_id'), draft.company, companies?.data, row => change({company: selectOption(row)}), setCompanyPage)}
          <Choice label={t('direction')} value={draft.direction} options={directions.map(id => ({id, label: t(id)}))} required onChange={direction => change({direction: direction as Direction})}/>
          <Choice label={t('currency_code')} value={draft.currency?.id ?? ''}
            options={(currencies?.data ?? (draft.currency ? [draft.currency] : [])).map(row => ({id: row.id, label: referenceLabel(row)}))}
            required disabled={!currencies?.data?.length} onChange={id => {
              const row = currencies?.data?.find(option => option.id === id);
              if (row) change({currency: selectOption(row)});
            }}/>
          {context ? <RemoteChoice key={`${company?.id}:${draft.direction}:partner`} label={t('business_partner_id')} path={lookup('partners', context)} scope={scope} value={draft.partner?.id} selectedLabel={referenceLabel(draft.partner)} onChange={row => change({partner: row ? selectOption(row) : null})} required advancedPartnerSearch/> :
            <Choice label={t('business_partner_id')} value="" options={[]} disabled required onChange={() => {}}/>}
          {context ? <RemoteChoice key={`${company?.id}:${draft.direction}:item`} label={t('item_id')} path={lookup('items', context)} scope={scope} value={draft.item?.id} selectedLabel={referenceLabel(draft.item)} onChange={row => change({item: row ? selectOption(row) : null})} required/> :
            <Choice label={t('item_id')} value="" options={[]} disabled required onChange={() => {}}/>}
          {choices(t('unit_of_measure_id'), draft.unit, units?.data, row => change({unit: selectOption(row)}), setUnitPage, !context || !draft.item)}
          <Field label={t('quantity')} value={draft.quantity} required inputMode="decimal" maxLength={20} onChange={quantity => change({quantity})}/>
          <Field label={t('pricing_date')} value={draft.date} required type="date" onChange={date => change({date})}/>
        </div>
        {traceAllowed && <div className="flex items-center justify-between gap-3 rounded-md border p-3"><Label htmlFor="pricing-simulation-trace">{t('includeTrace')}</Label><Switch id="pricing-simulation-trace" checked={draft.trace} onCheckedChange={trace => change({trace})}/></div>}
        {!!draft.quantity && !validSimulationQuantity(draft.quantity) && notice(t('invalidQuantity'))}
        {error && notice(error)}
        {calculationAllowed && (fiscalAllowed || draft.fiscal) && <>
          <div className="flex items-center justify-between gap-3 rounded-md border p-3"><Label htmlFor="pricing-calculation-tax">{t('includeTax')}</Label><Switch id="pricing-calculation-tax" checked={!!draft.fiscal} onCheckedChange={enabled => {if (!enabled || fiscalAllowed) change({fiscal: enabled ? {...emptyFiscalDraft} : null});}}/></div>
          {draft.fiscal && fiscalAllowed && <PricingFiscalFacts companyId={company!.id} partner={draft.partner} draft={draft.fiscal} scope={scope} revision={revision} onChange={fiscal => change({fiscal})}/>}
          {draft.fiscal && !fiscalAllowed && notice(t('fiscalUnavailable'))}
        </>}
        {busy && <p role="status" className="text-sm text-muted-foreground">{a('loading')}</p>}
        <div className="flex flex-wrap justify-end gap-2"><Button type="submit" formNoValidate={!!draft.fiscal} variant={calculationAllowed ? 'outline' : 'default'} disabled={!body || !company || busy}>{t('simulate')}</Button>
          {calculationAllowed && <Button type="button" disabled={!canRunCalculation || busy} onClick={() => void simulate(true)}>{t('simulateCalculation')}</Button>}
        </div>
      </form>
    </Card>
    {outcome && outcome.companyId === company?.id && <SimulationOutcome result={outcome.result} unit={outcome.unit} showTrace={traceAllowed && outcome.traceRequested}/>}
    {calculation && calculation.companyId === company?.id && calculationAllowed && (!calculation.fiscal || fiscalAllowed) && <>
      {'status' in calculation.result && <SimulationOutcome result={calculation.result.determination} unit={calculation.unit}
        showTrace={breakdownAllowed && calculation.breakdown && traceAllowed && calculation.traceRequested}
        showConditions={breakdownAllowed && calculation.breakdown}/>}
      <PricingCalculationOutcome result={calculation.result} showBreakdown={breakdownAllowed && calculation.breakdown} unit={calculation.unit}/>
    </>}
  </div>;
}

function useCurrencyOptions(scope: Scope, companyId: string | undefined, direction: Direction, revision: number) {
  const path = companyId && lookup('currencies', {companyId, direction});
  const [result, setResult] = useState<{path: string; scope: Scope; revision: number; data?: Option[]; error?: unknown}>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const {signal} = controller;
    async function read(path: string) {
      const options = new Map<string, Option>();
      let total: number | undefined;
      const pageSize = 100;
      for (let page = 1; !signal.aborted; page++) {
        const batch = await api<Page<Option>>(scope(`${path}&page=${page}&pageSize=${pageSize}`), 'GET', undefined, {signal});
        total ??= batch.total;
        if (total > 1000 || batch.total !== total || batch.page !== page || batch.pageSize !== pageSize ||
            batch.items.length !== Math.min(pageSize, total - options.size)) throw new ApiError('server_error', 500);
        for (const option of batch.items) options.set(option.id, option);
        if (options.size !== Math.min(page * pageSize, total)) throw new ApiError('server_error', 500);
        if (options.size === total) return [...options.values()].sort((a, b) => a.id.localeCompare(b.id));
      }
    }
    void read(path).then(data => {
      if (!signal.aborted) setResult({path, scope, revision, data});
    }, error => {
      if (!signal.aborted) setResult({path, scope, revision, error});
    });
    return () => controller.abort();
  }, [path, scope, revision]);
  return path && result?.path === path && result.scope === scope && result.revision === revision ? result : undefined;
}

function LookupError({reason, onError}: {reason: unknown; onError: Props['onError']}) {
  const [message, setMessage] = useState('');
  useEffect(() => {setMessage(onError(reason));}, [reason, onError]);
  return message ? <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert> : null;
}

export function SimulationOutcome({result, unit, showTrace, showConditions = true}: OutcomeView & {showConditions?: boolean}) {
  const t = useTranslations('pricingSimulator'), a = useTranslations('app'), locale = useLocale();
  const label = (code: string) => /^[A-Za-z0-9_]+$/.test(code) && t.has(code) ? t(code) : t('unknown');
  const number = (value: string) => exactDisplay(value, locale);
  const trace = showTrace && Array.isArray(result.trace) ? result.trace : [];
  const summary = (rows: [string, ReactNode, boolean?][]) => <dl className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">{rows.map(([name, value, numeric]) => <div key={name} className={`min-w-0 break-words rounded-md border p-3 text-sm${numeric ? ' text-right tabular-nums' : ''}`}><dt className="text-muted-foreground">{t(name)}</dt><dd className="mt-1 font-medium">{value}</dd></div>)}</dl>;
  return <Card className="min-w-0 gap-4 overflow-hidden p-4 sm:p-6" aria-live="polite">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{t('result')}</h2><Badge variant={result.status === 'RESOLVED' ? 'secondary' : 'destructive'}>{t(result.status)}</Badge></div>
    {result.status === 'UNRESOLVED' ? <Alert variant="destructive"><AlertDescription>{t.has(result.code) ? label(result.code) : t('unresolvedError')}{result.field && t.has(result.field) ? ` · ${label(result.field)}` : ''}</AlertDescription></Alert> : <>
      {summary([
        ['priceList', result.base_price.price_list_code],
        ['priceSource', result.base_price.price_list_assignment_code || t(result.base_price.price_list_assignment_id ? 'assignmentSource' : 'defaultSource')],
        ['priceVersion', result.base_price.version_valid_from || <details><summary className="cursor-pointer">{t('selectedVersion')}</summary><code className="text-xs">{result.base_price.price_list_item_version_id}</code></details>],
        ['basePrice', `${number(result.base_price.price)} ${result.currency_code}`, true],
        ['priceQuantity', `${number(result.base_price.price_quantity)} ${unit}`, true],
        ['tier', `${number(result.base_price.minimum_quantity)} ${unit}`, true],
        ['priceBasis', label(result.base_price.price_basis)],
        ...(showConditions && result.pricing_policy ? [['policy', result.pricing_policy.policy_code || label(result.pricing_policy.resolution_mode)] as [string, ReactNode]] : []),
      ])}
      {showConditions && <section className="grid min-w-0 gap-2">
        <h3 className="font-semibold">{t('conditions')}</h3>
        <Table><TableHeader><TableRow><TableHead kind="number">{t('sequence')}</TableHead>{['group', 'condition', 'conditionType', 'calculationType', 'calculationBase'].map(key => <TableHead key={key}>{t(key)}</TableHead>)}<TableHead kind="number">{t('value')}</TableHead></TableRow></TableHeader>
          <TableBody>{result.resolved_conditions.length ? result.resolved_conditions.map(row => <TableRow key={row.condition_version_id}><TableCell kind="number">{row.sequence}</TableCell><TableCell>{row.group_code}</TableCell><TableCell>{row.condition_code}</TableCell><TableCell>{label(row.condition_type)}</TableCell><TableCell>{label(row.calculation_type)}</TableCell><TableCell>{label(row.calculation_base)}</TableCell><TableCell kind="number">{number(row.value)}{row.calculation_type === 'PERCENTAGE' ? '%' : ''}</TableCell></TableRow>) : <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">{a('empty')}</TableCell></TableRow>}</TableBody>
        </Table>
      </section>}
    </>}
    {trace.length > 0 && <section className="grid min-w-0 gap-2">
      <h3 className="font-semibold">{t('traceTitle')}</h3>
      <ol className="divide-y rounded-md border text-sm">{trace.map((event: Trace, index) => {
        const reference = traceReference(event.reference);
        return <li key={index} className="grid min-w-0 gap-1 break-words p-3"><span>{label(event.code)}</span>{event.stage && t.has(event.stage) && <span className="text-muted-foreground">{label(event.stage)}</span>}{reference && <span className="text-muted-foreground">{reference}</span>}</li>;
      })}</ol>
    </section>}
  </Card>;
}
