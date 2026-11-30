// Plain columns for a company file (30.11.2026, Tomer's request 7): the stage, the close reason, the touch dates and the
// contact – in Hebrew or English – turned into the card columns of shared/cardColumns.js. Used by the import dialog
// before upload, so a row with a value it cannot read is left out with a reason naming the company, and the rest go in.

import { CONTACTS_COLUMN, MESSAGES_COLUMN } from './cardColumns.js';

// header (lower case, trimmed) → field
const HEADERS = {
  stage: ['stage', 'status', 'שלב', 'סטטוס'],
  close_reason: ['close reason', 'סיבת סגירה'],
  touch1: ['touch 1', 'פנייה 1'],
  touch2: ['touch 2', 'פנייה 2'],
  touch3: ['touch 3', 'פנייה 3'],
  channel: ['touch channel', 'channel', 'ערוץ', 'ערוץ פנייה'],
  contact_name: ['contact name', 'contact', 'איש קשר', 'שם איש קשר'],
  contact_title: ['contact title', 'title', 'role', 'תפקיד'],
  contact_email: ['contact email', 'email', 'מייל', 'אימייל', 'דוא"ל'],
  contact_phone: ['contact phone', 'phone', 'טלפון'],
  contact_linkedin: ['contact linkedin', 'linkedin', 'לינקדאין', 'לינקדין'],
  next_step: ['צעד הבא'],
  next_step_date: ['תאריך צעד הבא'],
};

// value (lower case) → card progress; the first word list is English, the second Hebrew.
const STAGES = [
  [['review', 'to review', 'new'], ['לסקירה', 'חדש'], { status: 'needs_review' }],
  [['approved', 'not started', 'contact found'], ['אושרו', 'אושר', 'טרם נשלחה פנייה', 'נמצא איש קשר'], { status: 'accepted', dealStage: 'research' }],
  [['first message', 'waiting', 'waiting for reply', 'sent', 'email sent', 'linkedin sent', 'reminder sent'],
    ['הודעה ראשונה', 'ממתינים לתשובה', 'נשלחה פנייה', 'נשלח מייל', 'נשלחה תזכורת'], { status: 'accepted', dealStage: 'outreach' }],
  [['replied', 'call'], ['ענו', 'שיחה'], { status: 'accepted', dealStage: 'call' }],
  [['meeting'], ['פגישה'], { status: 'accepted', dealStage: 'meeting' }],
  [['quote', 'proposal', 'contract sent'], ['הצעת מחיר', 'נשלח חוזה'], { status: 'accepted', dealStage: 'proposal' }],
  [['won', 'client', 'became a client'], ['לקוח', 'הפך ללקוח', 'נסגר בהצלחה'], { status: 'accepted', dealStatus: 'won' }],
  [['lost', 'closed', 'not interested', 'no answer'], ['נסגרו', 'נסגר', 'נסגר בלי עסקה', 'לא מעוניינים', 'אין מענה'], { status: 'accepted', dealStatus: 'lost' }],
  [['rejected', 'not relevant'], ['נפסל', 'נפסלו', 'לא רלוונטי'], { status: 'rejected' }],
];
const CLOSE_REASONS = [
  [['no answer', 'no response'], ['אין מענה', 'לא ענו'], 'no_answer'],
  [['not interested'], ['לא מעוניינים', 'לא מעוניין'], 'not_interested'],
  [['not relevant'], ['לא רלוונטי'], 'not_relevant'],
  [['other'], ['אחר', 'סיבה אחרת'], 'other'],
];
const CHANNELS = [[['email', 'mail'], ['מייל', 'אימייל'], 'email'], [['linkedin'], ['לינקדאין', 'לינקדין'], 'linkedin']];
// A stage that says why it closed sets the reason when the file has no "Close reason" column.
const REASON_FROM_STAGE = { 'not interested': 'not_interested', 'no answer': 'no_answer', 'לא מעוניינים': 'not_interested', 'אין מענה': 'no_answer' };

const clean = (value) => String(value ?? '').trim();
const key = (value) => clean(value).toLowerCase();

function lookup(table, value) {
  const wanted = key(value);
  const row = table.find(([english, hebrew]) => english.includes(wanted) || hebrew.includes(wanted));
  return row ? row[2] : undefined;
}

/** A date as YYYY-MM-DD from "2026-09-14", "14/09/2026", "14.9.2026" or "14-9-26"; null when empty; undefined when unreadable. */
export function readDate(value) {
  const text = clean(value);
  if (text === '') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const match = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (!match) return undefined;
  const [, day, month, year] = match;
  const fullYear = year.length === 2 ? `20${year}` : year;
  const iso = `${fullYear}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}

/** Which plain columns a header row has: { field: column index }. */
export function simpleColumnsOf(header) {
  const found = {};
  header.forEach((title, index) => {
    const wanted = key(title);
    for (const [field, names] of Object.entries(HEADERS)) {
      if (!(field in found) && names.includes(wanted)) found[field] = index;
    }
  });
  return found;
}

/**
 * The card columns one row's plain columns stand for.
 * @returns {{ cardData: Record<string, string>, problem: null | { code: string, value?: string } }}
 */
export function simpleCardData(columns, row) {
  const cell = (field) => (field in columns ? clean(row[columns[field]]) : '');
  const cardData = {};
  const stageText = cell('stage');
  const stage = stageText === '' ? undefined : lookup(STAGES, stageText);
  if (stageText !== '' && stage === undefined) return { cardData, problem: { code: 'stage', value: stageText } };
  const reasonText = cell('close_reason');
  const reason = reasonText === '' ? REASON_FROM_STAGE[key(stageText)] : lookup(CLOSE_REASONS, reasonText);
  if (reasonText !== '' && reason === undefined) return { cardData, problem: { code: 'close_reason', value: reasonText } };
  if (stage) {
    cardData['Card status'] = stage.status;
    if (stage.dealStage) cardData['Deal stage'] = stage.dealStage;
    if (stage.dealStatus) cardData['Deal status'] = stage.dealStatus;
    if (stage.status === 'rejected') cardData['Decision reason'] = 'other';
    if (stage.dealStatus === 'lost' && reason) cardData['Close reason'] = reason;
  }

  const name = cell('contact_name');
  if (name !== '') {
    const contact = {
      full_name: name, job_title: cell('contact_title') || null, department: 'other', email: cell('contact_email') || null,
      phone: cell('contact_phone') || null, preferred_language: /[֐-׿]/.test(name) ? 'he' : 'en',
      linkedin_url: cell('contact_linkedin') ? (cell('contact_linkedin').startsWith('http') ? cell('contact_linkedin') : `https://${cell('contact_linkedin')}`) : null,
    };
    cardData[CONTACTS_COLUMN] = JSON.stringify([contact]);
  }

  const dates = [];
  for (const field of ['touch1', 'touch2', 'touch3']) {
    const date = readDate(cell(field));
    if (date === undefined) return { cardData, problem: { code: 'date', value: cell(field) } };
    if (date !== null) dates.push(date);
  }
  if (dates.length > 0) {
    const channel = lookup(CHANNELS, cell('channel') || (cell('contact_email') ? 'email' : 'linkedin'));
    if (channel === undefined) return { cardData, problem: { code: 'channel', value: cell('channel') } };
    if (name === '') return { cardData, problem: { code: 'touch_without_contact' } };
    cardData[MESSAGES_COLUMN] = JSON.stringify(dates.sort().map((date, index) => ({
      kind: index === 0 ? 'first_approach' : 'approach_followup', channel, sent_at: `${date}T06:00:00Z`, contact_name: name,
    })));
  }

  if (cell('next_step') !== '') cardData['Next step'] = cell('next_step');
  const nextDate = readDate(cell('next_step_date'));
  if (nextDate === undefined) return { cardData, problem: { code: 'date', value: cell('next_step_date') } };
  if (nextDate !== null) cardData['Next step date'] = nextDate;
  return { cardData, problem: null };
}

/** A ready-to-fill example file (Hebrew headers) for the import dialog's "Download template". */
export const TEMPLATE_ROWS = [
  ['חברה', 'אתר', 'מדינה', 'הערות', 'שלב', 'סיבת סגירה', 'איש קשר', 'תפקיד', 'מייל', 'טלפון', 'לינקדאין', 'פנייה 1', 'פנייה 2', 'פנייה 3', 'ערוץ', 'צעד הבא', 'תאריך צעד הבא'],
  ['דוגמה בע"מ', 'https://example.co.il', 'Israel', 'הערה חופשית', 'ממתינים לתשובה', '', 'ישראל ישראלי', 'מנכ"ל', 'israel@example.co.il', '', '', '14/09/2026', '24/09/2026', '', 'מייל', 'תזכורת', '05/10/2026'],
];
