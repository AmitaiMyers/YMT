// The agent template (docs/agent-template.xlsx, 30.11.2026): one agent per file, one field per row – column A the
// field's name, column B its value. Lists are written one item per line inside the cell (Alt+Enter). Needs, sectors and
// services are written by their names; the agent form turns names into its ticks (client/src/pages/research/CriteriaForm.jsx).
// Rows whose name is not a field and whose value is empty (titles, blank lines) are skipped; any other unknown row is
// reported, so nothing in the file is ignored silently.

/** kind: text = one value; list = one item per line; number = a whole number; names = list of names the form resolves. */
export const AGENT_SHEET_FIELDS = [
  { field: 'code', he: 'קוד', en: 'Code', kind: 'text' },
  { field: 'name', he: 'שם', en: 'Name', kind: 'text' },
  { field: 'target_countries', he: 'מדינות יעד', en: 'Target countries', kind: 'list' },
  { field: 'need_types', he: 'צרכים שמתאימים', en: 'Qualifying needs', kind: 'names' },
  { field: 'extra_needs', he: 'צרכים נוספים במילים שלכם', en: 'More needs in your own words', kind: 'list' },
  { field: 'accept_rule', he: 'מתקבל לסקירה כאשר', en: 'Accept for review when', kind: 'text' },
  { field: 'false_positives', he: 'התאמות שגויות – לא להציע', en: 'False matches – do not suggest', kind: 'list' },
  { field: 'revenue_min_usd', he: 'הכנסות מינימום (דולר)', en: 'Revenue minimum (USD)', kind: 'number' },
  { field: 'revenue_floor_usd', he: 'רצפת הכנסות (דולר)', en: 'Revenue floor (USD)', kind: 'number' },
  { field: 'revenue_max_usd', he: 'הכנסות מקסימום מועדף (דולר)', en: 'Revenue preferred maximum (USD)', kind: 'number' },
  { field: 'employees_min', he: 'עובדים מינימום', en: 'Employees minimum', kind: 'number' },
  { field: 'employees_max', he: 'עובדים מקסימום מועדף', en: 'Employees preferred maximum', kind: 'number' },
  { field: 'sectors', he: 'ענפים', en: 'Sectors', kind: 'names' },
  { field: 'extra_sectors', he: 'ענפים נוספים במילים שלכם', en: 'More sectors in your own words', kind: 'list' },
  { field: 'search_terms', he: 'מונחי חיפוש', en: 'Search terms', kind: 'list' },
  { field: 'exclusions', he: 'החרגות', en: 'Exclusions', kind: 'list' },
  { field: 'instructions', he: 'ההוראות לסוכן', en: 'Instructions to the agent', kind: 'text' },
  { field: 'proposed_service', he: 'שירות YMT מוצע', en: 'Proposed YMT service', kind: 'text' },
  { field: 'service_codes', he: 'השירותים של הסוכן', en: "The agent's services", kind: 'names' },
];

export const AGENT_SHEET_HEADER = { he: ['שדה', 'ערך', 'הסבר'], en: ['Field', 'Value', 'Explanation'] };

/** Lower case, no "*", ":" or extra spaces – so "מדינות יעד *" and "Target Countries:" both match. */
export function sheetKey(text) {
  return text.replace(/[*:]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

const FIELD_BY_KEY = new Map(AGENT_SHEET_FIELDS.flatMap((spec) => [spec.field, spec.he, spec.en].map((name) => [sheetKey(name), spec])));
const HEADER_KEYS = new Set([AGENT_SHEET_HEADER.he[0], AGENT_SHEET_HEADER.en[0]].map(sheetKey));

/** The items of a list cell: one per line, blank lines dropped. */
export function sheetLines(value) {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** "1,000,000", "$ 5000000" or "5000000.0" → 5000000; anything else is a problem. */
function sheetNumber(value) {
  const text = value.replace(/[\s,$]/g, '').replace(/\.0+$/, '');
  return /^\d+$/.test(text) ? Number(text) : null;
}

/**
 * @param {string[][]} rows the sheet's rows as text cells
 * @returns {{ values: Record<string, string | string[] | number>, problems: {row: number, label: string, problem: 'unknown_field' | 'not_a_number' | 'twice'}[] }}
 *   values holds only the fields the file fills; the row numbers are Excel's (1-based)
 */
export function readAgentSheet(rows) {
  const values = {};
  const problems = [];
  rows.forEach((cells, index) => {
    const label = (cells[0] ?? '').trim();
    const value = (cells[1] ?? '').trim();
    const row = index + 1;
    if (label === '' || HEADER_KEYS.has(sheetKey(label))) return;
    const spec = FIELD_BY_KEY.get(sheetKey(label));
    if (spec === undefined) {
      if (value !== '') problems.push({ row, label, problem: 'unknown_field' });
      return;
    }
    if (value === '') return;
    if (spec.field in values) {
      problems.push({ row, label, problem: 'twice' });
      return;
    }
    if (spec.kind === 'number') {
      const number = sheetNumber(value);
      if (number === null) problems.push({ row, label, problem: 'not_a_number' });
      else values[spec.field] = number;
      return;
    }
    values[spec.field] = spec.kind === 'text' ? value : sheetLines(value);
  });
  return { values, problems };
}
