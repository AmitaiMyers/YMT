// Fill the new-agent form from the agent template (shared/agentSheet.js reads the file's rows). Only the fields the file
// fills are replaced; the team then checks the form and saves it. Needs and sectors are matched by their name in either
// language (or code): a fixed one is ticked, one of the team's own entries is ticked, and any other name is kept as
// "in your own words". A service must match the catalogue (code or name); one that does not is reported.

import { readAgentSheet, sheetKey } from '../../../../shared/agentSheet.js';
import { NEED_TYPES, SECTORS } from '../../../../shared/enums.js';
import { STRINGS } from '../../i18n/strings.js';

/** name or code (normalized) → code, from both languages' labels */
function codesByName(codes, prefix) {
  return new Map(codes.flatMap((code) => [code, STRINGS.he[`${prefix}.${code}`], STRINGS.en[`${prefix}.${code}`]].map((name) => [sheetKey(name), code])));
}

const NEED_BY_NAME = codesByName(NEED_TYPES, 'needType');
const SECTOR_BY_NAME = codesByName(SECTORS.filter((sector) => sector !== 'unknown'), 'sector');
const SERVICE_CODE = /^([A-Z]{2}-\d+)\b/i;

function serviceByName(catalogue) {
  return new Map(catalogue.flatMap((service) => [service.code, service.name_he, service.name_en, `${service.code} · ${service.name_he}`, `${service.code} · ${service.name_en}`]
    .map((name) => [sheetKey(name), service.code])));
}

/** Split names into fixed codes, the team's own entries, and the rest (kept as free text). */
function sortNames(names, fixedByName, ownNames) {
  const ownByKey = new Map(ownNames.map((name) => [sheetKey(name), name]));
  const sorted = { fixed: [], own: [], rest: [] };
  for (const name of names) {
    const key = sheetKey(name);
    if (fixedByName.has(key)) sorted.fixed.push(fixedByName.get(key));
    else if (ownByKey.has(key)) sorted.own.push(ownByKey.get(key));
    else sorted.rest.push(name);
  }
  return sorted;
}

const NAME_LISTS = [
  { field: 'need_types', kind: 'need', fixedByName: NEED_BY_NAME, picked: 'picked_needs', extra: 'extra_needs' },
  { field: 'sectors', kind: 'sector', fixedByName: SECTOR_BY_NAME, picked: 'picked_sectors', extra: 'extra_sectors' },
];

/**
 * @param {object} state the form's state (lists as one item per line, numbers as text)
 * @param {string[][]} rows the file's first sheet
 * @param {{ catalogue: {code: string, name_he: string, name_en: string}[], ownOptions: {kind: string, name: string}[] }} lists
 * @returns {{ state: object, filled: number, problems: {row?: number, label: string, problem: string}[] }}
 */
export function applyAgentSheet(state, rows, { catalogue, ownOptions }) {
  const { values, problems } = readAgentSheet(rows);
  const next = { ...state };
  for (const [field, value] of Object.entries(values)) {
    if (field === 'need_types' || field === 'sectors' || field === 'service_codes') continue;
    next[field] = Array.isArray(value) ? value.join('\n') : String(value);
  }
  for (const list of NAME_LISTS) {
    if (!(list.field in values)) continue;
    const own = ownOptions.filter((option) => option.kind === list.kind).map((option) => option.name);
    const sorted = sortNames(values[list.field], list.fixedByName, own);
    next[list.field] = [...new Set(sorted.fixed)];
    next[list.picked] = [...new Set(sorted.own)];
    next[list.extra] = [next[list.extra], ...sorted.rest].filter(Boolean).join('\n');
  }
  if ('service_codes' in values) {
    const byName = serviceByName(catalogue);
    const codes = [];
    for (const name of values.service_codes) {
      const code = byName.get(sheetKey(name)) ?? byName.get(sheetKey(name.match(SERVICE_CODE)?.[1] ?? ''));
      if (code === undefined) problems.push({ label: name, problem: 'unknown_service' });
      else codes.push(code);
    }
    next.service_codes = [...new Set(codes)];
  }
  return { state: next, filled: Object.keys(values).length, problems };
}
