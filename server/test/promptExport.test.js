// The agent's whole prompt as a Markdown file (08.12.2026): who may export it, and that it holds the settings, each step's
// exact prompt and answer format, and the skip list once at the end.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, insert } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createUser } from '../src/auth.js';
import { loadMandate } from '../src/research/mandates.js';
import { discoverRequest } from '../src/research/tasks.js';

let server;
let baseUrl;
let db;
const ids = {};
const cookies = {};

before(async () => {
  db = openDatabase(':memory:');
  ids.tom = createUser(db, { username: 'tom', display_name: 'Tom', password: 'correct-horse', role: 'admin' });
  ids.shir = createUser(db, { username: 'shir', display_name: 'Shir', password: 'correct-horse', role: 'member' });
  ids.omer = createUser(db, { username: 'omer', display_name: 'Omer', password: 'correct-horse', role: 'member' });
  server = createApp(db, { dbPath: ':memory:', hostingLocation: 'test' }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  for (const user of ['tom', 'shir', 'omer']) {
    const response = await fetch(`${baseUrl}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: user, password: 'correct-horse' }) });
    cookies[user] = response.headers.get('set-cookie').split(';')[0];
  }
  insert(db, 'companies', { name: 'Known Co', industry: 'x', country: 'Israel', website: 'https://known.example' });
});

after(() => {
  server.closeAllConnections();
  server.close();
});

async function call(user, method, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Cookie: cookies[user] }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

const download = (user, id) => fetch(`${baseUrl}/mandates/${id}/prompt.md`, { headers: { Cookie: cookies[user] } });

test('the owner or an admin exports the agent\'s whole prompt as Markdown, word for word as a run sends it', async () => {
  const sh2 = db.prepare("SELECT id FROM mandates WHERE code = 'SH2'").get().id;
  assert.equal((await call('tom', 'PATCH', `/mandates/${sh2}`, { owner_id: ids.shir })).status, 200);
  assert.equal((await call('shir', 'POST', '/blocked-companies', { name: 'Blocked Co', website: 'https://blocked.example', reason: 'Asked not to be contacted' })).status, 201);
  // Instructions with a code fence of their own must not break the file's blocks.
  const current = (await call('shir', 'GET', `/mandates/${sh2}`)).data.version;
  const instructions = 'Prefer companies whose post says:\n```\nWe are looking for a distributor in Japan\n```';
  const version = await call('shir', 'POST', `/mandates/${sh2}/versions`, {
    ...Object.fromEntries(['target_countries', 'need_types', 'accept_rule', 'false_positives', 'search_terms', 'exclusions', 'proposed_service']
      .map((field) => [field, current[field]])),
    instructions, change_note: 'Quote the distributor wording',
  });
  assert.equal(version.status, 201, version.data.error);

  assert.equal((await download('omer', sh2)).status, 403);
  const response = await download('shir', sh2);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename=agent-SH2-prompt.md');
  assert.equal((await download('tom', sh2)).status, 200);
  const md = await response.text();

  assert.ok(md.startsWith('# Agent SH2 · '));
  assert.match(md, /^\| Owner \| Shir \|$/m);
  assert.match(md, /^\| Companies per run \| 10 \(a run asks for 10–20\) \|$/m);
  assert.match(md, /^\| Change note \| Quote the distributor wording \|$/m);
  assert.match(md, /^\| Step 1 – Search for companies \| discover \| claude · claude-sonnet-5-5 \|$/m);

  // The sections, in the order a run uses them.
  const headings = ['## Settings', '## How a run works', '## Criteria (as saved)', '## Step 1 – Search for companies', '### Round 1 – the web',
    '### Round 2 – LinkedIn', '### Round 3 – the web', '### Instead of the rounds: checking a watch list',
    '### Answer format: submit_candidates', '## Step 2 – Classify a company', '### Answer format: submit_classification',
    '## Step 3 – Judge against the criteria', '### Answer format: submit_judgement', '## Step 4 – Find decision makers',
    '### Answer format: submit_contacts', '## Companies the search skips (2)'];
  const positions = headings.map((heading) => md.indexOf(`\n${heading}\n`));
  assert.ok(positions.every((position) => position > 0), `missing: ${headings.filter((heading, index) => positions[index] < 0).join(', ')}`);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);

  // Round 1 is the exact prompt a run sends, the skip list replaced by a pointer to the end of the file.
  const [, today, publishedAfter] = /Today is (\d{4}-\d{2}-\d{2})\. Only use sources published on or after (\d{4}-\d{2}-\d{2})\./.exec(md);
  const mandate = loadMandate(db, sh2);
  const pointer = '{the 2 companies listed under "Companies the search skips" at the end of this file}';
  const round1 = discoverRequest({ mandate, version: mandate.version, batchSize: 10, publishedAfter, today, round: 1, knownCompanies: [pointer] });
  assert.ok(md.includes(`\`\`\`\`text\n${round1.prompt}\n\`\`\`\``), 'round 1 word for word, in a fence its instructions cannot close');
  assert.ok(round1.prompt.includes(instructions));
  assert.ok(md.includes(`Skip these companies, which YMT already has: ${pointer}.`));
  assert.ok(md.includes('Skip these companies, which YMT already has or this run already checked: {the 2 companies listed under "Companies the search skips" at the end of this file, and every company this run already checked}.'));
  assert.ok(md.includes('This search round is on LinkedIn: put site:linkedin.com in every search'));
  assert.ok(md.includes('- {listed company 20} ({its website})'));

  // The later steps with placeholders for the company, and every answer format as JSON.
  assert.ok(md.includes('Classify the company "{company name}" ({company website}).'));
  assert.ok(md.includes('Evidence ({source date}, {source link}): "{quoted sentence from the source}"'));
  assert.ok(md.includes('Company: {company name} ({company website}).'));
  for (const tool of ['submit_candidates', 'submit_classification', 'submit_judgement', 'submit_contacts']) assert.ok(md.includes(`"name": "${tool}"`), tool);

  // The skip list once, at the end: the CRM's companies, then the "Don't suggest" list.
  assert.ok(md.endsWith('```text\nKnown Co (known.example)\nBlocked Co (blocked.example)\n```\n'));
  assert.equal(md.split('Known Co (known.example)').length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'mandate.prompt_exported'").get().n, 2);
});
