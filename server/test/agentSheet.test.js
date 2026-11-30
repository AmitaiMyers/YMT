// Reading the agent template (shared/agentSheet.js): Hebrew or English field names, lists one per line, numbers
// written the Excel way, and every row that could not be used reported.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAgentSheet } from '../../shared/agentSheet.js';

test('the agent template is read field by field, with every unusable row reported', () => {
  const { values, problems } = readAgentSheet([
    ['שדה', 'ערך', 'הסבר'],
    ['מה הסוכן מחפש', '', ''], // a title row
    ['קוד *', 'SH4', ''],
    ['Target countries:', 'India\n Japan \n\n', ''],
    ['צרכים שמתאימים', 'כניסה לשוק, הפצה או שותפות מסחרית\nשותף הפצה לבתי חולים'],
    ['הכנסות מינימום (דולר)', '$ 5,000,000'],
    ['עובדים מינימום', 'fifty'],
    ['revenue_max_usd', '50000000.0'],
    ['קוד', 'SH5'],
    ['Colour', 'blue'],
    ['ענפים', ''],
  ]);
  assert.deepEqual(values, {
    code: 'SH4', target_countries: ['India', 'Japan'], need_types: ['כניסה לשוק, הפצה או שותפות מסחרית', 'שותף הפצה לבתי חולים'],
    revenue_min_usd: 5000000, revenue_max_usd: 50000000,
  });
  assert.deepEqual(problems, [
    { row: 7, label: 'עובדים מינימום', problem: 'not_a_number' },
    { row: 9, label: 'קוד', problem: 'twice' },
    { row: 10, label: 'Colour', problem: 'unknown_field' },
  ]);
});
