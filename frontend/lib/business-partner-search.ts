const criteriaKeys = ['bpCode', 'bpName', 'bpTaxId', 'bpCountry', 'bpPostalCode', 'bpCity', 'bpTaxType', 'bpTaxCountry'] as const;

export type PartnerSearchCriteria = Partial<Record<(typeof criteriaKeys)[number], string>>;

export type PartnerSearchOptions<T> = {
  /** Keep stable until the authorized scope or source changes. */
  load: (request: {criteria: PartnerSearchCriteria; page: number; pageSize: number; signal: AbortSignal}) => Promise<{items: T[]; page: number; pageSize: number; total: number}>;
  context?: string;
} & (
  | {profile?: 'identity'; scope?: never; geographyResource?: never}
  | {profile: 'geography' | 'fiscal'; scope: (path: string) => string; geographyResource?: 'business-partner-search' | 'document-partner-search'}
);

export function partnerSearchParams(criteria: PartnerSearchCriteria): Record<string, string> {
  const params: Record<string, string> = {};
  for (const key of criteriaKeys) {
    const value = criteria[key]?.trim();
    if (value) params[key] = key === 'bpCountry' || key === 'bpTaxCountry' || key === 'bpTaxType' ? value.toUpperCase() : value;
  }
  return params;
}
