// Agent criteria limits (shared/criteriaLimits.js, widened 08.12.2026): a search term may be a full phrase and a change
// note a paragraph; past the limit the server still refuses, naming the field.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createUser } from '../src/auth.js';
import { CRITERIA_LIMITS } from '../../shared/criteriaLimits.js';

let server;
let baseUrl;
let dir;
let cookie;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'ymt-limits-'));
  const dbPath = path.join(dir, 'ymt.db');
  const db = openDatabase(dbPath);
  createUser(db, { username: 'tom', display_name: 'Tom', password: 'correct-horse', role: 'admin' });
  server = createApp(db, { dbPath, hostingLocation: 'test' }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const login = await fetch(`${baseUrl}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'tom', password: 'correct-horse' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});

after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true });
});

const call = (method, url, body) => fetch(`${baseUrl}${url}`, {
  method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body),
}).then(async (response) => ({ status: response.status, body: await response.json() }));

const criteria = (over = {}) => ({
  target_countries: ['India'], need_types: ['market_entry_distribution'], accept_rule: 'A dated public source names the plan.',
  false_positives: [], search_terms: [], exclusions: [], proposed_service: 'Market entry', ...over,
});

test('long search terms, rules and change notes fit; past the limit the field is named', async () => {
  const phrase = 'א'.repeat(CRITERIA_LIMITS.search_terms.itemMax);
  const created = await call('POST', '/mandates', { code: 'LT1', name: 'Limits', ...criteria({ search_terms: [phrase], accept_rule: 'ב'.repeat(CRITERIA_LIMITS.accept_rule.max) }) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;

  const version = await call('POST', `/mandates/${id}/versions`, { ...criteria(), change_note: 'ג'.repeat(CRITERIA_LIMITS.change_note.max) });
  assert.equal(version.status, 201, JSON.stringify(version.body));

  const tooLong = await call('POST', `/mandates/${id}/versions`, { ...criteria({ search_terms: ['short', `${phrase}!`] }), change_note: 'Too long' });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.body.error, /^search_terms\[1\] must be at most 300 characters$/);
});
