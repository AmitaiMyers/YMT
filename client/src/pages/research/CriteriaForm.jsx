// Mandate criteria form. Used to create a mandate (admin) and to save a new version (owner or admin).
// Lists are edited one item per line; need types and sectors are checkbox groups (no sector ticked = any sector).
// 30.11.2026: grouped into titled sections with plain explanations; the team can add needs in its own words and write
// detailed instructions that reach the agent word for word, and see exactly what the agent receives before saving.
// The needs and sectors lists also hold the team's own entries (criteria_options), added and edited from the form; a
// ticked one is saved by its name in extra_needs / extra_sectors, next to anything written in the box below the list.
// A new agent can be filled from the Excel template (docs/agent-template.xlsx); the team checks the form, then saves.
// 08.12.2026: every length limit (shared/criteriaLimits.js) is checked here, next to the field and in Hebrew, before
// anything is sent; long texts show how much room is left.

import { useEffect, useState } from 'react';
import { Download, Eye, Pencil } from 'lucide-react';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useAction, useLoad } from '../../hooks/useApi.js';
import { post } from '../../api.js';
import { Button, ErrorBox, Loaded, SkeletonRows, Dialog, InfoTip, FilePicker, Notice, buttonClasses } from '../../ui/index.js';
import { useAuth } from '../../auth/AuthProvider.jsx';
import { ServicesEditor } from './ServicesEditor.jsx';
import { CriteriaOptionsEditor } from './CriteriaOptionsEditor.jsx';
import { applyAgentSheet } from './agentSheetImport.js';
import { readRows } from '../../lib/spreadsheet.js';
import { FieldRow, FieldInput } from '../../components/EntityForm.jsx';
import { NEED_TYPES, SECTORS } from '../../../../shared/enums.js';
import { CRITERIA_LIMITS } from '../../../../shared/criteriaLimits.js';

const LIST_FIELDS = ['target_countries', 'false_positives', 'search_terms', 'exclusions', 'extra_needs', 'extra_sectors'];
const NUMBER_FIELDS = ['employees_min', 'employees_max', 'revenue_min_usd', 'revenue_max_usd', 'revenue_floor_usd'];
// Each own-entries list, the free-text field its ticked names are saved in, and the state key holding the ticked names.
const OWN_LISTS = { need: { field: 'extra_needs', picked: 'picked_needs' }, sector: { field: 'extra_sectors', picked: 'picked_sectors' } };

const toLines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/**
 * Line up the ticked own entries with the current lists: a written line that names an entry becomes ticked, and a
 * ticked name no longer in the list (removed) goes back to the box as text, so nothing is dropped silently.
 */
function syncPicked(state, options) {
  const next = { ...state };
  for (const [kind, { field, picked }] of Object.entries(OWN_LISTS)) {
    const nameByKey = new Map(options.filter((option) => option.kind === kind).map((option) => [option.name.toLowerCase(), option.name]));
    const lines = [...state[picked], ...toLines(state[field])];
    next[picked] = [...new Set(lines.filter((line) => nameByKey.has(line.toLowerCase())).map((line) => nameByKey.get(line.toLowerCase())))];
    next[field] = lines.filter((line) => !nameByKey.has(line.toLowerCase())).join('\n');
  }
  return next;
}

function toState(version) {
  const state = { need_types: version.need_types ?? [], sectors: version.sectors ?? [], service_codes: version.service_codes ?? [], accept_rule: version.accept_rule ?? '', proposed_service: version.proposed_service ?? '', instructions: version.instructions ?? '', change_note: '', code: '', name: '', picked_needs: [], picked_sectors: [] };
  for (const field of LIST_FIELDS) state[field] = (version[field] ?? []).join('\n');
  for (const field of NUMBER_FIELDS) state[field] = version[field] === null || version[field] === undefined ? '' : String(version[field]);
  return state;
}

function toPayload(state, mode) {
  const payload = { need_types: state.need_types, sectors: state.sectors, service_codes: state.service_codes, accept_rule: state.accept_rule, proposed_service: state.proposed_service, instructions: state.instructions };
  for (const field of LIST_FIELDS) payload[field] = toLines(state[field]);
  for (const { field, picked } of Object.values(OWN_LISTS)) payload[field] = [...new Set([...state[picked], ...payload[field]])];
  for (const field of NUMBER_FIELDS) payload[field] = state[field] === '' ? null : Number(state[field]);
  if (mode === 'create') return { ...payload, code: state.code.trim().toUpperCase(), name: state.name };
  return { ...payload, change_note: state.change_note };
}

function Check({ label, checked, onChange }) {
  return (
    <label className="flex min-h-10 cursor-pointer items-center gap-2 text-sm">
      <input type="checkbox" className="h-5 w-5 accent-[var(--primary)]" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

const toggle = (list, value, on) => (on ? [...list, value] : list.filter((item) => item !== value));

/** @param {{ labelOf: (value: string) => string }} props labels come from the caller (translated codes or catalogue names) */
function CheckboxGroup({ legend, info, values, selected, labelOf, onChange, required, children }) {
  return (
    <fieldset className="sm:col-span-2">
      <legend className="mb-1.5 flex items-center text-sm font-medium text-fg">
        {legend}{required && <span className="text-danger-fg" aria-hidden="true"> *</span>}
        {info && <InfoTip label={legend}>{info}</InfoTip>}
      </legend>
      <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
        {values.map((value) => (
          <Check key={value} label={labelOf(value)} checked={selected.includes(value)} onChange={(on) => onChange(toggle(selected, value, on))} />
        ))}
      </div>
      {children}
    </fieldset>
  );
}

/** The team's own entries of one list, ticked like the fixed ones, and the button that edits them. */
function OwnChecks({ kind, options, picked, onPicked, onEdit }) {
  const { t } = useI18n();
  const own = options.filter((option) => option.kind === kind);
  return (
    <>
      {own.length > 0 && (
        <div className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 border-t border-dashed border-line pt-1 sm:grid-cols-2">
          {own.map((option) => (
            <Check key={option.id} label={<bdi>{option.name}</bdi>} checked={picked.includes(option.name)} onChange={(on) => onPicked(toggle(picked, option.name, on))} />
          ))}
        </div>
      )}
      <Button variant="secondary" size="sm" icon={Pencil} className="mt-2" onClick={onEdit}>{t(`criteriaOptions.edit.${kind}`)}</Button>
    </>
  );
}

/** "Load from Excel": the template's fields fill the form; what could not be used is listed. */
function SheetLoader({ ready, onRows }) {
  const { t } = useI18n();
  const [file, setFile] = useState(null);
  const [result, setResult] = useState(null);
  const load = useAction(async (nextFile) => {
    setFile(nextFile);
    setResult(null);
    if (!/\.xlsx$/i.test(nextFile.name)) throw new Error(t('agentSheet.excelOnly'));
    setResult(onRows(await readRows(nextFile)));
  });
  return (
    <section className="sm:col-span-2 rounded-[10px] border border-line bg-sunken/40 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-fg">{t('agentSheet.title')}</h3>
          <p className="mt-1 text-[13px] text-muted">{t('agentSheet.hint')}</p>
        </div>
        <a href="/api/templates/agent.xlsx" download className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
          <Download aria-hidden="true" size={16} />{t('agentSheet.template')}
        </a>
      </div>
      <div className="mt-3">
        {ready ? <FilePicker id="agent-sheet" accept=".xlsx" file={file} onFile={(nextFile) => load.run(nextFile)} /> : <SkeletonRows rows={1} />}
      </div>
      <div className="mt-3">
        <ErrorBox message={load.error} />
        {result && (
          <Notice tone={result.problems.length > 0 ? 'signal' : 'info'}>
            <p className="font-medium">{t('agentSheet.loaded', { count: result.filled })}</p>
            {result.problems.length > 0 && (
              <ul className="mt-1 list-disc ps-5">
                {result.problems.map((problem) => (
                  <li key={`${problem.row ?? ''}-${problem.label}`}>{t(`agentSheet.problem.${problem.problem}`, { row: problem.row, label: problem.label })}</li>
                ))}
              </ul>
            )}
          </Notice>
        )}
      </div>
    </section>
  );
}

/** A titled part of the form, with one plain sentence on what it is for. */
function Section({ title, hint, children }) {
  return (
    <section className="sm:col-span-2 mt-2 border-t border-line pt-4">
      <h3 className="text-base font-semibold text-fg">{title}</h3>
      {hint && <p className="mt-1 text-[13px] text-muted">{hint}</p>}
      <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

/** "What the agent receives": the search instructions built from these criteria, word for word. */
function PromptPreview({ payload, onClose }) {
  const { t } = useI18n();
  const [text, setText] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    post('/mandates/preview-prompt', payload).then(setText, (failure) => setError(failure.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the payload is fixed while the dialog is open
  return (
    <Dialog open onClose={onClose} title={t('criteria.previewTitle')} description={t('criteria.previewHint')} width="max-w-4xl">
      {error && <ErrorBox message={error} />}
      {text === null ? !error && <SkeletonRows rows={8} /> : (
        <pre dir="ltr" className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap rounded-[8px] bg-sunken p-4 text-[12.5px] leading-relaxed text-fg">{`${text.system}\n\n${text.prompt}`}</pre>
      )}
    </Dialog>
  );
}

/** @param {{ mode: 'create' | 'version', initial: object, onSubmit: (payload: object) => Promise<void>, onCancel: () => void }} props */
/**
 * The first limit each field breaks, or none: { field: { problem, line?, count, max } }. Lists are checked on the box's
 * own lines (so the message names the line the team sees); the ticked own entries count as lines too.
 */
function limitProblems(state, payload) {
  const problems = {};
  for (const [field, limit] of Object.entries(CRITERIA_LIMITS)) {
    if (!(field in payload)) continue; // a field this form does not send: code and name when editing, the change note when creating
    if (limit.max !== undefined) {
      const count = payload[field].trim().length;
      if (count > limit.max) problems[field] = { problem: 'tooLong', count, max: limit.max };
      continue;
    }
    const lines = state[field].split('\n');
    const longLine = lines.findIndex((line) => line.trim().length > limit.itemMax);
    if (longLine !== -1) problems[field] = { problem: 'lineTooLong', line: longLine + 1, count: lines[longLine].trim().length, max: limit.itemMax };
    else if (payload[field].length > limit.maxItems) problems[field] = { problem: 'tooManyLines', count: payload[field].length, max: limit.maxItems };
  }
  return problems;
}

// Texts this long show a running count under the field.
const COUNTER_FROM = 1000;

export function CriteriaForm({ mode, initial, onSubmit, onCancel }) {
  const { t, language } = useI18n();
  const services = useLoad('/services');
  const [state, setState] = useState(() => toState(initial));
  const submit = useAction(async () => onSubmit(toPayload(state, mode)));
  const problems = limitProblems(state, toPayload(state, mode));
  const problemFields = Object.keys(problems);
  const [triedToSave, setTriedToSave] = useState(false);
  const problemText = (name) => {
    if (!(name in problems)) return undefined;
    const { problem, ...numbers } = problems[name];
    return t(`criteria.limit.${problem}`, { ...numbers, count: numbers.count.toLocaleString(), max: numbers.max.toLocaleString() });
  };
  const save = () => {
    if (problemFields.length === 0) {
      submit.run();
      return;
    }
    setTriedToSave(true);
    document.getElementById(`criteria-${problemFields[0]}`).focus();
  };
  const set = (field) => (value) => setState((previous) => ({ ...previous, [field]: value }));
  const [previewing, setPreviewing] = useState(false);
  const [editingServices, setEditingServices] = useState(false);
  const ownOptions = useLoad('/criteria-options');
  const [editingList, setEditingList] = useState(null); // 'need' | 'sector' | null
  useEffect(() => {
    if (ownOptions.data !== null) setState((previous) => syncPicked(previous, ownOptions.data));
  }, [ownOptions.data]);
  const renamePicked = (kind) => (from, to) => {
    const { picked } = OWN_LISTS[kind];
    setState((previous) => ({ ...previous, [picked]: previous[picked].map((name) => (name === from ? to : name)) }));
  };
  const ownChecks = (kind) => (
    <OwnChecks kind={kind} options={ownOptions.data ?? []} picked={state[OWN_LISTS[kind].picked]} onPicked={set(OWN_LISTS[kind].picked)} onEdit={() => setEditingList(kind)} />
  );
  const { user } = useAuth();
  const previewPayload = () => {
    const { change_note: _note, ...payload } = toPayload(state, 'create');
    return { ...payload, code: payload.code || undefined, name: payload.name || undefined };
  };
  const counter = (name) => {
    if (!(name in CRITERIA_LIMITS) || CRITERIA_LIMITS[name].max === undefined || CRITERIA_LIMITS[name].max < COUNTER_FROM) return null;
    return t('criteria.limit.counter', { count: state[name].trim().length.toLocaleString(), max: CRITERIA_LIMITS[name].max.toLocaleString() });
  };
  const field = (name, type, { required = false, rows, help, wide = false } = {}) => {
    const hint = [help, counter(name)].filter(Boolean).join(' · ') || undefined;
    const error = problemText(name);
    const errorId = hint || error ? `criteria-${name}-hint` : undefined;
    return (
      <FieldRow field={{ name, label: t(`criteria.${name}`), required, help: hint, wide, info: t(`criteria.info.${name}`) }} inputId={`criteria-${name}`} errorId={errorId} error={error}>
        <FieldInput field={{ name, type, required, rows }} inputId={`criteria-${name}`} errorId={errorId} invalid={error !== undefined} value={state[name]} onChange={set(name)} />
      </FieldRow>
    );
  };
  return (
    <>
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save(); }}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {mode === 'create' && (
          <SheetLoader
            ready={services.data !== null && ownOptions.data !== null}
            onRows={(rows) => {
              const loaded = applyAgentSheet(state, rows, { catalogue: services.data, ownOptions: ownOptions.data });
              setState(loaded.state);
              return loaded;
            }}
          />
        )}
        {mode === 'create' && field('code', 'text', { required: true, help: t('criteria.codeHelp') })}
        {mode === 'create' && field('name', 'text', { required: true })}
        <Section title={t('criteria.section.what')} hint={t('criteria.section.whatHint')}>
          {field('target_countries', 'textarea', { required: true, rows: 2, help: t('criteria.onePerLine') })}
          <div />
          <CheckboxGroup legend={t('criteria.need_types')} info={t('criteria.info.need_types')} values={NEED_TYPES} selected={state.need_types} labelOf={(value) => t(`needType.${value}`)} onChange={set('need_types')} required>
            {ownChecks('need')}
          </CheckboxGroup>
          {field('extra_needs', 'textarea', { rows: 3, wide: true, help: t('criteria.onePerLine') })}
          {field('accept_rule', 'textarea', { required: true, rows: 4, wide: true, help: t('criteria.acceptRuleShort') })}
          {field('false_positives', 'textarea', { rows: 4, wide: true, help: t('criteria.onePerLine') })}
        </Section>
        <Section title={t('criteria.section.company')} hint={t('criteria.section.companyHint')}>
          {field('revenue_min_usd', 'number', { help: t('criteria.revenueMinHelp') })}
          {field('revenue_floor_usd', 'number', { help: t('criteria.floorHelp') })}
          {field('revenue_max_usd', 'number', { help: t('criteria.revenueMaxHelp') })}
          <div />
          {field('employees_min', 'number', { help: t('criteria.employeesMinHelp') })}
          {field('employees_max', 'number', { help: t('criteria.employeesMaxHelp') })}
          <CheckboxGroup legend={t('criteria.sectors')} info={t('criteria.info.sectors')} values={SECTORS.filter((s) => s !== 'unknown')} selected={state.sectors} labelOf={(value) => t(`sector.${value}`)} onChange={set('sectors')}>
            {ownChecks('sector')}
          </CheckboxGroup>
          {field('extra_sectors', 'textarea', { rows: 2, wide: true, help: t('criteria.onePerLine') })}
        </Section>
        <Section title={t('criteria.section.search')} hint={t('criteria.section.searchHint')}>
          {field('search_terms', 'textarea', { rows: 3, help: t('criteria.onePerLine') })}
          {field('exclusions', 'textarea', { rows: 3, help: t('criteria.exclusionsHelp') })}
        </Section>
        <Section title={t('criteria.section.instructions')} hint={t('criteria.section.instructionsHint')}>
          {field('instructions', 'textarea', { rows: 12, wide: true, help: t('criteria.instructionsShort') })}
          <div className="sm:col-span-2">
            <Button variant="secondary" icon={Eye} onClick={() => setPreviewing(true)}>{t('criteria.preview')}</Button>
          </div>
        </Section>
        <Section title={t('criteria.section.offer')}>
        {field('proposed_service', 'text', { required: true })}
        <div />
        <Loaded result={services} skeleton={<SkeletonRows rows={2} />}>
          {(catalogue) => {
            const names = new Map(catalogue.map((service) => [service.code, language === 'he' ? service.name_he : service.name_en]));
            return (
              <CheckboxGroup legend={t('criteria.service_codes')} info={t('criteria.info.service_codes')} values={catalogue.map((service) => service.code)} selected={state.service_codes}
                labelOf={(code) => `${code} · ${names.get(code)}`} onChange={set('service_codes')} />
            );
          }}
        </Loaded>
        {user.role === 'admin' && (
          <div className="sm:col-span-2">
            <Button variant="secondary" size="sm" icon={Pencil} onClick={() => setEditingServices(true)}>{t('criteria.editServices')}</Button>
          </div>
        )}
        </Section>
        {mode === 'version' && field('change_note', 'textarea', { required: true, rows: 2, wide: true, help: t('criteria.changeNoteHelp') })}
      </div>
      {triedToSave && problemFields.length > 0 && <ErrorBox message={t('criteria.limit.fixFirst', { count: problemFields.length })} />}
      {submit.error && <ErrorBox message={submit.error} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={submit.busy}>{mode === 'create' ? t('research.createMandate') : t('research.saveVersion')}</Button>
        <Button variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
    {/* Outside the form: the editors have forms of their own, and a form inside a form is not valid HTML. */}
    {editingServices && <ServicesEditor onClose={() => { setEditingServices(false); services.reload(); }} />}
    {editingList && (
      <CriteriaOptionsEditor kind={editingList} options={ownOptions.data ?? []} onChanged={ownOptions.reload} onRenamed={renamePicked(editingList)} onClose={() => setEditingList(null)} />
    )}
    {previewing && <PromptPreview payload={previewPayload()} onClose={() => setPreviewing(false)} />}
    </>
  );
}
