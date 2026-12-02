"use client";

import {useEffect, useState} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useRead, type Scope} from '@/components/pricing-policy-controls';
import {can, type Session} from '@/lib/model';
import type {Assignment, AssignmentResource} from '@/lib/pricing-assignments';
import {type Direction, type Page} from '@/lib/pricing';

const kinds = {
  lists: {resource: 'pricing-price-list-assignments', path: '/pricing/price-list-assignments'},
  policies: {resource: 'pricing-policy-assignments', path: '/pricing/policy-assignments'},
} as const satisfies Record<string, {resource: AssignmentResource; path: string}>;
const labels = {
  it: {lists: 'Assegnazioni listini', policies: 'Assegnazioni politiche', policy: 'Politica commerciale', direct: 'Diretta', company: 'Generale aziendale', context: 'Contesto', noPolicy: 'Nessuna politica commerciale', until: 'Valida fino al (escluso)', open: 'Apri in Pricing Management'},
  en: {lists: 'Price list assignments', policies: 'Pricing policy assignments', policy: 'Commercial policy', direct: 'Direct', company: 'Company-wide', context: 'Context', noPolicy: 'No commercial policy', until: 'Valid until (exclusive)', open: 'Open in Pricing Management'},
};
const pageSize = 25;
type Kind = keyof typeof kinds;
type Props = {businessPartnerId: string; session: Session; scope: Scope; onError: (reason: unknown) => string};

export function PricingPartnerAssignments(props: Props) {
  const t = useTranslations('pricingPolicy');
  const {businessPartnerId, session} = props;
  if (!businessPartnerId || !can(session, 'business-partners', 'read')) return null;
  const lists = can(session, kinds.lists.resource, 'read');
  const policies = can(session, kinds.policies.resource, 'read');
  if (!lists && !policies) return null;
  return <div className="space-y-5">
    {(['SALE', 'PURCHASE'] as const).map(direction => <section key={direction} aria-labelledby={`bp-pricing-${direction}`} className="space-y-3">
      <h3 id={`bp-pricing-${direction}`} className="font-semibold">{t(direction)}</h3>
      {lists && <AssignmentSection key={businessPartnerId} kind="lists" direction={direction} {...props} />}
      {policies && <AssignmentSection key={`policy:${businessPartnerId}`} kind="policies" direction={direction} {...props} />}
    </section>)}
  </div>;
}

function AssignmentSection({kind, direction, businessPartnerId, scope, onError}: Props & {kind: Kind; direction: Direction}) {
  const locale = useLocale();
  const text = locale === 'it' ? labels.it : labels.en;
  const t = useTranslations('pricingPolicy'), a = useTranslations('app');
  const [page, setPage] = useState(1), [revision, retry] = useState(0);
  const query = new URLSearchParams({businessPartnerId, direction, status: 'PUBLISHED', page: String(page), pageSize: String(pageSize)});
  const result = useRead<Page<Assignment>>(scope, `${kinds[kind].path}?${query}`, revision);
  const data = result?.data;
  const [failure, setFailure] = useState<{read: typeof result; message: string}>();
  useEffect(() => {
    if (result && !result.data) setFailure({read: result, message: onError(result.error)});
  }, [result, onError]);
  const titleId = `bp-pricing-${direction}-${kind}`;
  const formatDate = new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeZone: 'UTC'});
  const date = (value: string | null) => {
    const time = value ? Date.parse(`${value}T00:00:00Z`) : NaN;
    return Number.isFinite(time) ? formatDate.format(time) : '—';
  };
  const targetLabel = kind === 'lists' ? t('price_list_id') : text.policy;
  return <Card className="gap-3 p-4" aria-labelledby={titleId} aria-busy={!result}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 id={titleId} className="font-medium">{text[kind]}</h4>
      <a className="text-sm text-primary underline" href={`?view=${kinds[kind].resource}`} aria-label={`${text.open} — ${text[kind]}`}>{text.open}</a>
    </div>
    {!result && <p role="status">{a('loading')}</p>}
    {result && !data && <div className="space-y-2">
      {failure?.read === result && <Alert variant="destructive"><AlertDescription>{failure.message}</AlertDescription></Alert>}
      <Button type="button" variant="outline" size="sm" onClick={() => retry(value => value + 1)}>{a('refresh')}</Button>
    </div>}
    {data && (!data.items.length ? <p role="status" className="text-sm text-muted-foreground">{a('empty')}</p> :
      <div className="overflow-x-auto"><Table aria-labelledby={titleId}>
        <TableHeader><TableRow>{[t('object'), t('company'), text.context, targetLabel, t('priority'), t('from'), text.until].map(column => <TableHead key={column}>{column}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{data.items.map(row => <TableRow key={row.id}>
          <TableCell className="whitespace-normal">{[row.code, row.name].filter(Boolean).join(' · ')}</TableCell>
          <TableCell className="whitespace-normal">{row.company_name}</TableCell>
          <TableCell><Badge variant="secondary">{row.context_kind === 'DIRECT' ? text.direct : text.company}</Badge></TableCell>
          <TableCell className="whitespace-normal">{row.assignment_mode === 'NO_POLICY' ? text.noPolicy : [row.target_code, row.target_name].filter(Boolean).join(' · ') || '—'}</TableCell>
          <TableCell>{row.priority}</TableCell><TableCell>{date(row.valid_from)}</TableCell><TableCell>{date(row.valid_to)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>)}
    {data && (page > 1 || data.total > pageSize) && <div className="pagination">
      <span>{a('page')} {page} {a('of')} {Math.max(1, Math.ceil(data.total / pageSize))}</span>
      <div>
        <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(Math.max(1, page - 1))}>{a('previous')}</Button>
        <Button type="button" variant="outline" size="sm" disabled={page * pageSize >= data.total} onClick={() => {if (page * pageSize < data.total) setPage(page + 1);}}>{a('next')}</Button>
      </div>
    </div>}
  </Card>;
}
