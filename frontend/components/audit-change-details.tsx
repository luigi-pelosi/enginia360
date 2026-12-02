"use client";

import {useTranslations} from 'next-intl';

export type AuditChange = {field: string; before: unknown; after: unknown};

export function AuditChangesTitle() {
  return useTranslations('auditChanges')('title');
}

export function AuditChangeDetails({changes, fieldLabel, formatValue}: {
  changes: AuditChange[] | null | undefined;
  fieldLabel: (field: string) => string;
  formatValue?: (field: string, value: unknown) => string | undefined;
}) {
  const t = useTranslations('auditChanges');
  const label = (field: string) => fieldLabel(field) || (t.has(`fields.${field}`) ? t(`fields.${field}`) : field.replaceAll('_', ' '));
  function valueText(field: string, value: unknown): string {
    if (value === undefined) return t('unavailable');
    if (value === null || value === '') return t('absent');
    const formatted = formatValue?.(field, value);
    if (formatted !== undefined) return formatted;
    if (typeof value === 'boolean') return t(value ? 'yes' : 'no');
    if (Array.isArray(value)) return value.length ? value.map(item => valueText(field, item)).join('\n') : t('absent');
    if (typeof value === 'object') return Object.entries(value).map(([key, item]) => `${label(key)}: ${valueText(key, item)}`).join(' · ') || t('absent');
    if (typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) return t('unavailable');
    return String(value);
  }
  if (!changes?.length) return <span className="text-muted-foreground">{t(changes ? 'unchanged' : 'unavailable')}</span>;
  return <details className="min-w-32 whitespace-normal">
    <summary className="cursor-pointer font-medium">{t('details')}</summary>
    <dl className="mt-2 grid gap-2 break-words">
      {changes.map(change => <div key={change.field} className="grid gap-1 border-t pt-2">
        <dt className="font-medium">{label(change.field)}</dt>
        <dd className="grid gap-1 whitespace-pre-line sm:grid-cols-2">
          <span><span className="font-medium text-muted-foreground">{t('previous')}: </span><span>{valueText(change.field, change.before)}</span></span>
          <span><span className="font-medium text-muted-foreground">{t('next')}: </span><span>{valueText(change.field, change.after)}</span></span>
        </dd>
      </div>)}
    </dl>
  </details>;
}
