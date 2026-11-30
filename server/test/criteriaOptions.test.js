// The team's own needs and sectors for the agent form: added, renamed and removed by any staff member, no duplicates.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createUser } from '../src/auth.js';

let server;
let baseUrl;
let dir;
let cookie;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'ymt-options-'));
  const dbPath = path.join(dir, 'ymt.db');
  const db = openDatabase(dbPath);
  createUser(db, { username: 'shir', display_name: 'Shir', password: 'correct-horse', role: 'member' });
  server = createApp(db, { dbPath, hostingLocation: 'test' }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  const login = await fetch(`${baseUrl}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'shir', password: 'correct-horse' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});

after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true });
});

const call = (method, url, body) => fetch(`${baseUrl}${url}`, {
  method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (response) => ({ status: response.status, body: await response.json() }));

test('a member adds, renames and removes the team\'s own needs and sectors', async () => {
  const need = await call('POST', '/criteria-options', { kind: 'need', name: 'Hospital partners' });
  assert.equal(need.status, 201, JSON.stringify(need.body));
  assert.equal((await call('POST', '/criteria-options', { kind: 'sector', name: 'Hospital partners' })).status, 201); // same name, other list
  assert.equal((await call('POST', '/criteria-options', { kind: 'need', name: 'hospital PARTNERS' })).status, 400); // no duplicates
  assert.equal((await call('POST', '/criteria-options', { kind: 'colour', name: 'Blue' })).status, 400);

  const renamed = await call('PATCH', `/criteria-options/${need.body.id}`, { name: 'Hospital distributors' });
  assert.equal(renamed.body.name, 'Hospital distributors');
  assert.deepEqual((await call('GET', '/criteria-options')).body.map((option) => `${option.kind}:${option.name}`), ['need:Hospital distributors', 'sector:Hospital partners']);

  assert.equal((await call('DELETE', `/criteria-options/${need.body.id}`)).status, 200);
  assert.equal((await call('DELETE', `/criteria-options/${need.body.id}`)).status, 404);
  assert.equal((await call('GET', '/criteria-options')).body.length, 1);
});
