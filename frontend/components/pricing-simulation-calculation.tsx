"use client";

import {useLocale, useTranslations} from 'next-intl';
import {Choice, Field, useRead, type Scope} from '@/components/pricing-policy-controls';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Card} from '@/components/ui/card';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {exactDisplay, fiscalLookup, type FiscalDraft, type Option, type PricingCalculation, type CalculationFailure} from '@/lib/pricing-simulator';
import {taxDate, taxOptionLabel, type DeterminationLookups} from '@/lib/tax-rules';
import type {Page} from '@/lib/pricing';
import type {Row} from '@/lib/model';

type FiscalProps = {companyId: string; partner: Pick<Option, 'id' | 'code'> | null; draft: FiscalDraft;
  scope: Scope; revision: number; onChange: (draft: FiscalDraft) => void};

export function PricingFiscalFacts({companyId, partner, draft, scope, revision, onChange}: FiscalProps) {
  const t = useTranslations('taxSimulator'), p = useTranslations('pricingSimulator');
  const catalog = useRead<DeterminationLookups>(scope, '/tax/determination-lookups', revision);
  const scoped = useRead<DeterminationLookups>(scope,
    draft.tax_type_id && taxDate(draft.tax_date) ? fiscalLookup(draft, companyId) : undefined, revision);
  const identifiers = useRead<Page<Row>>(scope, partner?.code ? `/tax/determination-options?${new URLSearchParams({company_id: companyId, kind: 'partner', search: partner.code, pageSize: '100'})}` : undefined, revision);
  const facts = draft.transaction_facts;
  const edit = <K extends keyof FiscalDraft>(key: K, value: FiscalDraft[K]) => onChange({...draft, [key]: value});
  const fact = <K extends keyof FiscalDraft['transaction_facts']>(key: K, value: FiscalDraft['transaction_facts'][K]) => edit('transaction_facts', {...facts, [key]: value});
  const rows = (items: Row[]) => items.map(row => ({id: row.id, label: taxOptionLabel(row)}));
  const enums = (items: readonly string[]) => items.map(id => ({id, label: t(id)}));
  const optional = (key: string, value: string | null, options: {id: string; label: string}[], change: (id: string | null) => void, disabled = false, empty = 'unknown') => (
    <Choice label={t(key)} value={value ?? '__unknown__'} options={[{id: '__unknown__', label: t(empty)}, ...options]}
      disabled={disabled} onChange={id => change(id === '__unknown__' ? null : id)}/>
  );
  const boolean = (key: string, value: boolean | null, change: (value: boolean | null) => void) => optional(key, value === null ? null : String(value), enums(['true', 'false']), id => change(id === null ? null : id === 'true'));
  const countries = rows((catalog?.data?.countries ?? []).filter(row => row.is_enabled === true));
  const registrationRows = (scoped?.data?.registrations ?? []).map(row => ({id: row.id, label: [
    countries.find(country => country.id === row.country_id)?.label, row.registration_type && t.has(String(row.registration_type)) ? t(String(row.registration_type)) : null,
    row.valid_from, row.valid_to].filter(Boolean).join(' · ') || t('company_tax_registration_id')}));
  const partnerIdentifiers = (identifiers?.data?.items.find(row => row.id === partner?.id)?.tax_identifiers ?? []) as Row[];
  return <fieldset className="min-w-0 space-y-3 rounded-md border p-3">
    <legend className="px-1 text-sm font-medium">{p('fiscalTitle')}</legend>
    {!!(catalog?.error || scoped?.error || identifiers?.error) && <Alert variant="destructive"><AlertDescription>{p('fiscalLookupError')}</AlertDescription></Alert>}
    <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <Choice label={t('tax_type_id')} required disabled={!catalog?.data} value={draft.tax_type_id} options={rows((catalog?.data?.types ?? []).filter(row => row.is_active === true))}
        onChange={tax_type_id => onChange({...draft, tax_type_id, company_tax_registration_id: null})}/>
      <Field label={t('tax_date')} value={draft.tax_date} required type="date" onChange={tax_date => onChange({...draft, tax_date, company_tax_registration_id: null})}/>
      {optional('company_tax_registration_id', draft.company_tax_registration_id, registrationRows, id => edit('company_tax_registration_id', id), !scoped?.data, 'automaticRegistration')}
      {optional('partner_tax_identifier_id', draft.partner_tax_identifier_id, partnerIdentifiers.map(row => ({id: row.id, label: [row.identifier_type && (t.has(String(row.identifier_type)) ? t(String(row.identifier_type)) : String(row.identifier_type)), row.country_code].filter(Boolean).join(' · ')})), id => edit('partner_tax_identifier_id', id), !identifiers?.data)}
      {boolean('partner_acting_as_taxable_person', draft.partner_acting_as_taxable_person, value => edit('partner_acting_as_taxable_person', value))}
      {boolean('ordinary_vat_territory_confirmed', facts.ordinary_vat_territory_confirmed, value => fact('ordinary_vat_territory_confirmed', value))}
      {(['dispatch_country_id', 'destination_country_id', 'service_location_country_id'] as const).map(key => <div key={key}>{optional(key, draft[key], countries, id => edit(key, id), !catalog?.data)}</div>)}
      {(['partner_establishment_country_id', 'goods_location_country_id'] as const).map(key => <div key={key}>{optional(key, facts[key], countries, id => fact(key, id), !catalog?.data)}</div>)}
      {optional('operation_category', facts.operation_category, enums(['ORDINARY_MOVABLE_GOODS', 'GENERAL_SERVICES']), id => fact('operation_category', id as typeof facts.operation_category))}
      {optional('special_tax_treatment', facts.special_tax_treatment, enums(['NONE', 'REVERSE_CHARGE', 'SPLIT_PAYMENT', 'EXEMPT', 'MARGIN', 'OTHER']), id => fact('special_tax_treatment', id as typeof facts.special_tax_treatment))}
      {optional('goods_customs_status', facts.goods_customs_status, enums(['NATIONAL_OR_UNION', 'OTHER']), id => fact('goods_customs_status', id as typeof facts.goods_customs_status))}
      <Field label={t('source_reference')} value={facts.source_reference ?? ''} maxLength={255} onChange={value => fact('source_reference', value || null)}/>
    </div>
  </fieldset>;
}

export function PricingCalculationOutcome({result, showBreakdown, unit}: {result: PricingCalculation | CalculationFailure; showBreakdown: boolean; unit: string}) {
  const t = useTranslations('pricingSimulator'), f = useTranslations('taxSimulator'), taxCalculation = useTranslations('taxCalculation'), locale = useLocale();
  const translated = (key: string) => /^[\w-]+$/.test(key) ? t.has(key) ? t(key) : f.has(key) ? f(key) : taxCalculation.has(key) ? taxCalculation(key) : null : null;
  if (!('status' in result)) {
    const detail = result.details?.outcome ?? result.details?.code;
    const field = result.details?.field?.split('.').at(-1);
    return <Alert variant="destructive"><AlertDescription>{[t(result.stage), translated(result.code) ?? t('calculationError'), detail && translated(detail), field && translated(field)].filter(Boolean).join(' · ')}</AlertDescription></Alert>;
  }
  const {commercial: c, tax, snapshot} = result;
  const number = (value: string) => exactDisplay(value, locale);
  const money = (value: string) => `${number(value)} ${c.currency_code}`;
  const unitPrice = (value: string) => `${money(value)} / ${unit}`;
  const summary = (rows: [string, string][]) => <dl className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3">{rows.map(([key, value]) => (
    <div key={key} className="min-w-0 break-words rounded-md border p-3 text-right text-sm tabular-nums"><dt className="text-muted-foreground">{t(key)}</dt><dd className="font-medium">{value}</dd></div>
  ))}</dl>;
  const line = tax?.lines[0], fiscalSummary = tax?.summaries[0];
  return <Card className="min-w-0 gap-4 p-4 sm:p-6" aria-live="polite">
    <section className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{t('calculationTitle')}</h2><Badge variant="secondary">{t('CALCULATED')}</Badge></div>
      {summary([['base_unit_price', unitPrice(c.base_unit_price)], ['effective_unit_price', unitPrice(c.effective_unit_price)],
        ['base_line_amount', money(c.base_line_amount)], ['total_discount_amount', money(c.total_discount_amount)],
        ['total_surcharge_amount', money(c.total_surcharge_amount)], ['commercial_amount', money(c.commercial_amount)],
        ['equivalent_discount_percentage', c.equivalent_discount_percentage === null ? '—' : `${number(c.equivalent_discount_percentage)}%`]])}
      {showBreakdown && !!c.applied_conditions?.length && <Table>
        <TableHeader><TableRow><TableHead kind="number">{t('sequence')}</TableHead><TableHead>{t('group')}</TableHead><TableHead>{t('condition')}</TableHead><TableHead>{t('calculationBase')}</TableHead><TableHead kind="number">{t('rate')}</TableHead><TableHead kind="number">{t('adjustment_amount')}</TableHead></TableRow></TableHeader>
        <TableBody>{c.applied_conditions.map(row => <TableRow key={row.condition_version_id}><TableCell kind="number">{row.sequence}</TableCell><TableCell>{row.group_code}</TableCell><TableCell>{row.condition_code}</TableCell><TableCell>{translated(row.calculation_base) ?? '—'}</TableCell><TableCell kind="number">{row.condition_type === 'DISCOUNT' ? '−' : '+'}{number(row.rate)}%</TableCell><TableCell kind="number">{money(row.adjustment_amount)}</TableCell></TableRow>)}</TableBody>
      </Table>}
    </section>
    <section className="grid min-w-0 gap-3">
      <h2 className="font-semibold">{t('fiscalTitle')}</h2>
      {line && tax ? <>
        {summary([['taxableAmount', money(line.taxableAmount)], ['taxRate', `${number(line.taxRate)}%`], ['taxAmount', money(line.taxAmount)],
          ['invoiceTaxAmount', money(line.invoiceTaxAmount)], ['grossAmount', money(line.grossAmount)], ['amountPayable', money(tax.totals.amountPayable)]])}
        {fiscalSummary && <p className="break-words text-sm">{[translated(fiscalSummary.treatment), translated(fiscalSummary.collectionMechanism), fiscalSummary.natureCode].filter(Boolean).join(' · ')}</p>}
      </> : <p className="text-sm text-muted-foreground">{t('taxNotCalculated')}</p>}
    </section>
    {showBreakdown && snapshot && <details className="min-w-0 rounded-md border p-3">
      <summary className="cursor-pointer font-semibold">{t('snapshot')}</summary>
      <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-3 text-xs">{JSON.stringify(snapshot, (key, value) => key === 'trace' ? undefined : value, 2)}</pre>
    </details>}
  </Card>;
}
