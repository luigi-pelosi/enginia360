"use client";

import {useId, useRef, useState} from 'react';
import {useLocale, useTranslations} from 'next-intl';
import {api} from '@/lib/api';
import {CalendarMinus, CircleCheck, CircleX, Copy, Eye, Pencil, Plus, Trash2} from 'lucide-react';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {FilterBar} from '@/components/ui/filter-bar';
import {PublishOnSave} from '@/components/ui/publish-on-save';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {at, blankCriterion, commercialCriteriaOptions, criteriaDisplayKeys, criteriaOptions, hasLegacyCommercialCriterion, parameters, referenceLabel, type CommercialCriterion, type ConditionRow, type ConditionVersion, type Criterion, type CriterionReference, type RecordRow} from '@/lib/pricing-policy';
import {localPriceDate, shiftPriceDate, tierDecimal} from '@/lib/pricing-items';
import {commercialCode, commercialCodeMaxLength} from '@/lib/catalog-items';
import type {Page} from '@/lib/pricing';
import {Choice, CommercialCodeChoice, EditorDialog, Field, Paging, PendingReview, RemoteChoice, useCommand, useRead, useRecovery, type Command, type Scope} from './pricing-policy-controls';

type EditorTab = 'general' | 'criteria';
const editorTabs: EditorTab[] = ['general', 'criteria'];
type Draft = {kind: string; baseline?: number; fromList?: boolean; name: string; code: string; description: string; group: string; version: ConditionVersion; versionDirty?: boolean; labels?: Record<string, string>; tab?: EditorTab};
type State = {group: string; search: string; page: number; expanded?: boolean; versionPage?: number; selected?: string; date?: string; draft?: Draft};
type Props = {policy: RecordRow; root: string; groups: RecordRow[]; scope: Scope; storageKey: string; grant: (action: string) => boolean; fresh: (action: string) => Promise<boolean>; onError: (error: unknown) => string};
const blankVersion = (): ConditionVersion => ({condition_type: 'DISCOUNT', calculation_type: 'PERCENTAGE', value: '', priority: '0', valid_from: localPriceDate(), valid_to: null, criteria: []});
const versionDraft = (source: ConditionVersion): ConditionVersion => ({...source, value: String(source.value), valid_to: source.valid_to ? shiftPriceDate(source.valid_to, -1) : null, criteria: source.criteria.map(row => ({...row, minimum_quantity: row.minimum_quantity == null ? null : String(row.minimum_quantity)}))});
const criteriaSignature = (rows: Criterion[]) => rows.map(row => JSON.stringify(Object.fromEntries(Object.keys(blankCriterion()).sort().map(key => {
  const value = row[key as keyof Criterion];
  return [key, key === 'minimum_quantity' && value != null ? tierDecimal(value) : value ?? null];
})))).sort().join('\n');
const commands: Record<string, string> = {create: 'create', edit: 'update', add: 'update', draft: 'update', clone: 'update', publish: 'publish', closeVersion: 'close', cancelVersion: 'cancel', delete: 'delete'};
const options = Object.entries(criteriaOptions) as [CriterionReference, string][];
const commercialOptions = Object.entries(commercialCriteriaOptions) as [CommercialCriterion, string][];
const labelKey = (index: number, field: keyof Criterion) => `${index}:${field}`;
type VersionWrite = {condition: RecordRow; version: ConditionVersion};
type PublicationTarget = {path: string; condition: RecordRow; version: ConditionVersion & {id: string}};

function versionMatches(saved: ConditionVersion | undefined, expected: ConditionVersion, status: ConditionVersion['status']) {
  return saved?.status === status && !!saved && saved.condition_type === expected.condition_type && saved.calculation_type === expected.calculation_type &&
    tierDecimal(saved.value) === tierDecimal(expected.value) && Number(saved.priority) === Number(expected.priority) && saved.valid_from === expected.valid_from &&
    saved.valid_to === expected.valid_to && criteriaSignature(saved.criteria) === criteriaSignature(expected.criteria);
}

export function PricingConditions({policy, root, groups, scope, storageKey, grant, fresh, onError}: Props) {
  const t = useTranslations('pricingPolicy'), a = useTranslations('app');
  const pub = useTranslations('publishOnSave'), errors = useTranslations('errors');
  const locale = useLocale();
  const tabsId = useId();
  const [revision, setRevision] = useState(0);
  const [state, patch] = useRecovery<State>(storageKey, {group: '', search: '', page: 1});
  const write = useCommand(scope, `${storageKey}:pending`, onError);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const deciding = useRef(false);
  const [publication, setPublication] = useState<'published' | 'savedNotPublished'>();
  const collection = `${root}/conditions`, detailPath = state.selected ? at(collection, state.selected) : undefined;
  const today = localPriceDate();
  const date = state.date ?? today;
  const list = useRead<Page<ConditionRow>>(scope, grant('read') ? `${collection}?${parameters({search: state.search.trim(), groupId: state.group, page: state.page, pageSize: 25, date: today})}` : undefined, revision, true);
  const detail = useRead<RecordRow>(scope, grant('read') ? detailPath : undefined, revision);
  const historyPath = state.draft?.fromList && state.draft.kind !== 'edit' ? undefined : detailPath;
  const versions = useRead<Page<ConditionVersion>>(scope, grant('read') && historyPath ? `${historyPath}/versions?${parameters({page: state.versionPage ?? 1, pageSize: 25})}` : undefined, revision);
  const selectedDate = useRead<ConditionVersion | {version: ConditionVersion | null} | null>(scope, grant('read') && historyPath && shiftPriceDate(date, 0) ? `${historyPath}/versions/at-date?${parameters({date})}` : undefined, revision);
  const atDate = selectedDate?.data && ('version' in selectedDate.data ? selectedDate.data.version : selectedDate.data);
  const current = detail?.data;
  const firstVersion = versions?.data?.items.find(row => row.status === 'DRAFT') ?? versions?.data?.items[0];
  const editor = state.draft?.kind === 'edit' && !state.draft.version.id && firstVersion ? {...state.draft, version: versionDraft(firstVersion)} : state.draft;
  const loadingVersions = editor?.kind === 'edit' && !versions?.data && !editor.version.id;
  const busy = saving || write.busy || write.pending;
  const may = (kind: string) => policy.status !== 'ARCHIVED' && grant('read') && grant(commands[kind]);
  const stale = !!editor?.baseline && current?.version !== editor.baseline;
  const bump = () => setRevision(value => value + 1);
  const issue = write.error || (write.pending && !write.busy ? write.pendingMessage : '');
  const conditionFields = editor && ['create','edit','view'].includes(editor.kind);
  const versionFields = editor && (['create','add','draft'].includes(editor.kind) || editor.kind === 'edit' && editor.version.status === 'DRAFT');
  const showVersion = versionFields || !!editor?.version.id && ['edit','view'].includes(editor.kind);
  const tabbed = versionFields || editor?.kind === 'edit' || editor?.kind === 'view';
  const editorTab = editor?.tab === 'criteria' ? 'criteria' : 'general';
  const legacyDraft = !!editor?.version.criteria.some(hasLegacyCommercialCriterion);
  const invalidCommercialCodes = editor?.version.criteria.some(row => commercialOptions.some(([field]) => Array.from(commercialCode(row[field]) ?? '').length > commercialCodeMaxLength));
  const missingCommercialBrand = editor?.version.criteria.some(row => !row.brand_id && commercialOptions.some(([field]) => !!commercialCode(row[field])));
  const dates = versionFields || editor?.kind === 'clone' || editor?.kind === 'closeVersion';
  const update = (changes: Partial<Draft>) => {if (editor && !busy) patch({draft: {...editor, ...changes}});};
  const selectTab = (tab: EditorTab, focus = false) => {
    update({tab});
    if (focus) document.getElementById(`${tabsId}-tab-${tab}`)?.focus();
  };
  const changeVersion = (changes: Partial<ConditionVersion>) => {if (editor) update({version: {...editor.version, ...changes}, versionDirty: true});};
  const selectedAfter = editor?.fromList || editor?.kind === 'create' || editor?.kind === 'delete' ? undefined : state.selected;
  const close = () => {if (!busy) {patch({draft: undefined, selected: selectedAfter}); write.clear();}};
  function begin(kind: string, source?: ConditionVersion, row?: ConditionRow) {
    const target = kind === 'create' ? undefined : row ?? current;
    if (busy || !may(kind) || (kind !== 'create' && !target) || (kind === 'publish' && !source?.criteria.length)) return;
    if ((kind === 'add' && row?.has_published_versions !== true) || (kind === 'delete' && row?.has_published_versions !== false)) return;
    write.clear();
    setPublication(undefined);
    const initial = source ? versionDraft(source) : blankVersion();
    if (kind === 'closeVersion') initial.valid_to = localPriceDate();
    if (kind === 'clone') {initial.valid_from = localPriceDate(); initial.valid_to = null;}
    patch({...(row ? {selected: row.id, versionPage: 1} : {}), draft: {kind, fromList: !!row, baseline: target?.version, name: target?.name ?? '', code: target?.code ?? '', description: target?.description ?? '', group: target ? target.pricing_condition_group_id ?? '' : groups.find(group => group.id === state.group)?.id ?? groups[0]?.id ?? '', version: initial}});
  }
  function versionValues() {
    if (!editor) return null;
    const v = editor.version, valid_to = v.valid_to ? shiftPriceDate(v.valid_to, 1) : null;
    if (!shiftPriceDate(v.valid_from, 0) || v.valid_to && (!valid_to || v.valid_to < v.valid_from)) return null;
    const value = tierDecimal(v.value), priority = Number(v.priority);
    if (!value || v.condition_type === 'DISCOUNT' && Number(value) > 100 || !/^\d+$/.test(String(v.priority)) || priority > 2147483647) return null;
    return {condition_type: v.condition_type, calculation_type: v.calculation_type, value, priority, valid_from: v.valid_from, valid_to};
  }
  function criterionValues() {
    if (!editor || legacyDraft || invalidCommercialCodes || missingCommercialBrand) return null;
    const v = editor.version;
    const criteria = v.criteria.map(({price_list_id, brand_id, item_category_id, item_id, item_nature, quantity_uom_id, commercial_category_code, commercial_family_code, ...row}) => ({price_list_id, brand_id, item_category_id, item_id, item_nature, quantity_uom_id, commercial_category_code: commercialCode(commercial_category_code), commercial_family_code: commercialCode(commercial_family_code), minimum_quantity: row.minimum_quantity === null ? null : tierDecimal(row.minimum_quantity)}));
    if (criteria.some((row, index) => !!row.quantity_uom_id !== !!row.minimum_quantity || row.minimum_quantity === null && v.criteria[index].minimum_quantity !== null) || new Set(criteria.map(row => JSON.stringify(row))).size !== criteria.length) return null;
    return criteria;
  }
  const invalidGeneral = !!editor && (conditionFields && (!editor.name.trim() || !editor.code.trim()) ||
    editor.kind === 'create' && !groups.some(group => group.id === editor.group) || versionFields && !versionValues());
  const saveVersion = !!versionFields || editor?.kind === 'clone';
  const blockedReason = !may('publish') ? errors('forbidden') : !editor?.version.criteria.length ? t('pricing_criteria_required') : legacyDraft ? t('legacyCommercialDraft') : undefined;

  async function submit(publish?: boolean) {
    if (!editor || !may(editor.kind) || stale || write.stale || busy || deciding.current || loadingVersions || versionFields && legacyDraft || editor.kind === 'publish' && (!editor.version.criteria.length || legacyDraft)) return;
    const {kind, version: v, baseline} = editor;
    const version = versionValues(), criteria = criterionValues();
    if (invalidGeneral) {if (tabbed) selectTab('general', true); return;}
    if (versionFields && !criteria) {selectTab('criteria', true); return;}
    const values = version && criteria ? {...version, criteria} : null;
    const identity = {name: editor.name.trim(), code: editor.code.trim(), description: editor.description.trim() || null};
    if (conditionFields && (!identity.name || !identity.code) || versionFields && !values) return;
    const valid_to = v.valid_to ? shiftPriceDate(v.valid_to, 1) : null;
    if (kind === 'closeVersion' && (!valid_to || valid_to <= v.valid_from || v.valid_to! < localPriceDate()) || kind === 'clone' && (!v.id || !shiftPriceDate(v.valid_from, 0) || v.valid_to && (!valid_to || valid_to < v.valid_from))) return;
    if (saveVersion && publish === undefined) {setConfirming(true); return;}
    if (publish !== undefined && (!confirming || !saveVersion || publish && blockedReason)) return;
    const expected = {expected_version: baseline};
    let target: PublicationTarget | undefined;
    const matchesIdentity = (row: RecordRow) => row.name === identity.name && row.code === identity.code && (row.description ?? null) === identity.description;
    async function verifyDraft(path: string, condition: RecordRow, versionId: string, snapshot: ConditionVersion) {
      const saved = await api<ConditionVersion>(scope(at(`${path}/versions`, versionId)));
      if (saved.id !== versionId || !versionMatches(saved, snapshot, 'DRAFT')) return false;
      const after = await api<RecordRow>(scope(path));
      if (after.id !== condition.id || after.version !== condition.version) return false;
      target = {path, condition, version: {...saved, id: versionId}};
      return true;
    }
    let command: Command;
    if (kind === 'create') {
      command = {path: collection, method: 'POST', body: {...identity, pricing_condition_group_id: editor.group, initial_version: values}, verify: async (observed, accepted) => {
        const row = observed as RecordRow;
        if (!row?.id || row.id !== (accepted as RecordRow)?.id || row.version !== 1 || !matchesIdentity(row) || row.pricing_condition_group_id !== editor.group) return false;
        const path = at(collection, row.id);
        const page = await api<Page<ConditionVersion>>(scope(`${path}/versions?${parameters({page: 1, pageSize: 1})}`));
        const id = page.items[0]?.id;
        return page.total === 1 && !!id && verifyDraft(path, row, id, values!);
      }};
    } else {
      if (!detailPath) return;
      const verify: Command['verify'] = observed => (observed as RecordRow)?.id === state.selected && (observed as RecordRow)?.version === baseline! + 1;
      if (kind === 'edit') {
        const draft = editor.versionDirty && v.id && values ? {id: v.id, ...values} : undefined;
        command = {path: detailPath, method: 'PUT', body: {...identity, ...expected, ...(draft ? {draft_version: draft} : {})}, read: detailPath, verify: async (observed, accepted) => {
          const matches = (row: unknown) => {
            const record = row as RecordRow;
            return !!record && verify(record, accepted) && matchesIdentity(record);
          };
          if (!matches(observed) || !matches(accepted)) return false;
          if (!draft && !publish) return true;
          return !!v.id && !!values && verifyDraft(detailPath, observed as RecordRow, v.id, values);
        }};
      }
      else if (kind === 'delete') command = {path: `${detailPath}?${parameters({expected_version: baseline!})}`, method: 'DELETE', read: `${collection}?${parameters({search: current?.code ?? '', groupId: editor.group, page: 1, pageSize: 25})}`, verify: observed => !(observed as Page<RecordRow>).items.some(row => row.id === state.selected)};
      else {
        const versionsPath = `${detailPath}/versions`;
        if (kind !== 'add' && !v.id) return;
        const path = v.id ? at(versionsPath, v.id) : versionsPath;
        if (['add', 'clone', 'draft'].includes(kind)) {
          const snapshot = kind === 'clone' ? {...v, valid_to} : values!;
          command = {path: kind === 'clone' ? `${path}/clone` : path, method: kind === 'draft' ? 'PUT' : 'POST', body: {...expected, ...(kind === 'clone' ? {valid_from: v.valid_from, valid_to} : values)}, read: detailPath,
            verify: async (observed, accepted) => {
              const {condition, version} = (accepted ?? {}) as VersionWrite;
              if (!verify(observed, accepted) || !verify(condition, accepted) || !version?.id || (kind === 'draft' ? version.id !== v.id : version.id === v.id)) return false;
              return verifyDraft(detailPath, observed as RecordRow, version.id, snapshot);
            }};
        } else {
          command = {path: `${path}/${commands[kind]}`, method: 'POST', body: {...expected, ...(kind === 'closeVersion' ? {valid_to} : {})}, read: detailPath, verify};
        }
      }
    }
    const done = () => {patch({draft: undefined, selected: selectedAfter}); bump();};
    if (publish === undefined) return write.execute(command, () => fresh(commands[kind]), done);
    deciding.current = true;
    setSaving(true);
    setConfirming(false);
    setPublication(undefined);
    try {
      let saved = false;
      await write.execute(command, async () => await fresh(commands[kind]) && (!publish || await fresh('publish')), () => {saved = true;});
      if (!saved) return;
      if (!publish || !target) {done(); return;}
      const {path, condition, version: savedVersion} = target;
      const versionPath = at(`${path}/versions`, savedVersion.id);
      // The save is already committed and verified; never offer it again if publication fails.
      done();
      let published = false;
      await write.execute({path: `${versionPath}/publish`, method: 'POST', body: {expected_version: condition.version}, read: versionPath,
        verify: async (observed, accepted) => {
          const result = accepted as VersionWrite;
          const row = observed as ConditionVersion;
          if (result?.condition?.id !== condition.id || result.condition.version !== condition.version + 1 || result.version?.id !== savedVersion.id ||
            row?.id !== savedVersion.id || !versionMatches(row, savedVersion, 'PUBLISHED')) return false;
          const root = await api<RecordRow>(scope(path));
          return root.id === condition.id && root.version === condition.version + 1;
        }}, () => fresh('publish'), () => {published = true; bump();});
      setPublication(published ? 'published' : 'savedNotPublished');
    } finally {
      deciding.current = false;
      setSaving(false);
    }
  }
  function icon(label: string, Icon: typeof Eye, click: () => void, blockedReason?: string) {return <Button title={blockedReason ?? label} aria-label={label} type="button" variant="ghost" size="icon" className="size-8" disabled={busy || !!blockedReason} onClick={click}><Icon aria-hidden="true"/></Button>;}
  const choices = (keys: string[]) => keys.map(id => ({id, label: t(id)}));
  const shownVersions = versions?.data?.items ?? [];
  const missingCriteria = (row: ConditionVersion) => row.status === 'DRAFT' && row.criteria.length === 0;
  const criteriaRequired = t('pricing_criteria_required');
  const editable = !!editor && may(editor.kind) && !stale && !write.stale && !busy && !loadingVersions && !(legacyDraft && (versionFields || editor.kind === 'publish'));
  const versionEditable = editable && !!versionFields;
  function selectedCriterionLabel(index: number, field: CriterionReference) {
    const id = editor?.version.criteria[index]?.[field];
    if (!id) return undefined;
    const local = editor?.labels?.[labelKey(index, field)];
    if (local) return local;
    const key = criteriaDisplayKeys[field];
    const saved = editor?.version.criteria_display?.[index]?.[key];
    if (saved) return referenceLabel(saved);
    // Recupera l'etichetta anche per le bozze aperte prima dell'aggiornamento.
    const observed = versions?.data?.items.find(row => row.id === editor?.version.id);
    const match = observed?.criteria.findIndex(row => row[field] === id) ?? -1;
    const recovered = observed?.criteria_display?.[match]?.[key];
    return recovered ? referenceLabel(recovered) : undefined;
  }
  function updateRow(index: number, row: Criterion, field?: CriterionReference, label?: string) {
    if (!editor) return;
    update({version: {...editor.version, criteria: editor.version.criteria.map((item, i) => i === index ? row : item)}, versionDirty: true, labels: field ? {...editor.labels, [labelKey(index, field)]: label ?? ''} : editor.labels});
  }
  function removeRow(index: number) {
    if (!editor) return;
    const labels = Object.fromEntries(Object.entries(editor.labels ?? {}).flatMap(([key, value]) => {const [row, field] = key.split(':'); const n = Number(row); return n === index ? [] : [[`${n > index ? n - 1 : n}:${field}`, value]];}));
    update({labels, versionDirty: true, version: {...editor.version, criteria: editor.version.criteria.filter((_, i) => i !== index), criteria_display: editor.version.criteria_display?.filter((_, i) => i !== index)}});
  }
  function economics(value: ConditionVersion) {return <><span>{t(value.condition_type)} · {String(value.value)}%</span> <Badge variant="secondary">{t(value.status ?? 'DRAFT')}</Badge></>;}
  return <section className="grid min-w-0 gap-3">
    {publication && !write.pending && <Alert variant={publication === 'savedNotPublished' ? 'destructive' : 'default'}><AlertDescription>{pub(publication)}</AlertDescription></Alert>}
    {!state.selected && !editor && <PendingReview write={write} refresh={bump} done={bump}/>}
    {issue && !editor && <Alert variant="destructive"><AlertDescription>{issue}</AlertDescription></Alert>}
    {list?.error !== undefined && <Alert variant="destructive"><AlertDescription>{t('loadError')}</AlertDescription></Alert>}
    {may('create') && groups.length > 0 && <Button type="button" className="justify-self-end" disabled={busy} onClick={() => begin('create')}><Plus aria-hidden="true"/>{t('newCondition')}</Button>}
    <Card className="min-w-0 gap-0 overflow-hidden py-0">
      <FilterBar id="pricing-conditions-filters" expanded={state.expanded ?? false} onExpandedChange={expanded => patch({expanded})} fields={[
        {key: 'search', minWidth: 155, grow: true, content: <Field label={a('search')} value={state.search} maxLength={150} onChange={search => patch({search, page: 1})}/>},
        {key: 'group', minWidth: 175, content: <Choice label={t('conditionGroup')} options={[{id: '__all__', label: t('allGroups')}, ...groups.map(row => ({id: row.id, label: referenceLabel(row)}))]} value={state.group || '__all__'} onChange={group => patch({group: group === '__all__' ? '' : group, page: 1})}/>},
      ]}/>
      <Table><TableHeader><TableRow><TableHead>{t('code')}</TableHead><TableHead>{t('name')}</TableHead><TableHead>{t('conditionGroup')}</TableHead><TableHead kind="number">{t('value')}</TableHead><TableHead kind="number">{t('priority')}</TableHead><TableHead kind="actions" className="w-36 min-w-36">{a('actions')}</TableHead></TableRow></TableHeader>
        <TableBody>{!list?.data?.items.length && <TableRow><TableCell colSpan={6} className="py-4 text-center text-muted-foreground">{list?.data ? a('empty') : list?.error ? '—' : a('loading')}</TableCell></TableRow>}{list?.data?.items.map(row => {
          const summary = row.version_summary;
          return <TableRow key={row.id}><TableCell>{row.code}</TableCell><TableCell className="primary-cell">{row.name}</TableCell><TableCell>{groups.find(group => group.id === row.pricing_condition_group_id)?.name ?? '—'}</TableCell>
            <TableCell kind="number">{summary ? <>{summary.status === 'DRAFT' && <Badge variant="secondary" className="mr-2">{t('DRAFT')}</Badge>}{locale === 'it' ? summary.value.replace('.', ',') : summary.value}%</> : '—'}</TableCell>
            <TableCell kind="number">{summary?.priority ?? '—'}</TableCell><TableCell kind="actions"><div className="flex justify-center">
              {icon(`${t('details')} ${referenceLabel(row)}`, Eye, () => patch({selected: row.id, versionPage: 1}))}
              {may('edit') && icon(`${t('edit')} ${referenceLabel(row)}`, Pencil, () => begin('edit', undefined, row))}
              {may('delete') && row.has_published_versions === false && icon(`${t('delete')} ${referenceLabel(row)}`, Trash2, () => begin('delete', undefined, row))}
              {may('add') && row.has_published_versions === true && icon(`${t('add')} ${referenceLabel(row)}`, Plus, () => begin('add', undefined, row))}
            </div></TableCell></TableRow>;
        })}</TableBody></Table>
      <div className="border-t p-3 empty:hidden"><Paging data={list?.data} onPage={page => patch({page})}/></div>
    </Card>
    {(state.selected || editor) && <EditorDialog title={editor ? t(editor.kind === 'create' ? 'newCondition' : editor.kind) : current ? referenceLabel(current) : t('details')} description={current?.description ?? undefined} close={editor ? close : () => patch({selected: undefined})} busy={busy} onSubmit={editable ? submit : undefined} submit={editor && ['publish','closeVersion','cancelVersion','delete'].includes(editor.kind) ? t(editor.kind) : undefined}>
      {issue && <Alert variant="destructive"><AlertDescription>{issue}</AlertDescription></Alert>}
      {<PendingReview write={write} refresh={bump} done={() => {patch({draft: undefined, selected: selectedAfter}); bump();}}/>}
      {!editor ? <>{detail?.error !== undefined || versions?.error !== undefined ? <Alert variant="destructive"><AlertDescription>{t('loadError')}</AlertDescription></Alert> : !current ? a('loading') : <>
        <Choice label={t('conditionGroup')} value={current.pricing_condition_group_id ?? ''} options={groups.map(row => ({id: row.id, label: referenceLabel(row)}))} disabled onChange={() => {}}/>
        <div className="grid gap-3 sm:grid-cols-2"><Field label={t('name')} value={current.name} disabled onChange={() => {}}/><Field label={t('code')} value={current.code ?? ''} disabled onChange={() => {}}/></div>
        <Field label={t('description')} value={current.description ?? ''} disabled onChange={() => {}}/>
        <Field label={t('asOf')} type="date" value={date} onChange={date => patch({date})}/><div>{atDate ? economics(atDate) : '—'}</div>
        {may('publish') && shownVersions.some(missingCriteria) && <p className="text-sm text-muted-foreground">{criteriaRequired}</p>}
        <h3 className="font-semibold">{t('history')}</h3><div className="overflow-x-auto"><Table><TableHeader><TableRow><TableHead>{t('from')}</TableHead><TableHead>{t('through')}</TableHead><TableHead kind="number">{t('value')}</TableHead><TableHead kind="number">{t('priority')}</TableHead><TableHead kind="status">{t('status')}</TableHead><TableHead kind="actions" className="w-40">{a('actions')}</TableHead></TableRow></TableHeader><TableBody>{shownVersions.map(row => <TableRow key={row.id}><TableCell>{row.valid_from}</TableCell><TableCell>{row.valid_to ? shiftPriceDate(row.valid_to, -1) : '—'}</TableCell><TableCell kind="number">{t(row.condition_type)} {String(row.value)}%</TableCell><TableCell kind="number">{row.priority}</TableCell><TableCell kind="status"><Badge variant="secondary">{t(row.status ?? 'DRAFT')}</Badge></TableCell><TableCell kind="actions"><div className="flex justify-center">{icon(t('details'), Eye, () => {patch({draft: {kind:'view', baseline: current.version, name: current.name, code: current.code ?? '', description: current.description ?? '', group: current.pricing_condition_group_id ?? '', version: {...row, value: String(row.value), valid_to: row.valid_to ? shiftPriceDate(row.valid_to, -1) : null}}});})}{row.status === 'DRAFT' && may('draft') && icon(t('draft'), Pencil, () => begin('edit', row))}{row.status === 'DRAFT' && may('publish') && icon(t('publish'), CircleCheck, () => begin('publish', row), missingCriteria(row) ? criteriaRequired : undefined)}{may('clone') && icon(t('clone'), Copy, () => begin('clone', row))}{row.status === 'PUBLISHED' && row.valid_from <= today && (!row.valid_to || today < row.valid_to) && may('closeVersion') && icon(t('closeVersion'), CalendarMinus, () => begin('closeVersion', row))}{(row.status === 'DRAFT' || row.status === 'PUBLISHED' && row.valid_from > today) && may('cancelVersion') && icon(t('cancelVersion'), CircleX, () => begin('cancelVersion', row))}</div></TableCell></TableRow>)}</TableBody></Table></div><Paging data={versions?.data}
        onPage={versionPage => patch({versionPage})}/>
      </>}</> : <>
      {legacyDraft && <Alert variant="destructive"><AlertDescription>{t('legacyCommercialDraft')}</AlertDescription></Alert>}
      {editor.fromList && (detail?.error !== undefined || loadingVersions && versions?.error !== undefined) && <Alert variant="destructive"><AlertDescription>{t('loadError')}</AlertDescription></Alert>}
      {stale && current && <Alert variant="destructive"><AlertDescription>{t('stale')}</AlertDescription></Alert>}
      {tabbed && <div role="tablist" aria-label={t('details')} className="flex flex-wrap gap-2">
        {editorTabs.map((tab, index) => <Button key={tab} type="button" role="tab" id={`${tabsId}-tab-${tab}`} aria-controls={`${tabsId}-panel-${tab}`} aria-selected={editorTab === tab} tabIndex={editorTab === tab ? 0 : -1} variant={editorTab === tab ? 'default' : 'outline'} disabled={busy} onClick={() => selectTab(tab)} onKeyDown={event => {
          const next = event.key === 'Home' ? editorTabs[0] : event.key === 'End' ? editorTabs[1] : ['ArrowLeft', 'ArrowRight'].includes(event.key) ? editorTabs[1 - index] : undefined;
          if (next) {event.preventDefault(); selectTab(next, true);}
        }}>{t(tab)}</Button>)}
      </div>}
      <div role={tabbed ? 'tabpanel' : undefined} id={`${tabsId}-panel-general`} aria-labelledby={tabbed ? `${tabsId}-tab-general` : undefined} hidden={!!tabbed && editorTab !== 'general'}>
      {(!tabbed || editorTab === 'general') && <div className="grid min-w-0 gap-4">
      {conditionFields && <Choice label={t('conditionGroup')} required value={editor.group} disabled={!editable || editor.kind !== 'create'} options={groups.map(row => ({id: row.id, label: referenceLabel(row)}))} onChange={group => update({group})}/>}
      {editor.kind === 'edit' && shownVersions.length > 0 && <><Choice label={t('version')} value={editor.version.id ?? ''} disabled={busy || editor.versionDirty} options={(shownVersions.some(row => row.id === editor.version.id) ? shownVersions : [editor.version, ...shownVersions]).flatMap(row => row.id ? [{id: row.id, label: `${row.valid_from} · ${t(row.status ?? 'DRAFT')}`}] : [])} onChange={id => {const row = shownVersions.find(value => value.id === id); if (row && !editor.versionDirty) update({version: versionDraft(row), labels: undefined});}}/><Paging data={versions?.data} onPage={versionPage => patch({versionPage})}/></>}
      {conditionFields && <><div className="grid gap-3 sm:grid-cols-2"><Field label={t('name')} required maxLength={150} value={editor.name} disabled={!editable} onChange={name => update({name})}/><Field label={t('code')} required maxLength={50} value={editor.code} disabled={!editable} onChange={code => update({code})}/></div><Field label={t('description')} value={editor.description} disabled={!editable} onChange={description => update({description})}/></>}
      {showVersion && <div className="grid gap-3 sm:grid-cols-3"><Choice label={t('condition_type')} required options={choices(['DISCOUNT','SURCHARGE'])} value={editor.version.condition_type} disabled={!versionEditable} onChange={condition_type => changeVersion({condition_type})}/><Field label={t('value')} required value={editor.version.value} disabled={!versionEditable} inputMode="decimal" maxLength={20} onChange={value => changeVersion({value})}/><Field label={t('priority')} required value={String(editor.version.priority)} disabled={!versionEditable} inputMode="numeric" maxLength={10} onChange={priority => changeVersion({priority})}/></div>}
      {(dates || showVersion) && <div className="grid gap-3 sm:grid-cols-2">{editor.kind !== 'closeVersion' && <Field label={t('from')} type="date" required value={editor.version.valid_from} disabled={!(versionEditable || editable && ['clone','closeVersion'].includes(editor.kind))} onChange={valid_from => changeVersion({valid_from})}/>}<Field label={t('through')} type="date" required={editor.kind === 'closeVersion'} value={editor.version.valid_to ?? ''} disabled={!(versionEditable || editable && ['clone','closeVersion'].includes(editor.kind))} onChange={valid_to => changeVersion({valid_to: valid_to || null})}/></div>}
      {versionFields && editable && !versionValues() && <p className="text-sm text-muted-foreground">{t('invalidVersion')}</p>}
      </div>}
      </div>
      {tabbed && <div role="tabpanel" id={`${tabsId}-panel-criteria`} aria-labelledby={`${tabsId}-tab-criteria`} hidden={editorTab !== 'criteria'}>
      {editorTab === 'criteria' && <div className="grid min-w-0 gap-3">
      {showVersion && <fieldset aria-labelledby={`${tabsId}-tab-criteria`} className="grid min-w-0 gap-3">{editor.version.criteria.map((row, index) => <div key={index} className="grid min-w-0 gap-3 rounded-md border p-3"><div className="flex items-center justify-between"><h4>{t('criterion', {number: index + 1})}</h4>{versionEditable && icon(`${t('delete')} ${index + 1}`, Trash2, () => removeRow(index))}</div>{Object.values(row).every(value => value == null || value === '') && <span>{t('universal')}</span>}<div className="grid min-w-0 gap-3 sm:grid-cols-2">{options.map(([field, kind]) => <RemoteChoice key={`${index}:${field}:${editor.version.id ?? 'new'}`} label={t(field)} scope={scope} path={`${root}/options?${parameters({kind})}`} value={row[field]} selectedLabel={selectedCriterionLabel(index, field)} disabled={!versionEditable} required={field === 'quantity_uom_id' && row.minimum_quantity !== null || field === 'brand_id' && commercialOptions.some(([name]) => !!commercialCode(row[name]))} onChange={selection => updateRow(index, {...row, [field]: selection?.id ?? null}, field, selection ? referenceLabel(selection) : '')}/>)}{commercialOptions.map(([field, kind]) => <CommercialCodeChoice key={`${field}:${row.brand_id ?? ''}`} label={t(field)} scope={scope} path={row.brand_id ? `${root}/options?${parameters({kind, brandId: row.brand_id})}` : undefined} value={row[field] ?? ''} readOnly={!versionEditable} onChange={value => updateRow(index, {...row, [field]: value})}/>)}<Choice label={t('item_nature')} value={row.item_nature ?? '__all__'} disabled={!versionEditable} options={[{id:'__all__', label: t('allNatures')}, ...choices(['GOOD','INTANGIBLE','SERVICE','CHARGE'])]} onChange={value => updateRow(index, {...row, item_nature: value === '__all__' ? null : value})}/><Field label={t('minimum_quantity')} value={row.minimum_quantity === null ? '' : String(row.minimum_quantity)} required={!!row.quantity_uom_id} disabled={!versionEditable} inputMode="decimal" maxLength={20} onChange={value => updateRow(index, {...row, minimum_quantity: value || null})}/></div></div>)}{versionEditable && editor.version.criteria.length < 100 && <Button variant="outline" type="button" size="icon" className="justify-self-start" aria-label={t('addCriterion')} title={t('addCriterion')} onClick={() => changeVersion({criteria: [...editor.version.criteria, blankCriterion()]})}><Plus aria-hidden="true"/></Button>}</fieldset>}
      {versionFields && editable && !criterionValues() && <p className="text-sm text-muted-foreground">{t(missingCommercialBrand ? 'commercialBrandRequired' : invalidCommercialCodes ? 'commercialCodeTooLong' : 'invalidVersion')}</p>}
      </div>}
      </div>}
      {['publish','closeVersion','cancelVersion','delete'].includes(editor.kind) && <p>{t('confirm', {name: editor.name})}</p>}
    </>}
    </EditorDialog>}
    {confirming && <PublishOnSave open onCancel={() => setConfirming(false)} onDecision={submit} blockedReason={blockedReason}/>}
  </section>;
}
