// Research (Release 1): mandates, runs, the review queue, calibration, metrics and AI settings.
// Owners see and decide only their own cards; admins see everything and the manual-assignment queue.

import { Router } from 'express';
import { parseBody, parseId, parseOptionalEnum } from '../validate.js';
import { insert, update, findById, transaction, audit, nowIso, getSettings, getNumericSetting } from '../db.js';
import { badRequest, forbidden, conflict, notFound, HttpError } from '../http.js';
import { requireAdmin } from '../auth.js';
import {
  NEED_TYPES, SECTORS, RELATIONSHIP_ROLES, REVIEW_DECISIONS, REJECT_REASONS, MANDATE_STATUSES, MANDATE_SCHEDULES,
  ISRAEL_CONNECTIONS, EXAMPLE_LABELS, AI_PROVIDERS, AI_TASKS, MIN_RUN_BATCH, MAX_RUN_BATCH, REVIEWABLE_STATUSES, DEAL_MODELS, DEPARTMENTS, LANGUAGES,
  TRIGGER_KINDS, ORIGINATOR_KINDS, PROPOSAL_DISMISS_REASONS, PREFERRED_CHANNELS, SERVICE_STATUSES, SERVICE_LINES, LIVE_TRIGGER_KINDS, CLOSE_REASONS, NEEDS_YOU_ACTIONS,
} from '../constants.js';
import { loadMandate, findVersion, createMandate, createVersion, parseVersion, CRITERIA_FIELDS } from '../research/mandates.js';
import { findExistingCompany, normalizeUrl, normalizeName, employeeBand, revenueBand } from '../research/classification.js';
import { budgetStatus } from '../ai/service.js';
import { requeueWaiting } from '../research/worker.js';
import { queueContactSearch, skippedCompanies, isoDay, publishedAfterFor } from '../research/runner.js';
import { agentPromptMarkdown } from '../research/promptExport.js';
import { scoreOpportunity, servicesMap } from '../research/scoring.js';
import { loadServices } from '../research/catalogue.js';
import { replaceExclusions, MAX_EXCLUSION_ROWS } from '../research/exclusions.js';
import { recordInteraction } from '../timeline.js';
import { isAdmin, assertCanSee } from '../research/access.js';
import { outreachPanel } from '../outreach.js';
import { journeyFor } from '../research/journey.js';
import { discoverRequest } from '../research/tasks.js';
import { openDeal, openDefaultDeal } from '../research/deals.js';
import { NOT_BLOCKED_SQL, findBlock, blockCompany } from '../research/blocked.js';
import { CRITERIA_LIMITS } from '../../../shared/criteriaLimits.js';

const MANDATE_FIELDS_SPEC = {
  name: { type: 'string', ...CRITERIA_LIMITS.name },
  owner_id: { type: 'id' },
  status: { type: 'string', enum: MANDATE_STATUSES },
  schedule: { type: 'string', enum: MANDATE_SCHEDULES },
  schedule_weekday: { type: 'int', min: 0, max: 6 },
  default_batch: { type: 'int', min: MIN_RUN_BATCH, max: MAX_RUN_BATCH },
  freshness_days: { type: 'int', min: 7, max: 1095 },
  weekly_watch_list_id: { type: 'id' },
  default_workflow_id: { type: 'id' },
  default_deal_model: { type: 'string', enum: DEAL_MODELS },
};

const CRITERIA_SPEC = {
  target_countries: { type: 'list', required: true, minItems: 1, ...CRITERIA_LIMITS.target_countries },
  need_types: { type: 'list', enum: NEED_TYPES }, // or only the team's own needs (extra_needs); one of the two is required
  accept_rule: { type: 'text', required: true, ...CRITERIA_LIMITS.accept_rule },
  false_positives: { type: 'list', ...CRITERIA_LIMITS.false_positives },
  employees_min: { type: 'int', min: 0 },
  employees_max: { type: 'int', min: 0 },
  revenue_min_usd: { type: 'int', min: 0 },
  revenue_max_usd: { type: 'int', min: 0 },
  sectors: { type: 'list', enum: SECTORS },
  search_terms: { type: 'list', ...CRITERIA_LIMITS.search_terms },
  exclusions: { type: 'list', ...CRITERIA_LIMITS.exclusions },
  proposed_service: { type: 'string', required: true, ...CRITERIA_LIMITS.proposed_service },
  revenue_floor_usd: { type: 'int', min: 0 },
  service_codes: { type: 'list', maxItems: 60 },
  extra_needs: { type: 'list', ...CRITERIA_LIMITS.extra_needs },
  extra_sectors: { type: 'list', ...CRITERIA_LIMITS.extra_sectors },
  instructions: { type: 'text', ...CRITERIA_LIMITS.instructions },
};

const PREVIEW_FRESHNESS_DAYS = 365;
const PREVIEW_KNOWN_SHOWN = 15; // the preview names a few of the companies the search skips, then how many more
const CREATE_MANDATE_SPEC = {
  code: { type: 'string', required: true, ...CRITERIA_LIMITS.code }, ...MANDATE_FIELDS_SPEC, name: { type: 'string', required: true, ...CRITERIA_LIMITS.name }, ...CRITERIA_SPEC,
};
const VERSION_SPEC = { ...CRITERIA_SPEC, change_note: { type: 'text', required: true, ...CRITERIA_LIMITS.change_note } };
// The board's "Run agent on N companies": one research run per card, queued one after the other.
// For the outreach report: what counts as a yes or a no from a company.
const POSITIVE_REPLIES = ['interested', 'question', 'referral'];
const NEGATIVE_REPLIES = ['not_interested', 'opt_out'];
const TALKED_STAGES = ['call', 'meeting', 'proposal', 'contract'];
// Steps a person can set by hand on the card, and the deal stage each one means (first one the workflow has).
const MANUAL_STAGES = ['review', 'approved', 'meeting', 'quote', 'won', 'rejected', 'deferred'];
const MANUAL_DEAL_STAGES = { approved: ['research'], meeting: ['meeting', 'call'], quote: ['proposal', 'contract'], won: ['contract', 'proposal'] };
const STAGE_SPEC = { stage: { type: 'string', required: true, enum: MANUAL_STAGES }, note: { type: 'text', max: 1000 } };
const CLOSE_SPEC = {
  outcome: { type: 'string', required: true, enum: ['won', 'lost'] },
  reason: { type: 'string', enum: CLOSE_REASONS },
  note: { type: 'text', max: 1000 },
  dont_suggest: { type: 'bool' },
};
const BATCH_RESEARCH_SPEC = { opportunity_ids: { type: 'list', required: true, minItems: 1, maxItems: 100 } };
const RUN_SPEC = { batch_size: { type: 'int', required: true, min: MIN_RUN_BATCH, max: MAX_RUN_BATCH }, watch_list_id: { type: 'id' } };
const DECISION_SPEC = {
  decision: { type: 'string', required: true, enum: REVIEW_DECISIONS },
  reason: { type: 'string', enum: REJECT_REASONS },
  note: { type: 'text', max: 1000 },
  defer_until: { type: 'date' },
};
// Decision 9: a deferred card comes back after 90 days by default (the owner can choose another date).
const DEFER_DEFAULT_DAYS = 90;
// Decision 21: Accept opens the deal itself. Mandates without defaults use the first active workflow and a retainer.
const TRIGGER_CHECK_SPEC = { live: { type: 'bool', required: true } };
const DISMISS_SPEC = { reason: { type: 'string', enum: PROPOSAL_DISMISS_REASONS } };
const SERVICE_EDIT_SPEC = {
  status: { type: 'string', enum: SERVICE_STATUSES }, name_he: { type: 'string', max: 200 }, name_en: { type: 'string', max: 200 },
};
const NEW_SERVICE_SPEC = {
  line: { type: 'string', required: true, enum: SERVICE_LINES }, name_he: { type: 'string', required: true, max: 200 },
  name_en: { type: 'string', required: true, max: 200 }, status: { type: 'string', required: true, enum: SERVICE_STATUSES },
};
const EXCLUSION_FIELDS = { name: 200, website: 300, registry_number: 40, note: 300 };

/** One imported row of the SHEPHA list, checked explicitly so the error names the row. */
function exclusionRow(raw, index) {
  if (typeof raw !== 'object' || raw === null) throw badRequest(`Row ${index + 1}: must be an object`);
  const row = {};
  for (const [field, max] of Object.entries(EXCLUSION_FIELDS)) {
    const value = raw[field];
    if (value !== undefined && value !== null && typeof value !== 'string') throw badRequest(`Row ${index + 1}: ${field} must be text`);
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed.length > max) throw badRequest(`Row ${index + 1}: ${field} is longer than ${max} characters`);
    row[field] = trimmed === '' ? null : trimmed;
  }
  if (row.name === null) throw badRequest(`Row ${index + 1}: name is required`);
  return row;
}
const ASSIGN_SPEC = { owner_id: { type: 'id', required: true }, mandate_id: { type: 'id' } };
const EXAMPLE_SPEC = { opportunity_id: { type: 'id', required: true }, label: { type: 'string', required: true, enum: EXAMPLE_LABELS }, note: { type: 'text', max: 500 } };
const CALIBRATION_SPEC = { from_version_id: { type: 'id', required: true }, to_version_id: { type: 'id', required: true } };
const CALIBRATION_NOTE_SPEC = { owner_note: { type: 'text', required: true, max: 1000 } };
const STAFF_OPPORTUNITY_SPEC = {
  company_id: { type: 'id' },
  company_name: { type: 'string', max: 200 },
  website: { type: 'url' },
  israel_connection: { type: 'string', enum: ISRAEL_CONNECTIONS },
  mandate_id: { type: 'id' },
  relationship_role: { type: 'string', required: true, enum: RELATIONSHIP_ROLES },
  target_country: { type: 'string', required: true, max: 100 },
  need_type: { type: 'string', required: true, enum: NEED_TYPES },
  business_need: { type: 'text', required: true, max: 500 },
  evidence_url: { type: 'url', required: true },
  evidence_date: { type: 'date', required: true },
  evidence_quote: { type: 'text', required: true, max: 1000 },
  trigger_kind: { type: 'string', enum: TRIGGER_KINDS },
  service_code: { type: 'string', max: 10 },
  originator_kind: { type: 'string', enum: ORIGINATOR_KINDS },
  originator_name: { type: 'string', max: 120 },
};
const MERGE_SPEC = { into_company_id: { type: 'id', required: true } };
const OPEN_DEAL_SPEC = {
  title: { type: 'string', required: true, max: 200 },
  workflow_id: { type: 'id', required: true },
  deal_model: { type: 'string', required: true, enum: DEAL_MODELS },
  expected_value_usd: { type: 'int', min: 0 },
};
const CONFIRM_CONTACT_SPEC = {
  department: { type: 'string', required: true, enum: DEPARTMENTS },
  preferred_language: { type: 'string', required: true, enum: LANGUAGES },
  preferred_channel: { type: 'string', enum: PREFERRED_CHANNELS },
};
const AI_SETTINGS_SPEC = {
  ai_monthly_cap_usd: { type: 'int', min: 1, max: 1000 },
  ...Object.fromEntries(AI_TASKS.flatMap((task) => [
    [`${task}_provider`, { type: 'string', enum: AI_PROVIDERS.filter((p) => p !== 'fake') }],
    [`${task}_model`, { type: 'string', max: 80 }],
  ])),
};
const PRICE_SPEC = {
  input: { type: 'number', required: true, min: 0, max: 1000 },
  output: { type: 'number', required: true, min: 0, max: 1000 },
  cache_read: { type: 'number', required: true, min: 0, max: 1000 },
  search: { type: 'number', required: true, min: 0, max: 10 },
};

const STATUS_FOR_DECISION = { accept: 'accepted', verify: 'verify', defer: 'deferred', reject: 'rejected' };
const DECIDABLE_STATUSES = ['draft', 'needs_review', 'verify', 'deferred'];
const VIEWS = {
  queue: ['draft', 'needs_review'],
  manual: ['manual_assignment'],
  verify: ['verify'],      // Tomer's request 16: "to verify" and "keep in touch, later" are two tabs
  deferred: ['deferred'],
  accepted: ['accepted'],
  rejected: ['rejected'],
};
const MANDATE_CODE_RE = /^[A-Z0-9]{2,12}$/;
const CARD_JSON_FIELDS = ['flags', 'unknowns'];
const VERIFY_TASK_DAYS = 7;

// ------------------------------------------------------------------ helpers

function assertMandateManager(user, mandate) {
  if (!isAdmin(user) && mandate.owner_id !== user.id) throw forbidden('Only the mandate owner or an admin can do this');
}

function assertActiveUser(db, userId) {
  const user = db.prepare('SELECT id FROM users WHERE id = ? AND active = 1').get(userId);
  if (!user) throw badRequest(`User #${userId} does not exist or is inactive`);
}

/** A watch list used for runs must exist and contain companies. */
function assertUsableWatchList(db, listId) {
  findById(db, 'watch_lists', listId);
  if (!db.prepare('SELECT 1 FROM watch_list_entries WHERE list_id = ? LIMIT 1').get(listId)) throw badRequest('This watch list has no companies yet');
}

function assertRanges(criteria) {
  if (criteria.employees_min !== null && criteria.employees_max !== null && criteria.employees_min > criteria.employees_max) {
    throw badRequest('employees_min must not be above employees_max');
  }
  if (criteria.revenue_min_usd !== null && criteria.revenue_max_usd !== null && criteria.revenue_min_usd > criteria.revenue_max_usd) {
    throw badRequest('revenue_min_usd must not be above revenue_max_usd');
  }
}

/** Criteria with empty optional lists as [] (parseBody returns null for absent fields). */
function criteriaFrom(values) {
  const criteria = Object.fromEntries(CRITERIA_FIELDS.map((field) => [field, values[field]]));
  for (const field of ['need_types', 'false_positives', 'sectors', 'search_terms', 'exclusions', 'service_codes', 'extra_needs', 'extra_sectors']) criteria[field] = criteria[field] ?? [];
  criteria.instructions = criteria.instructions ?? '';
  if (criteria.need_types.length === 0 && criteria.extra_needs.length === 0) throw badRequest('Choose at least one need, or write your own');
  assertRanges(criteria);
  return criteria;
}

function parseCard(row) {
  const card = { ...row };
  for (const field of CARD_JSON_FIELDS) card[field] = JSON.parse(row[field]);
  return card;
}

function withBands(company) {
  return {
    ...company,
    customer_types: JSON.parse(company.customer_types),
    customer_markets: JSON.parse(company.customer_markets),
    employee_band: employeeBand(company.employees_min, company.employees_max),
    revenue_band: revenueBand(company.revenue_usd_min, company.revenue_usd_max),
  };
}

function dateRange(query) {
  const to = query.to ?? new Date().toISOString().slice(0, 10);
  const from = query.from ?? new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  for (const [name, value] of [['from', from], ['to', to]]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw badRequest(`${name} must be a date in YYYY-MM-DD format`);
  }
  if (from > to) throw badRequest('from must not be after to');
  return { from, to, fromIso: `${from}T00:00:00.000Z`, toIso: `${to}T23:59:59.999Z` };
}

const CARD_LIST_SQL = `
  SELECT o.id, o.status, o.verdict, o.flags, o.unknowns, o.evidence_date, o.target_country, o.need_type, o.business_need,
    o.relationship_role, o.created_at, o.decided_at, o.decision_reason, o.owner_id, o.mandate_id,
    c.id AS company_id, c.name AS company_name, c.sector, c.industry, c.israel_connection, c.employees_min, c.employees_max,
    c.revenue_usd_min, c.revenue_usd_max, m.code AS mandate_code, u.display_name AS owner_name
  FROM opportunities o
  JOIN companies c ON c.id = o.company_id
  LEFT JOIN mandates m ON m.id = o.mandate_id
  LEFT JOIN users u ON u.id = o.owner_id`;

// ------------------------------------------------------------------ routes

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ ai: ReturnType<typeof import('../ai/service.js').createAiService> }} deps
 */
export function researchRoutes(db, { ai }) {
  /** Every AI task is configured and the monthly cap has room; otherwise 409 with the reason. */
  function assertAiReady() {
    for (const task of AI_TASKS) {
      const problem = ai.problem(task);
      if (problem) throw conflict(problem);
    }
    if (budgetStatus(db).remaining <= 0) throw conflict('The monthly AI cap is used up. An admin can raise it in AI settings.');
  }

  const router = Router();

  /** The company's "Don't suggest" block with who added it, or null. */
  function blockOf(company) {
    const block = findBlock(db, { companyId: company.id, name: company.name, website: company.website });
    if (!block) return null;
    const by = block.blocked_by ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(block.blocked_by) : null;
    return { ...block, blocked_by_name: by ? by.display_name : null };
  }

  function mandateSummary(mandate) {
    const lastRun = db.prepare('SELECT id, status, created_at, finished_at, cards_created, cost_usd FROM research_runs WHERE mandate_id = ? ORDER BY id DESC LIMIT 1').get(mandate.id);
    const pending = db.prepare(`SELECT COUNT(*) AS n FROM opportunities o WHERE o.mandate_id = ? AND o.status IN ('draft', 'needs_review') AND ${NOT_BLOCKED_SQL}`).get(mandate.id).n;
    const owner = mandate.owner_id ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(mandate.owner_id) : null;
    return { ...mandate, owner_name: owner ? owner.display_name : null, last_run: lastRun ?? null, pending_cards: pending };
  }

  const queueSearch = (opportunityId, userId) => queueContactSearch(db, opportunityId, userId);

  function assertServiceCodes(codes) {
    const known = servicesMap(db);
    const unknown = codes.filter((code) => !known.has(code));
    if (unknown.length > 0) throw badRequest(`Unknown service code: ${unknown.join(', ')}`);
  }

  /** Cards with their score; queue views put cards with a trigger first, then the highest score (spec step 7). */
  function withScores(rows, sortByScore) {
    const services = servicesMap(db);
    const scored = rows.map((row) => {
      const score = scoreOpportunity(db, findById(db, 'opportunities', row.id), services);
      return { ...parseCard(row), score: score.total, tier: score.tier, has_trigger: score.has_trigger };
    });
    if (!sortByScore) return scored;
    return scored.sort((a, b) => Number(b.has_trigger) - Number(a.has_trigger) || b.score - a.score || a.id - b.id);
  }

  // ---------------------------------------------------------- mandates
  router.get('/mandates', (req, res) => {
    const ids = db.prepare('SELECT id FROM mandates ORDER BY code').all();
    res.json(ids.map(({ id }) => mandateSummary(loadMandate(db, id))));
  });

  router.get('/mandates/:id', (req, res) => {
    const mandate = loadMandate(db, parseId(req.params.id));
    res.json({
      ...mandateSummary(mandate),
      versions: db.prepare(`SELECT v.*, u.display_name AS created_by_name FROM mandate_versions v LEFT JOIN users u ON u.id = v.created_by
        WHERE v.mandate_id = ? ORDER BY v.version DESC`).all(mandate.id).map(parseVersion),
      runs: db.prepare(`SELECT r.*, v.version, u.display_name AS requested_by_name, w.name AS watch_list_name FROM research_runs r
        JOIN mandate_versions v ON v.id = r.mandate_version_id LEFT JOIN users u ON u.id = r.requested_by
        LEFT JOIN watch_lists w ON w.id = r.watch_list_id
        WHERE r.mandate_id = ? ORDER BY r.id DESC LIMIT 20`).all(mandate.id)
        .map((run) => ({ ...run, drops: db.prepare('SELECT company_name, website, reason, detail, source_url FROM run_drops WHERE run_id = ? ORDER BY id').all(run.id) })),
      examples: db.prepare(`SELECT e.*, c.name AS company_name, o.business_need, o.verdict, o.status AS opportunity_status
        FROM calibration_examples e JOIN opportunities o ON o.id = e.opportunity_id JOIN companies c ON c.id = o.company_id
        WHERE e.mandate_id = ? ORDER BY e.id`).all(mandate.id),
      calibrations: db.prepare(`SELECT k.*, fv.version AS from_version, tv.version AS to_version FROM calibrations k
        JOIN mandate_versions fv ON fv.id = k.from_version_id JOIN mandate_versions tv ON tv.id = k.to_version_id
        WHERE k.mandate_id = ? ORDER BY k.id DESC`).all(mandate.id).map((k) => ({ ...k, rows: JSON.parse(k.rows) })),
    });
  });

  /**
   * What the agent will receive for these criteria – the search instructions, word for word – before the agent is saved
   * (30.11.2026), so the team can check its wording is exact. Nothing runs and nothing is stored.
   */
  router.post('/mandates/preview-prompt', (req, res) => {
    // A draft is fine: nothing is required here, empty fields read as empty.
    const draftSpec = Object.fromEntries(Object.entries(CRITERIA_SPEC).map(([key, { required, minItems, ...rest }]) => [key, rest]));
    const { code, name, ...values } = parseBody({ code: { type: 'string', ...CRITERIA_LIMITS.code }, name: { type: 'string', ...CRITERIA_LIMITS.name }, ...draftSpec }, req.body);
    const empty = { list: [], int: null };
    const version = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value ?? (CRITERIA_SPEC[key].type in empty ? empty[CRITERIA_SPEC[key].type] : '')]));
    if (version.extra_needs.length > 0 && !version.need_types.includes('other')) version.need_types = [...version.need_types, 'other'];
    const now = new Date();
    const known = skippedCompanies(db);
    const request = discoverRequest({
      mandate: { code: code ?? 'NEW', name: name ?? '' }, version, batchSize: MIN_RUN_BATCH,
      publishedAfter: publishedAfterFor(PREVIEW_FRESHNESS_DAYS, now), today: isoDay(now),
      knownCompanies: known.length > PREVIEW_KNOWN_SHOWN ? [...known.slice(0, PREVIEW_KNOWN_SHOWN), `… and ${known.length - PREVIEW_KNOWN_SHOWN} more`] : known,
    });
    res.json({ system: request.system, prompt: request.prompt });
  });

  /** The agent's whole prompt as a Markdown file (08.12.2026), to read or analyse outside the CRM. Who can run it can export it. */
  router.get('/mandates/:id/prompt.md', (req, res) => {
    const mandate = loadMandate(db, parseId(req.params.id));
    assertMandateManager(req.user, mandate);
    const owner = mandate.owner_id === null ? null : findById(db, 'users', mandate.owner_id);
    const weeklyList = mandate.weekly_watch_list_id === null ? null : findById(db, 'watch_lists', mandate.weekly_watch_list_id);
    const markdown = agentPromptMarkdown({
      mandate, ownerName: owner ? owner.display_name : null, weeklyListName: weeklyList ? weeklyList.name : null,
      aiTasks: JSON.parse(getSettings(db).ai_tasks), monthlyCapUsd: getNumericSetting(db, 'ai_monthly_cap_usd'),
      services: loadServices(db), skipped: skippedCompanies(db), now: new Date(),
    });
    audit(db, req.user.id, 'mandate.prompt_exported', 'mandates', mandate.id, mandate.code);
    res.attachment(`agent-${mandate.code}-prompt.md`).send(markdown);
  });

  router.post('/mandates', requireAdmin, (req, res) => {
    const values = parseBody(CREATE_MANDATE_SPEC, req.body);
    assertServiceCodes(values.service_codes ?? []);
    if (!MANDATE_CODE_RE.test(values.code)) throw badRequest('code must be 2–12 capital letters or digits, e.g. SH4');
    if (db.prepare('SELECT 1 FROM mandates WHERE code = ?').get(values.code)) throw conflict(`Mandate ${values.code} already exists`);
    if (values.owner_id !== null) assertActiveUser(db, values.owner_id);
    if (values.status === 'active' && values.owner_id === null) throw badRequest('An active mandate needs an owner');
    const id = createMandate(db, {
      code: values.code, name: values.name, owner_id: values.owner_id, schedule: values.schedule ?? 'off',
      schedule_weekday: values.schedule_weekday ?? 0, default_batch: values.default_batch ?? MIN_RUN_BATCH, freshness_days: values.freshness_days ?? 183,
    }, criteriaFrom(values), req.user.id);
    if (values.status === 'active') update(db, 'mandates', id, { status: 'active' });
    audit(db, req.user.id, 'mandate.created', 'mandates', id, values.code);
    res.status(201).json(mandateSummary(loadMandate(db, id)));
  });

  router.patch('/mandates/:id', requireAdmin, (req, res) => {
    const mandate = findById(db, 'mandates', parseId(req.params.id));
    const changes = parseBody(MANDATE_FIELDS_SPEC, req.body, { partial: true });
    if ('owner_id' in changes && changes.owner_id !== null) assertActiveUser(db, changes.owner_id);
    if ('weekly_watch_list_id' in changes && changes.weekly_watch_list_id !== null) assertUsableWatchList(db, changes.weekly_watch_list_id);
    if ('default_workflow_id' in changes && changes.default_workflow_id !== null) findById(db, 'workflows', changes.default_workflow_id);
    const ownerAfter = 'owner_id' in changes ? changes.owner_id : mandate.owner_id;
    const statusAfter = changes.status ?? mandate.status;
    if (statusAfter === 'active' && ownerAfter === null) throw badRequest('An active mandate needs an owner');
    for (const field of ['name', 'status', 'schedule', 'schedule_weekday', 'default_batch', 'freshness_days']) {
      if (field in changes && changes[field] === null) throw badRequest(`${field} cannot be empty`);
    }
    update(db, 'mandates', mandate.id, changes);
    audit(db, req.user.id, 'mandate.updated', 'mandates', mandate.id, Object.keys(changes).join(','));
    res.json(mandateSummary(loadMandate(db, mandate.id)));
  });

  router.post('/mandates/:id/versions', (req, res) => {
    const mandate = findById(db, 'mandates', parseId(req.params.id));
    assertMandateManager(req.user, mandate);
    const values = parseBody(VERSION_SPEC, req.body);
    assertServiceCodes(values.service_codes ?? []);
    const versionId = transaction(db, () => createVersion(db, mandate.id, criteriaFrom(values), { userId: req.user.id, changeNote: values.change_note }));
    audit(db, req.user.id, 'mandate.version_created', 'mandates', mandate.id, values.change_note);
    res.status(201).json(findVersion(db, versionId));
  });

  // ---------------------------------------------------------- runs
  router.post('/mandates/:id/runs', (req, res) => {
    const mandate = findById(db, 'mandates', parseId(req.params.id));
    assertMandateManager(req.user, mandate);
    if (mandate.owner_id === null) throw badRequest('Assign an owner to this mandate before running it');
    const { batch_size: batchSize, watch_list_id: watchListId } = parseBody(RUN_SPEC, req.body);
    if (watchListId !== null) assertUsableWatchList(db, watchListId);
    assertAiReady();
    const id = insert(db, 'research_runs', {
      mandate_id: mandate.id, mandate_version_id: mandate.current_version_id, trigger: 'manual', requested_by: req.user.id, batch_size: batchSize,
      watch_list_id: watchListId,
    });
    audit(db, req.user.id, 'research.run_requested', 'research_runs', id, `${mandate.code} × ${batchSize}`);
    res.status(201).json(findById(db, 'research_runs', id));
  });

  /** Why the agent cannot research this card now ({ status, message }), or null when it can. */
  function cardResearchProblem(opportunity) {
    if (blockOf(findById(db, 'companies', opportunity.company_id))) return { status: 409, message: 'This company is on the "Don\'t suggest" list; remove it there first' };
    if (opportunity.mandate_id === null) return { status: 400, message: 'Choose an agent for this card first' };
    const mandate = findById(db, 'mandates', opportunity.mandate_id);
    if (mandate.current_version_id === null) return { status: 400, message: `Agent ${mandate.code} has no criteria yet` };
    if (db.prepare("SELECT 1 FROM research_runs WHERE opportunity_id = ? AND status IN ('queued', 'running', 'waiting_budget')").get(opportunity.id)) {
      return { status: 409, message: 'The agent is already researching this company' };
    }
    return null;
  }

  function queueCardResearch(opportunity, userId) {
    const mandate = findById(db, 'mandates', opportunity.mandate_id);
    const id = insert(db, 'research_runs', {
      mandate_id: mandate.id, mandate_version_id: mandate.current_version_id, trigger: 'manual', requested_by: userId, batch_size: 1,
      opportunity_id: opportunity.id,
    });
    audit(db, userId, 'research.card_research_requested', 'opportunities', opportunity.id, mandate.code);
    return id;
  }

  /**
   * "Run agent" on one card: the card's agent researches its company again (fresh initiative, profile, verdict) and
   * searches for decision makers; the same card is updated (research/runner.js researchCard).
   */
  router.post('/opportunities/:id/research', (req, res) => {
    const opportunity = findById(db, 'opportunities', parseId(req.params.id));
    assertCanSee(req.user, opportunity);
    const problem = cardResearchProblem(opportunity);
    if (problem) throw new HttpError(problem.status, problem.message);
    assertAiReady();
    res.status(201).json(findById(db, 'research_runs', queueCardResearch(opportunity, req.user.id)));
  });

  /**
   * Delete the companies of cards chosen on the board, with everything they hold (cards, contacts, deals, messages,
   * meetings) – e.g. before loading an up-to-date file (Tomer's request 35). Admins, or the owner of every card involved.
   */
  router.post('/opportunities/delete-companies', (req, res) => {
    const { opportunity_ids: ids } = parseBody(BATCH_RESEARCH_SPEC, req.body);
    const companyIds = [...new Set(ids.map((id) => {
      if (!/^[1-9]\d*$/.test(id)) throw badRequest('opportunity_ids must be card ids');
      return findById(db, 'opportunities', Number(id)).company_id;
    }))];
    for (const companyId of companyIds) {
      for (const card of db.prepare('SELECT * FROM opportunities WHERE company_id = ?').all(companyId)) assertCanSee(req.user, card);
    }
    transaction(db, () => {
      for (const companyId of companyIds) {
        const company = findById(db, 'companies', companyId);
        db.prepare('DELETE FROM companies WHERE id = ?').run(companyId);
        audit(db, req.user.id, 'company.deleted', 'companies', companyId, company.name);
      }
    });
    res.json({ deleted: companyIds.length });
  });

  /** "Run agent" on several cards chosen on the lead-flow board; cards that cannot run now are skipped with the reason. */
  router.post('/opportunities/research', (req, res) => {
    const { opportunity_ids: ids } = parseBody(BATCH_RESEARCH_SPEC, req.body);
    assertAiReady();
    const opportunities = ids.map((id) => {
      if (!/^[1-9]\d*$/.test(id)) throw badRequest('opportunity_ids must be card ids');
      const opportunity = findById(db, 'opportunities', Number(id));
      assertCanSee(req.user, opportunity);
      return opportunity;
    });
    const result = transaction(db, () => {
      const outcome = { queued: [], skipped: [] };
      for (const opportunity of opportunities) {
        const problem = cardResearchProblem(opportunity);
        if (problem) outcome.skipped.push({ id: opportunity.id, reason: problem.message });
        else outcome.queued.push({ id: opportunity.id, run_id: queueCardResearch(opportunity, req.user.id) });
      }
      return outcome;
    });
    res.status(201).json(result);
  });

  router.get('/research/runs/:id', (req, res) => {
    res.json(findById(db, 'research_runs', parseId(req.params.id)));
  });

  // ---------------------------------------------------------- review queue
  router.get('/research/review', (req, res) => {
    const view = parseOptionalEnum(req.query.view, 'view', Object.keys(VIEWS)) ?? 'queue';
    const scope = parseOptionalEnum(req.query.owner, 'owner', ['me', 'all']) ?? 'me';
    if ((view === 'manual' || scope === 'all') && !isAdmin(req.user)) throw forbidden('Admin role required');
    const statuses = VIEWS[view];
    const conditions = [`o.status IN (${statuses.map(() => '?').join(', ')})`, NOT_BLOCKED_SQL];
    const params = [...statuses];
    if (view !== 'manual' && scope === 'me') {
      conditions.push('o.owner_id = ?');
      params.push(req.user.id);
    }
    if (req.query.mandate_id) {
      conditions.push('o.mandate_id = ?');
      params.push(parseId(req.query.mandate_id, 'mandate_id'));
    }
    const waiting = view === 'queue' || view === 'manual';
    const order = waiting ? 'o.id' : 'COALESCE(o.decided_at, o.created_at) DESC';
    const rows = db.prepare(`${CARD_LIST_SQL} WHERE ${conditions.join(' AND ')} ORDER BY ${order} LIMIT 300`).all(...params);
    res.json(withScores(rows, waiting));
  });

  /**
   * The lead flow board: every card still in the flow (not rejected or deferred) with its stage and next action, plus
   * the agent runs in progress. Members see their own cards; admins can see everyone's (and cards without an owner).
   */
  /**
   * The cards on the lead flow with what the board and its table show (Tomer's central request): the stage and next
   * action, the main contact, the last thing that happened and the next step's date (the company's earliest open task,
   * else the follow-up date or the meeting).
   */
  function flowCards(user, scope, now = new Date()) {
    const conditions = ["o.status NOT IN ('rejected', 'deferred')", NOT_BLOCKED_SQL];
    const params = [];
    if (scope === 'me') {
      conditions.push('o.owner_id = ?');
      params.push(user.id);
    }
    const rows = db.prepare(`${CARD_LIST_SQL} WHERE ${conditions.join(' AND ')} ORDER BY o.id DESC LIMIT 500`).all(...params);
    const contact = db.prepare(`SELECT id, full_name, job_title, email, phone, linkedin_url FROM contacts
      WHERE company_id = ? AND opted_out_at IS NULL ORDER BY verified DESC, id LIMIT 1`);
    const lastSent = db.prepare(`SELECT channel, sent_at AS at FROM approvals WHERE opportunity_id = ? AND status = 'sent' ORDER BY sent_at DESC LIMIT 1`);
    const lastReply = db.prepare('SELECT channel, received_at AS at FROM replies WHERE company_id = ? ORDER BY received_at DESC LIMIT 1');
    const lastMeeting = db.prepare("SELECT scheduled_at AS at FROM meetings WHERE company_id = ? AND status != 'cancelled' AND scheduled_at <= ? ORDER BY scheduled_at DESC LIMIT 1");
    const nextTask = db.prepare('SELECT id, description, due_date FROM tasks WHERE company_id = ? AND done = 0 ORDER BY due_date IS NULL, due_date, id LIMIT 1');
    const deal = db.prepare('SELECT id, stage, status, workflow_id FROM deals WHERE opportunity_id = ?');
    return withScores(rows, false).map((card) => {
      const journey = journeyFor(db, findById(db, 'opportunities', card.id), now);
      const actions = [
        ...[lastSent.get(card.id)].filter(Boolean).map((row) => ({ type: 'sent', ...row })),
        ...[lastReply.get(card.company_id)].filter(Boolean).map((row) => ({ type: 'reply', ...row })),
        ...[lastMeeting.get(card.company_id, now.toISOString())].filter(Boolean).map((row) => ({ type: 'meeting', channel: null, ...row })),
      ].sort((a, b) => (a.at < b.at ? 1 : -1));
      const task = nextTask.get(card.company_id) ?? null;
      const cardDeal = deal.get(card.id) ?? null;
      return {
        ...card, journey, contact: contact.get(card.company_id) ?? null, last_action: actions[0] ?? null, next_task: task,
        next_date: task && task.due_date ? task.due_date : journey.next.due_at ?? journey.next.at ?? null,
        deal: cardDeal ? { ...cardDeal, stages: JSON.parse(findById(db, 'workflows', cardDeal.workflow_id).stages) } : null,
      };
    });
  }

  router.get('/flow', (req, res) => {
    const scope = parseOptionalEnum(req.query.owner, 'owner', ['me', 'all']) ?? 'me';
    if (scope === 'all' && !isAdmin(req.user)) throw forbidden('Admin role required');
    const cards = flowCards(req.user, scope);
    const runs = db.prepare(`SELECT r.id, r.status, r.batch_size, r.created_at, m.code AS mandate_code, m.name AS mandate_name, c.name AS company_name
      FROM research_runs r JOIN mandates m ON m.id = r.mandate_id
      LEFT JOIN opportunities o ON o.id = r.opportunity_id LEFT JOIN companies c ON c.id = o.company_id
      WHERE r.status IN ('queued', 'running') ORDER BY r.id`).all();
    res.json({ cards, runs });
  });

  /** How many companies each review tab holds (Tomer's request 20). */
  router.get('/research/review/counts', (req, res) => {
    const scope = parseOptionalEnum(req.query.owner, 'owner', ['me', 'all']) ?? 'me';
    if (scope === 'all' && !isAdmin(req.user)) throw forbidden('Admin role required');
    const counts = {};
    for (const [view, statuses] of Object.entries(VIEWS)) {
      if (view === 'manual' && !isAdmin(req.user)) continue;
      const mine = view !== 'manual' && scope === 'me';
      counts[view] = db.prepare(`SELECT COUNT(*) AS n FROM opportunities o WHERE o.status IN (${statuses.map(() => '?').join(', ')})
        AND ${NOT_BLOCKED_SQL} ${mine ? 'AND o.owner_id = ?' : ''}`).get(...statuses, ...(mine ? [req.user.id] : [])).n;
    }
    res.json(counts);
  });

  router.get('/research/counts', (req, res) => {
    const queue = db.prepare(`SELECT COUNT(*) AS n FROM opportunities o WHERE o.owner_id = ? AND o.status IN ('draft', 'needs_review') AND ${NOT_BLOCKED_SQL}`).get(req.user.id).n;
    const manual = isAdmin(req.user) ? db.prepare(`SELECT COUNT(*) AS n FROM opportunities o WHERE o.status = 'manual_assignment' AND ${NOT_BLOCKED_SQL}`).get().n : 0;
    // The Lead flow badge (Tomer's request 12): my companies whose next step is mine to take.
    const flow = flowCards(req.user, 'me').filter((card) => NEEDS_YOU_ACTIONS.includes(card.journey.next.kind)).length;
    res.json({ queue, manual, flow });
  });

  router.get('/opportunities/:id', (req, res) => {
    const id = parseId(req.params.id);
    const opportunity = findById(db, 'opportunities', id);
    assertCanSee(req.user, opportunity);
    if (opportunity.opened_at === null && opportunity.owner_id === req.user.id && REVIEWABLE_STATUSES.includes(opportunity.status)) {
      update(db, 'opportunities', id, { opened_at: nowIso() }); // review time starts when the owner first opens the card
    }
    const card = db.prepare(`SELECT o.*, s.url AS evidence_url, s.title AS evidence_title, s.kind AS evidence_kind,
        m.code AS mandate_code, m.name AS mandate_name, u.display_name AS owner_name, d.display_name AS decided_by_name,
        v.version AS mandate_version, w.name AS watch_list_name
      FROM opportunities o JOIN sources s ON s.id = o.evidence_source_id
      LEFT JOIN research_runs r ON r.id = o.run_id LEFT JOIN watch_lists w ON w.id = r.watch_list_id
      LEFT JOIN mandates m ON m.id = o.mandate_id LEFT JOIN users u ON u.id = o.owner_id
      LEFT JOIN users d ON d.id = o.decided_by LEFT JOIN mandate_versions v ON v.id = o.mandate_version_id
      WHERE o.id = ?`).get(id);
    const company = withBands(findById(db, 'companies', opportunity.company_id));
    res.json({
      ...parseCard(card),
      company,
      facts: db.prepare(`SELECT f.id, f.field, f.value, f.quote, f.entity_covered, f.checked_at, s.url, s.title
        FROM facts f JOIN sources s ON s.id = f.source_id WHERE f.company_id = ? ORDER BY f.field, f.id`).all(company.id),
      other_opportunities: db.prepare(`SELECT x.*, d.display_name AS decided_by_name, o2.decision_note FROM (${CARD_LIST_SQL} WHERE o.company_id = ? AND o.id != ?) x
        JOIN opportunities o2 ON o2.id = x.id LEFT JOIN users d ON d.id = o2.decided_by ORDER BY x.id DESC`).all(company.id, id).map(parseCard),
      examples: db.prepare('SELECT id, mandate_id, label, note FROM calibration_examples WHERE opportunity_id = ?').all(id),
      deal: db.prepare('SELECT id, title, stage, status FROM deals WHERE opportunity_id = ?').get(id) ?? null,
      company_deals: db.prepare('SELECT id, title, stage, status FROM deals WHERE company_id = ? AND (opportunity_id IS NULL OR opportunity_id != ?) ORDER BY id DESC').all(company.id, id),
      deal_defaults: card.mandate_id ? db.prepare('SELECT default_workflow_id, default_deal_model FROM mandates WHERE id = ?').get(card.mandate_id) : null,
      contact_search: db.prepare('SELECT id, status, found, cost_usd, error, created_at, finished_at FROM contact_searches WHERE opportunity_id = ?').get(id) ?? null,
      contact_proposals: db.prepare(`SELECT p.id, p.full_name, p.job_title, p.email, p.linkedin_url, p.quote, p.status, p.contact_id, s.url AS source_url
        FROM contact_proposals p JOIN sources s ON s.id = p.source_id WHERE p.opportunity_id = ? ORDER BY p.id`).all(id),
      outreach: opportunity.status === 'accepted' ? outreachPanel(db, ai, opportunity) : null,
      score: scoreOpportunity(db, findById(db, 'opportunities', id), servicesMap(db)),
      service: card.service_code ? db.prepare('SELECT * FROM services WHERE code = ?').get(card.service_code) ?? null : null,
      markets: db.prepare(`SELECT m.market, m.status, m.fit, m.note, m.checked_at, s.url AS source_url FROM company_markets m
        LEFT JOIN sources s ON s.id = m.source_id WHERE m.company_id = ? ORDER BY m.market`).all(company.id),
      aliases: db.prepare('SELECT name, source_url FROM company_aliases WHERE company_id = ? ORDER BY name').all(company.id),
      mandate_floor_usd: card.mandate_version_id ? findById(db, 'mandate_versions', card.mandate_version_id).revenue_floor_usd : null,
      live_check: LIVE_TRIGGER_KINDS.includes(card.trigger_kind),
      journey: journeyFor(db, findById(db, 'opportunities', id)),
      blocked: blockOf(company),
      agent_run: db.prepare(`SELECT id, status, error, cost_usd, candidates_found, created_at, finished_at FROM research_runs
        WHERE opportunity_id = ? ORDER BY id DESC LIMIT 1`).get(id) ?? null,
    });
  });

  /**
   * Close a company (Tomer's requests 5, 21–24): won – it became a client – or lost with the reason (no answer, not
   * interested, not relevant, other) and a note. Optionally the agents never suggest it again. The one way to close.
   */
  router.post('/opportunities/:id/close', (req, res) => {
    const opportunity = findById(db, 'opportunities', parseId(req.params.id));
    assertCanSee(req.user, opportunity);
    if (opportunity.status !== 'accepted') throw conflict('Only an approved company can be closed; in review, reject it instead');
    const values = parseBody(CLOSE_SPEC, req.body);
    if (values.outcome === 'lost' && values.reason === null) throw badRequest('reason is required to close as lost');
    if (values.outcome === 'won' && values.reason !== null) throw badRequest('reason is only for a lost company');
    const now = nowIso();
    const dealId = transaction(db, () => {
      const id = openDefaultDeal(db, opportunity, req.user.id);
      update(db, 'deals', id, { status: values.outcome, close_reason: values.reason, close_note: values.note, closed_at: now, last_activity_at: now });
      recordInteraction(db, {
        company_id: opportunity.company_id, deal_id: id, channel: 'note', direction: 'internal', user_id: req.user.id, occurred_at: now,
        summary: `Closed: ${values.outcome}${values.reason ? ` (${values.reason})` : ''}${values.note ? ` – ${values.note}` : ''}`,
      });
      if (values.dont_suggest === 1 || values.reason === 'not_relevant') {
        blockCompany(db, { companyId: opportunity.company_id, name: null, reason: values.note ?? values.reason, userId: req.user.id });
      }
      return id;
    });
    audit(db, req.user.id, 'company.closed', 'deals', dealId, `${values.outcome}${values.reason ? `: ${values.reason}` : ''}`);
    res.json({ ok: true, deal_id: dealId });
  });

  /**
   * Set a company's step by hand from its card (30.11.2026): back to review, approved, meeting, quote, became a client,
   * rejected or keep in touch later. (Closing without a deal goes through "Close company", which asks for the reason;
   * the message steps – first message, waiting, replied – follow from the messages themselves.)
   */
  router.post('/opportunities/:id/stage', (req, res) => {
    const opportunity = findById(db, 'opportunities', parseId(req.params.id));
    assertCanSee(req.user, opportunity);
    const { stage, note } = parseBody(STAGE_SPEC, req.body);
    const now = nowIso();
    transaction(db, () => {
      if (stage === 'review') {
        update(db, 'opportunities', opportunity.id, { status: 'needs_review', decision_reason: null, decision_note: null, decided_by: null, decided_at: null, defer_until: null });
      } else if (stage === 'rejected') {
        update(db, 'opportunities', opportunity.id, { status: 'rejected', decision_reason: 'other', decision_note: note ?? 'Set by hand', decided_by: req.user.id, decided_at: now });
        blockCompany(db, { companyId: opportunity.company_id, name: null, reason: note, userId: req.user.id });
      } else if (stage === 'deferred') {
        const deferUntil = new Date(Date.now() + DEFER_DEFAULT_DAYS * 86400000).toISOString().slice(0, 10);
        update(db, 'opportunities', opportunity.id, { status: 'deferred', decision_note: note, decided_by: req.user.id, decided_at: now, defer_until: deferUntil });
      } else {
        if (opportunity.status !== 'accepted') {
          update(db, 'opportunities', opportunity.id, { status: 'accepted', decision_reason: null, decided_by: req.user.id, decided_at: now, defer_until: null });
        }
        const dealId = openDefaultDeal(db, findById(db, 'opportunities', opportunity.id), req.user.id);
        const deal = findById(db, 'deals', dealId);
        const stages = JSON.parse(findById(db, 'workflows', deal.workflow_id).stages);
        const dealStage = MANUAL_DEAL_STAGES[stage].find((candidate) => stages.includes(candidate));
        update(db, 'deals', dealId, {
          stage: dealStage, stage_changed_at: now, last_activity_at: now,
          status: stage === 'won' ? 'won' : 'open', closed_at: stage === 'won' ? now : null, close_reason: null, close_note: null,
        });
      }
      recordInteraction(db, {
        company_id: opportunity.company_id, channel: 'note', direction: 'internal', user_id: req.user.id, occurred_at: now,
        summary: `Step set by hand: ${stage}${note ? ` – ${note}` : ''}`,
      });
    });
    audit(db, req.user.id, 'company.stage_set', 'opportunities', opportunity.id, stage);
    res.json({ ok: true });
  });

  /** Reopen a closed company: the deal is open again at the stage it had. */
  router.post('/opportunities/:id/reopen', (req, res) => {
    const opportunity = findById(db, 'opportunities', parseId(req.params.id));
    assertCanSee(req.user, opportunity);
    const deal = db.prepare('SELECT * FROM deals WHERE opportunity_id = ?').get(opportunity.id);
    if (!deal || deal.status === 'open') throw conflict('This company is not closed');
    update(db, 'deals', deal.id, { status: 'open', close_reason: null, close_note: null, closed_at: null, last_activity_at: nowIso() });
    audit(db, req.user.id, 'company.reopened', 'deals', deal.id, null);
    res.json({ ok: true });
  });

  router.post('/opportunities/:id/decision', (req, res) => {
    const id = parseId(req.params.id);
    const opportunity = findById(db, 'opportunities', id);
    assertCanSee(req.user, opportunity);
    if (!DECIDABLE_STATUSES.includes(opportunity.status)) {
      throw conflict(opportunity.status === 'manual_assignment' ? 'Assign an owner before deciding' : `A card with status "${opportunity.status}" cannot be decided again`);
    }
    const { decision, reason, note, defer_until: deferUntilInput } = parseBody(DECISION_SPEC, req.body);
    if (decision !== 'defer' && deferUntilInput !== null) throw badRequest('defer_until is only used when deferring');
    if (decision === 'reject' && reason === null) throw badRequest('reason is required to reject');
    if (decision !== 'reject' && reason !== null) throw badRequest('reason is only used when rejecting');
    if ((decision === 'verify' || decision === 'defer' || reason === 'other') && note === null) {
      throw badRequest(decision === 'reject' ? 'note is required when the reason is "other"' : `note is required to ${decision} (what is missing or why)`);
    }
    const decidedAt = new Date();
    const reviewSeconds = opportunity.opened_at ? Math.max(0, Math.round((decidedAt - new Date(opportunity.opened_at)) / 1000)) : null;
    transaction(db, () => {
      const deferUntil = decision === 'defer'
        ? deferUntilInput ?? new Date(decidedAt.getTime() + DEFER_DEFAULT_DAYS * 86400000).toISOString().slice(0, 10)
        : null;
      if (deferUntil !== null && deferUntil <= decidedAt.toISOString().slice(0, 10)) throw badRequest('defer_until must be in the future');
      update(db, 'opportunities', id, {
        status: STATUS_FOR_DECISION[decision], decision_reason: reason, decision_note: note, decided_by: req.user.id,
        decided_at: decidedAt.toISOString(), review_seconds: reviewSeconds, defer_until: deferUntil,
      });
      const company = findById(db, 'companies', opportunity.company_id);
      // A rejected company is not relevant: it joins the excluded list, so no agent suggests it again.
      if (decision === 'reject') blockCompany(db, { companyId: company.id, name: null, reason: note, userId: req.user.id });
      if (decision === 'accept' && company.outreach_owner_id === null && opportunity.owner_id !== null) {
        update(db, 'companies', company.id, { outreach_owner_id: opportunity.owner_id, updated_at: nowIso() });
      }
      if (decision === 'accept') {
        // The company file shows where it came from, and the decision-maker search starts right away.
        const evidence = findById(db, 'sources', opportunity.evidence_source_id);
        const mandate = opportunity.mandate_id ? findById(db, 'mandates', opportunity.mandate_id) : null;
        recordInteraction(db, {
          company_id: company.id, channel: 'note', direction: 'internal', user_id: req.user.id, occurred_at: decidedAt.toISOString(),
          summary: `Research card accepted${mandate ? ` (${mandate.code})` : ''}: ${opportunity.business_need} — ${evidence.url}${note ? ` — ${note}` : ''}`,
        });
        // Contacts were searched before the review (spec step 5); search only if that never happened.
        if (!db.prepare('SELECT 1 FROM contact_searches WHERE opportunity_id = ?').get(id)) queueSearch(id, req.user.id);
        openDefaultDeal(db, opportunity, req.user.id);
      }
      if (decision === 'defer') {
        const owner = findById(db, 'users', opportunity.owner_id ?? req.user.id);
        const deferUntil = findById(db, 'opportunities', id).defer_until;
        insert(db, 'tasks', { company_id: company.id, description: `Come back (deferred): ${opportunity.business_need} – ${note}`, assignee: owner.display_name, due_date: deferUntil });
      }
      if (decision === 'verify') {
        const owner = findById(db, 'users', opportunity.owner_id ?? req.user.id);
        const due = new Date(decidedAt.getTime() + VERIFY_TASK_DAYS * 86400000).toISOString().slice(0, 10);
        insert(db, 'tasks', { company_id: company.id, description: `Verify: ${note}`, assignee: owner.display_name, due_date: due });
      }
      audit(db, req.user.id, `opportunity.${decision}`, 'opportunities', id, reason ?? note);
    });
    res.json(parseCard(findById(db, 'opportunities', id)));
  });

  /** One deal per card (the stable link): opening it again returns 409 with the existing deal. */
  router.post('/opportunities/:id/deal', (req, res) => {
    const id = parseId(req.params.id);
    const opportunity = findById(db, 'opportunities', id);
    assertCanSee(req.user, opportunity);
    if (opportunity.status !== 'accepted') throw conflict('Accept the card before opening a deal');
    const existing = db.prepare('SELECT id FROM deals WHERE opportunity_id = ?').get(id);
    if (existing) throw conflict(`This card already has deal #${existing.id}`);
    const values = parseBody(OPEN_DEAL_SPEC, req.body);
    const dealId = transaction(db, () => openDeal(db, opportunity, {
      title: values.title, workflowId: values.workflow_id, dealModel: values.deal_model, expectedValue: values.expected_value_usd,
    }, req.user.id));
    res.status(201).json({ id: dealId });
  });

  /** Spec: a job posting or distributor page counts only if still live on the review day. The owner checks the link. */
  router.post('/opportunities/:id/trigger-check', (req, res) => {
    const id = parseId(req.params.id);
    const opportunity = findById(db, 'opportunities', id);
    assertCanSee(req.user, opportunity);
    if (!LIVE_TRIGGER_KINDS.includes(opportunity.trigger_kind)) throw badRequest('Only job postings and distributor pages are checked for being live');
    const { live } = parseBody(TRIGGER_CHECK_SPEC, req.body);
    update(db, 'opportunities', id, { trigger_live: live, trigger_checked_at: nowIso() });
    audit(db, req.user.id, 'opportunity.trigger_checked', 'opportunities', id, live ? 'live' : 'gone');
    res.json({ ok: true });
  });

  /** Run the decision-maker search again (e.g. after a failure, or when the company has published new people). */
  router.post('/opportunities/:id/contacts/search', (req, res) => {
    const id = parseId(req.params.id);
    const opportunity = findById(db, 'opportunities', id);
    assertCanSee(req.user, opportunity);
    if (opportunity.status === 'rejected') throw conflict('The decision-maker search does not run for rejected cards');
    const problem = ai.problem('contacts');
    if (problem) throw conflict(problem);
    queueSearch(id, req.user.id);
    res.status(201).json(db.prepare('SELECT * FROM contact_searches WHERE opportunity_id = ?').get(id));
  });

  function proposalFor(req) {
    const proposal = findById(db, 'contact_proposals', parseId(req.params.id));
    assertCanSee(req.user, findById(db, 'opportunities', proposal.opportunity_id));
    if (proposal.status !== 'proposed') throw conflict(`This person was already ${proposal.status}`);
    return proposal;
  }

  /** The owner confirms a proposed person: saved as a verified contact, with the source as verification. */
  router.post('/contact-proposals/:id/confirm', (req, res) => {
    const proposal = proposalFor(req);
    const values = parseBody(CONFIRM_CONTACT_SPEC, req.body);
    const source = findById(db, 'sources', proposal.source_id);
    const contactId = transaction(db, () => {
      const sameName = db.prepare('SELECT id, full_name FROM contacts WHERE company_id = ?').all(proposal.company_id)
        .find((contact) => normalizeName(contact.full_name) === proposal.name_key);
      const id = sameName ? sameName.id : insert(db, 'contacts', {
        company_id: proposal.company_id, full_name: proposal.full_name, job_title: proposal.job_title, department: values.department,
        email: proposal.email, linkedin_url: proposal.linkedin_url, preferred_language: values.preferred_language,
        preferred_channel: values.preferred_channel ?? (proposal.email ? 'email' : proposal.linkedin_url ? 'linkedin' : 'switchboard'),
        verified: 1, verified_source: source.url, verified_by: req.user.id, verified_at: nowIso(),
      });
      update(db, 'contact_proposals', proposal.id, { status: 'confirmed', contact_id: id, decided_by: req.user.id, decided_at: nowIso() });
      return id;
    });
    audit(db, req.user.id, 'contact.confirmed_from_research', 'contacts', contactId, proposal.full_name);
    res.json({ contact_id: contactId });
  });

  router.post('/contact-proposals/:id/dismiss', (req, res) => {
    const proposal = proposalFor(req);
    const { reason } = parseBody(DISMISS_SPEC, req.body);
    update(db, 'contact_proposals', proposal.id, { status: 'dismissed', dismiss_reason: reason ?? 'not_relevant', decided_by: req.user.id, decided_at: nowIso() });
    res.json({ ok: true });
  });

  /** Research cards of one company (company page). Owners see their own cards; admins see all. */
  router.get('/companies/:id/research', (req, res) => {
    const company = findById(db, 'companies', parseId(req.params.id));
    const rows = db.prepare(`${CARD_LIST_SQL} WHERE o.company_id = ? ${req.user.role === 'admin' ? '' : 'AND o.owner_id = ?'} ORDER BY o.id DESC`)
      .all(...(req.user.role === 'admin' ? [company.id] : [company.id, req.user.id]));
    res.json(rows.map(parseCard));
  });

  router.post('/opportunities/:id/assign', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    const opportunity = findById(db, 'opportunities', id);
    if (!REVIEWABLE_STATUSES.includes(opportunity.status)) throw conflict('Only cards waiting for review can be reassigned');
    const values = parseBody(ASSIGN_SPEC, req.body);
    assertActiveUser(db, values.owner_id);
    const mandate = values.mandate_id === null ? null : findById(db, 'mandates', values.mandate_id);
    update(db, 'opportunities', id, {
      owner_id: values.owner_id,
      mandate_id: mandate ? mandate.id : opportunity.mandate_id,
      mandate_version_id: mandate ? mandate.current_version_id : opportunity.mandate_version_id,
      status: opportunity.status === 'manual_assignment' ? 'draft' : opportunity.status,
      opened_at: null,
    });
    audit(db, req.user.id, 'opportunity.assigned', 'opportunities', id, `owner ${values.owner_id}`);
    res.json(parseCard(findById(db, 'opportunities', id)));
  });

  /** Staff input: a referral or a known initiative, with the same evidence rules as research cards. */
  router.post('/opportunities', (req, res) => {
    const values = parseBody(STAFF_OPPORTUNITY_SPEC, req.body);
    if (values.company_id === null && values.company_name === null) throw badRequest('company_id or company_name is required');
    if (values.service_code !== null) assertServiceCodes([values.service_code]);
    if (['partner', 'referral'].includes(values.originator_kind) && values.originator_name === null) throw badRequest('originator_name is required for a partner or referral');
    if (values.evidence_date > new Date().toISOString().slice(0, 10)) throw badRequest('evidence_date must not be in the future');
    const mandate = values.mandate_id === null ? null : findById(db, 'mandates', values.mandate_id);
    const id = transaction(db, () => {
      let companyId = values.company_id;
      if (companyId === null) {
        const found = findExistingCompany(db, { website: values.website, name: values.company_name, hqCountry: 'Israel' });
        companyId = found ? found.company.id : insert(db, 'companies', {
          name: values.company_name, industry: 'unknown', country: 'Israel', website: values.website,
          israel_connection: values.israel_connection ?? 'unknown', origin: 'research',
        });
      } else {
        findById(db, 'companies', companyId);
      }
      const url = normalizeUrl(values.evidence_url);
      const existingSource = db.prepare('SELECT id FROM sources WHERE url = ?').get(url);
      const sourceId = existingSource ? existingSource.id : insert(db, 'sources', { url, title: null, published_on: values.evidence_date, kind: 'staff' });
      if (db.prepare('SELECT 1 FROM opportunities WHERE company_id = ? AND evidence_source_id = ?').get(companyId, sourceId)) {
        throw conflict('This company already has a card with this evidence');
      }
      const ownerId = mandate ? mandate.owner_id : null;
      return insert(db, 'opportunities', {
        company_id: companyId, mandate_id: mandate ? mandate.id : null, mandate_version_id: mandate ? mandate.current_version_id : null,
        owner_id: ownerId, relationship_role: values.relationship_role, target_country: values.target_country, need_type: values.need_type,
        business_need: values.business_need, evidence_source_id: sourceId, evidence_date: values.evidence_date, evidence_quote: values.evidence_quote,
        proposed_service: mandate ? findVersion(db, mandate.current_version_id).proposed_service : null,
        status: ownerId === null ? 'manual_assignment' : 'draft',
        trigger_kind: values.trigger_kind, service_code: values.service_code,
        originator: values.originator_kind === null || values.originator_kind === 'staff'
          ? `staff:${req.user.username}` : `${values.originator_kind}:${values.originator_name ?? ''}`,
      });
    });
    audit(db, req.user.id, 'opportunity.added_by_staff', 'opportunities', id);
    res.status(201).json(parseCard(findById(db, 'opportunities', id)));
  });

  /** Merge a research-only duplicate company into another company (cards and facts move; nothing else exists yet). */
  router.post('/companies/:id/merge', requireAdmin, (req, res) => {
    const source = findById(db, 'companies', parseId(req.params.id));
    const { into_company_id: targetId } = parseBody(MERGE_SPEC, req.body);
    if (targetId === source.id) throw badRequest('A company cannot be merged into itself');
    findById(db, 'companies', targetId);
    if (source.origin !== 'research') throw conflict('Only companies created by research can be merged');
    const linked = ['contacts', 'triggers', 'deals', 'interactions', 'approvals', 'meetings', 'tasks', 'documents', 'share_links']
      .filter((table) => db.prepare(`SELECT 1 FROM ${table} WHERE company_id = ? LIMIT 1`).get(source.id));
    if (linked.length > 0) throw conflict(`This company already has ${linked.join(', ')}; merge is not possible`);
    transaction(db, () => {
      for (const opportunity of db.prepare('SELECT id, evidence_source_id FROM opportunities WHERE company_id = ?').all(source.id)) {
        const clash = db.prepare('SELECT 1 FROM opportunities WHERE company_id = ? AND evidence_source_id = ?').get(targetId, opportunity.evidence_source_id);
        if (clash) db.prepare('DELETE FROM opportunities WHERE id = ?').run(opportunity.id); // same initiative, same evidence: a true duplicate
        else update(db, 'opportunities', opportunity.id, { company_id: targetId });
      }
      db.prepare('UPDATE facts SET company_id = ? WHERE company_id = ?').run(targetId, source.id);
      db.prepare('DELETE FROM companies WHERE id = ?').run(source.id);
      audit(db, req.user.id, 'company.merged', 'companies', targetId, `from #${source.id} ${source.name}`);
    });
    res.json({ merged_into: targetId });
  });

  // ---------------------------------------------------------- calibration
  router.post('/mandates/:id/examples', (req, res) => {
    const mandate = findById(db, 'mandates', parseId(req.params.id));
    assertMandateManager(req.user, mandate);
    const values = parseBody(EXAMPLE_SPEC, req.body);
    findById(db, 'opportunities', values.opportunity_id);
    if (db.prepare('SELECT 1 FROM calibration_examples WHERE mandate_id = ? AND opportunity_id = ?').get(mandate.id, values.opportunity_id)) {
      throw conflict('This card is already an example for this mandate');
    }
    const id = insert(db, 'calibration_examples', { ...values, mandate_id: mandate.id, created_by: req.user.id });
    res.status(201).json(findById(db, 'calibration_examples', id));
  });

  router.delete('/mandates/:id/examples/:exampleId', (req, res) => {
    const mandate = findById(db, 'mandates', parseId(req.params.id));
    assertMandateManager(req.user, mandate);
    const result = db.prepare('DELETE FROM calibration_examples WHERE id = ? AND mandate_id = ?').run(parseId(req.params.exampleId, 'exampleId'), mandate.id);
    if (result.changes === 0) throw notFound('Example not found');
    res.json({ ok: true });
  });

  router.post('/mandates/:id/calibrations', (req, res) => {
    const mandate = findById(db, 'mandates', parseId(req.params.id));
    assertMandateManager(req.user, mandate);
    const values = parseBody(CALIBRATION_SPEC, req.body);
    if (values.from_version_id === values.to_version_id) throw badRequest('Choose two different versions');
    for (const versionId of [values.from_version_id, values.to_version_id]) {
      if (findById(db, 'mandate_versions', versionId).mandate_id !== mandate.id) throw badRequest(`Version #${versionId} belongs to another mandate`);
    }
    if (!db.prepare('SELECT 1 FROM calibration_examples WHERE mandate_id = ?').get(mandate.id)) throw badRequest('Save at least one example before comparing');
    const problem = ai.problem('judge');
    if (problem) throw conflict(problem);
    const id = insert(db, 'calibrations', { mandate_id: mandate.id, ...values, created_by: req.user.id });
    res.status(201).json(findById(db, 'calibrations', id));
  });

  router.patch('/calibrations/:id', (req, res) => {
    const calibration = findById(db, 'calibrations', parseId(req.params.id));
    assertMandateManager(req.user, findById(db, 'mandates', calibration.mandate_id));
    update(db, 'calibrations', calibration.id, parseBody(CALIBRATION_NOTE_SPEC, req.body));
    res.json(findById(db, 'calibrations', calibration.id));
  });

  // ---------------------------------------------------------- services catalogue and SHEPHA exclusion list
  router.get('/services', (req, res) => res.json(loadServices(db)));

  router.patch('/services/:code', requireAdmin, (req, res) => {
    const service = db.prepare('SELECT * FROM services WHERE code = ?').get(req.params.code);
    if (!service) throw notFound(`Service ${req.params.code} not found`);
    const changes = parseBody(SERVICE_EDIT_SPEC, req.body, { partial: true });
    const columns = Object.keys(changes);
    db.prepare(`UPDATE services SET ${columns.map((column) => `${column} = ?`).join(', ')}, updated_at = ? WHERE code = ?`)
      .run(...columns.map((column) => changes[column]), nowIso(), service.code);
    audit(db, req.user.id, 'service.edited', 'services', null, `${service.code}: ${JSON.stringify(changes)}`);
    res.json(db.prepare('SELECT * FROM services WHERE code = ?').get(service.code));
  });

  /** A new service in the catalogue (30.11.2026, editing the agents' services): the next code of its line, e.g. GL-14. */
  router.post('/services', requireAdmin, (req, res) => {
    const values = parseBody(NEW_SERVICE_SPEC, req.body);
    const numbers = db.prepare('SELECT code FROM services WHERE line = ?').all(values.line).map((row) => Number(row.code.split('-')[1]));
    const code = `${values.line}-${Math.max(0, ...numbers) + 1}`;
    const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS next FROM services').get().next;
    db.prepare('INSERT INTO services (code, line, name_en, name_he, status, sort) VALUES (?, ?, ?, ?, ?, ?)')
      .run(code, values.line, values.name_en, values.name_he, values.status, sort);
    audit(db, req.user.id, 'service.created', 'services', null, code);
    res.status(201).json(db.prepare('SELECT * FROM services WHERE code = ?').get(code));
  });

  /** Admins only: the list itself is confidential to YMT and SHEPHA. */
  router.get('/shepha-exclusions', requireAdmin, (req, res) => {
    const rows = db.prepare(`SELECT e.name, e.domain, e.registry_number, e.note, e.imported_at, u.display_name AS imported_by_name
      FROM shepha_exclusions e LEFT JOIN users u ON u.id = e.imported_by ORDER BY e.name`).all();
    res.json({ count: rows.length, imported_at: rows.length ? rows[0].imported_at : null, imported_by_name: rows.length ? rows[0].imported_by_name : null, rows });
  });

  /** The Excel file is the complete list: an import replaces the previous one. */
  router.post('/shepha-exclusions', requireAdmin, (req, res) => {
    if (!Array.isArray(req.body.rows)) throw badRequest('rows must be a list');
    if (req.body.rows.length === 0) throw badRequest('The file has no rows');
    if (req.body.rows.length > MAX_EXCLUSION_ROWS) throw badRequest(`At most ${MAX_EXCLUSION_ROWS} rows per import`);
    const rows = req.body.rows.map(exclusionRow);
    replaceExclusions(db, req.user.id, rows);
    res.status(201).json({ count: rows.length });
  });

  // ---------------------------------------------------------- metrics
  /**
   * The outreach report (Tomer's request 6): of the companies I wrote to, how many answered yes, how many no, the
   * response rate, and how the closed ones ended (won, and each close reason). Counted per company, not per message.
   */
  /**
   * How the outreach to one company stands: null when nobody wrote to it, else 'positive' (said yes, talks moved on or
   * it became a client), 'negative' (said no, or closed as not interested / not relevant), 'no_answer' (closed with no
   * reply) or 'waiting'. One rule for the outreach report and the segment analysis.
   */
  const outreachRows = (scopeSql, params) => db.prepare(`SELECT o.id, o.company_id, o.status, d.status AS deal_status, d.stage AS deal_stage, d.close_reason,
      (SELECT COUNT(*) FROM approvals a WHERE a.opportunity_id = o.id AND a.status = 'sent' AND a.kind IN ('first_approach', 'approach_followup')) AS sent
    FROM opportunities o LEFT JOIN deals d ON d.opportunity_id = o.id WHERE ${scopeSql}`).all(...params);
  const replyClasses = db.prepare('SELECT classification FROM replies WHERE company_id = ? AND classification IS NOT NULL');
  function outreachOutcome(row) {
    if (row.sent === 0) return null;
    const classes = replyClasses.all(row.company_id).map((reply) => reply.classification);
    const said = (list) => classes.some((value) => list.includes(value));
    if (said(POSITIVE_REPLIES) || row.deal_status === 'won' || TALKED_STAGES.includes(row.deal_stage)) return 'positive';
    if (said(NEGATIVE_REPLIES) || (row.deal_status === 'lost' && ['not_interested', 'not_relevant'].includes(row.close_reason))) return 'negative';
    return row.deal_status === 'lost' ? 'no_answer' : 'waiting';
  }

  /**
   * The outreach report (Tomer's request 6): of the companies I wrote to, how many answered yes, how many no, the
   * response rate, and how the closed ones ended (won, and each close reason). Counted per company, not per message.
   */
  router.get('/reports/outreach', (req, res) => {
    const scope = parseOptionalEnum(req.query.owner, 'owner', ['me', 'all']) ?? 'me';
    if (scope === 'all' && !isAdmin(req.user)) throw forbidden('Admin role required');
    const rows = outreachRows(`o.status NOT IN ('draft', 'needs_review', 'manual_assignment') ${scope === 'me' ? 'AND o.owner_id = ?' : ''}`, scope === 'me' ? [req.user.id] : []);
    const report = { approached: 0, messages: 0, positive: 0, negative: 0, no_answer: 0, waiting: 0, won: 0, close_reasons: Object.fromEntries(CLOSE_REASONS.map((reason) => [reason, 0])) };
    for (const row of rows) {
      if (row.deal_status === 'won') report.won += 1;
      if (row.deal_status === 'lost' && row.close_reason) report.close_reasons[row.close_reason] += 1;
      const outcome = outreachOutcome(row);
      if (outcome === null) continue;
      report.approached += 1;
      report.messages += row.sent;
      report[outcome] += 1;
    }
    report.response_rate = report.approached === 0 ? null : Math.round(((report.positive + report.negative) / report.approached) * 100);
    res.json(report);
  });

  /**
   * Segments (30.11.2026): which segments are stronger and the companies in each, ranked. The segment is the company's
   * segment field (industry), else its sector. Strength combines the average score, the share approved in review and
   * the share that said yes – each shown, so the ranking can be read; a part with no data yet is left out of the mix.
   */
  router.get('/research/segments', (req, res) => {
    const scope = parseOptionalEnum(req.query.owner, 'owner', ['me', 'all']) ?? 'me';
    if (scope === 'all' && !isAdmin(req.user)) throw forbidden('Admin role required');
    const mine = scope === 'me' ? 'AND o.owner_id = ?' : '';
    const params = scope === 'me' ? [req.user.id] : [];
    const cards = withScores(db.prepare(`${CARD_LIST_SQL} WHERE o.status != 'deferred' AND ${NOT_BLOCKED_SQL} ${mine}`).all(...params), false);
    const outreach = outreachRows(`1 = 1 ${mine}`, params);
    const outcomes = new Map(outreach.map((row) => [row.id, outreachOutcome(row)]));
    const wonIds = new Set(outreach.filter((row) => row.deal_status === 'won').map((row) => row.id));
    const contact = db.prepare('SELECT full_name, job_title FROM contacts WHERE company_id = ? AND opted_out_at IS NULL ORDER BY verified DESC, id LIMIT 1');
    const now = new Date();
    const groups = new Map();
    for (const card of cards) {
      const segment = card.industry && card.industry !== 'unknown' ? card.industry : `sector:${card.sector ?? 'unknown'}`;
      if (!groups.has(segment)) groups.set(segment, []);
      groups.get(segment).push(card);
    }
    const percent = (part, whole) => (whole === 0 ? null : Math.round((part / whole) * 100));
    const segments = [...groups].map(([segment, list]) => {
      const active = list.filter((card) => card.status !== 'rejected');
      const decided = list.filter((card) => ['accepted', 'rejected'].includes(card.status));
      const approached = list.map((card) => outcomes.get(card.id)).filter((outcome) => outcome !== null && outcome !== undefined);
      const avgScore = active.length === 0 ? null : Math.round(active.reduce((sum, card) => sum + card.score, 0) / active.length);
      const approvedPct = percent(decided.filter((card) => card.status === 'accepted').length, decided.length);
      const positivePct = percent(approached.filter((outcome) => outcome === 'positive').length, approached.length);
      const parts = [[avgScore, 0.5], [approvedPct, 0.25], [positivePct, 0.25]].filter(([value]) => value !== null);
      const weight = parts.reduce((sum, [, w]) => sum + w, 0);
      return {
        segment, companies: active.length, rejected: list.length - active.length, avg_score: avgScore, approved_pct: approvedPct,
        positive_pct: positivePct, approached: approached.length,
        won: list.filter((card) => wonIds.has(card.id)).length,
        strength: weight === 0 ? 0 : Math.round(parts.reduce((sum, [value, w]) => sum + value * w, 0) / weight),
        list: active.sort((a, b) => b.score - a.score).map((card) => ({
          id: card.id, company_name: card.company_name, score: card.score, tier: card.tier, status: card.status, mandate_code: card.mandate_code,
          stage: journeyFor(db, findById(db, 'opportunities', card.id), now)?.stage ?? null, outcome: outcomes.get(card.id) ?? null,
          contact: contact.get(card.company_id) ?? null, business_need: card.business_need, target_country: card.target_country,
        })),
      };
    }).sort((a, b) => b.strength - a.strength || b.companies - a.companies);
    res.json(segments);
  });

  router.get('/research/metrics', (req, res) => {
    const range = dateRange(req.query);
    const decisions = db.prepare(`SELECT o.mandate_id,
        COUNT(*) AS reviewed,
        SUM(o.status = 'accepted') AS accepted,
        SUM(o.status = 'rejected') AS rejected,
        SUM(o.status = 'verify') AS verify,
        SUM(o.status = 'deferred') AS deferred,
        SUM(o.decision_reason = 'wrong_market') AS wrong_market,
        SUM(o.decision_reason = 'duplicate') AS rejected_duplicates,
        AVG(o.review_seconds) AS avg_review_seconds
      FROM opportunities o WHERE o.decided_at BETWEEN ? AND ? GROUP BY o.mandate_id`).all(range.fromIso, range.toIso);
    const reasons = db.prepare(`SELECT o.mandate_id, o.decision_reason AS reason, COUNT(*) AS n FROM opportunities o
      WHERE o.status = 'rejected' AND o.decided_at BETWEEN ? AND ? GROUP BY o.mandate_id, o.decision_reason`).all(range.fromIso, range.toIso);
    const runs = db.prepare(`SELECT mandate_id, COUNT(*) AS runs, SUM(cards_created) AS cards_created, SUM(duplicates) AS duplicates,
        SUM(filtered) AS filtered, SUM(cost_usd) AS cost_usd
      FROM research_runs WHERE created_at BETWEEN ? AND ? GROUP BY mandate_id`).all(range.fromIso, range.toIso);
    const pending = db.prepare(`SELECT o.mandate_id, COUNT(*) AS n FROM opportunities o WHERE o.status IN ('draft', 'needs_review') AND ${NOT_BLOCKED_SQL} GROUP BY o.mandate_id`).all();
    // Spec quality measures: why companies were dropped, contacts found wrong or outdated, review time per mandate version.
    const drops = db.prepare(`SELECT r.mandate_id, d.reason, COUNT(*) AS n FROM run_drops d JOIN research_runs r ON r.id = d.run_id
      WHERE d.created_at BETWEEN ? AND ? GROUP BY r.mandate_id, d.reason`).all(range.fromIso, range.toIso);
    const contactChecks = db.prepare(`SELECT o.mandate_id, COUNT(*) AS decided, SUM(p.dismiss_reason = 'wrong_or_outdated') AS wrong
      FROM contact_proposals p JOIN opportunities o ON o.id = p.opportunity_id
      WHERE p.status != 'proposed' AND p.decided_at BETWEEN ? AND ? GROUP BY o.mandate_id`).all(range.fromIso, range.toIso);
    const versions = db.prepare(`SELECT o.mandate_id, v.version, COUNT(*) AS reviewed, AVG(o.review_seconds) AS avg_review_seconds
      FROM opportunities o JOIN mandate_versions v ON v.id = o.mandate_version_id
      WHERE o.decided_at BETWEEN ? AND ? GROUP BY o.mandate_id, v.version ORDER BY v.version`).all(range.fromIso, range.toIso);
    const minutes = (seconds) => (seconds === null ? null : seconds / 60);

    const byMandate = (rows, mandateId) => rows.find((row) => row.mandate_id === mandateId);
    const mandates = db.prepare(`SELECT m.id, m.code, m.name, u.display_name AS owner_name FROM mandates m
      LEFT JOIN users u ON u.id = m.owner_id ORDER BY m.code`).all();
    const rows = [...mandates, { id: null, code: null, name: null, owner_name: null }].map((mandate) => {
      const decided = byMandate(decisions, mandate.id);
      const run = byMandate(runs, mandate.id);
      const accepted = decided ? decided.accepted : 0;
      const cost = run ? run.cost_usd : 0;
      return {
        mandate_id: mandate.id, code: mandate.code, name: mandate.name, owner_name: mandate.owner_name,
        reviewed: decided ? decided.reviewed : 0, accepted, rejected: decided ? decided.rejected : 0,
        verify: decided ? decided.verify : 0, deferred: decided ? decided.deferred : 0,
        acceptance_rate: decided && decided.reviewed > 0 ? accepted / decided.reviewed : null,
        wrong_market: decided ? decided.wrong_market : 0,
        duplicates: (run ? run.duplicates : 0) + (decided ? decided.rejected_duplicates : 0),
        avg_review_minutes: decided ? minutes(decided.avg_review_seconds) : null,
        reject_reasons: Object.fromEntries(reasons.filter((r) => r.mandate_id === mandate.id).map((r) => [r.reason, r.n])),
        runs: run ? run.runs : 0, cards_created: run ? run.cards_created : 0, filtered: run ? run.filtered : 0,
        cost_usd: cost, cost_per_accepted: accepted > 0 ? cost / accepted : null,
        pending: (byMandate(pending, mandate.id) ?? { n: 0 }).n,
        drop_reasons: Object.fromEntries(drops.filter((d) => d.mandate_id === mandate.id).map((d) => [d.reason, d.n])),
        contacts_decided: (byMandate(contactChecks, mandate.id) ?? { decided: 0 }).decided,
        contacts_wrong: (byMandate(contactChecks, mandate.id) ?? { wrong: 0 }).wrong,
        review_minutes_by_version: versions.filter((v) => v.mandate_id === mandate.id)
          .map((v) => ({ version: v.version, reviewed: v.reviewed, avg_review_minutes: minutes(v.avg_review_seconds) })),
      };
    }).filter((row) => row.mandate_id !== null || row.reviewed > 0 || row.pending > 0 || Object.keys(row.drop_reasons).length > 0);
    res.json({ from: range.from, to: range.to, rows });
  });

  // ---------------------------------------------------------- AI settings and budget
  function aiStatus() {
    const tasks = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'ai_tasks'").get().value);
    const prices = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'ai_prices'").get().value);
    return {
      budget: budgetStatus(db), tasks, prices, providers: ai.configuredProviders(),
      problems: Object.fromEntries(AI_TASKS.map((task) => [task, ai.problem(task)])),
    };
  }

  router.get('/research/ai', (req, res) => res.json(aiStatus()));

  router.patch('/research/ai', requireAdmin, (req, res) => {
    const values = parseBody(AI_SETTINGS_SPEC, req.body, { partial: true });
    transaction(db, () => {
      if (values.ai_monthly_cap_usd !== undefined && values.ai_monthly_cap_usd !== null) {
        db.prepare("UPDATE settings SET value = ? WHERE key = 'ai_monthly_cap_usd'").run(String(values.ai_monthly_cap_usd));
      }
      const tasks = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'ai_tasks'").get().value);
      for (const task of AI_TASKS) {
        for (const part of ['provider', 'model']) {
          const value = values[`${task}_${part}`];
          if (value === undefined) continue;
          if (value === null) throw badRequest(`${task}_${part} cannot be empty`);
          tasks[task][part] = value;
        }
      }
      db.prepare("UPDATE settings SET value = ? WHERE key = 'ai_tasks'").run(JSON.stringify(tasks));
    });
    requeueWaiting(db); // a higher cap releases runs that were waiting for budget
    audit(db, req.user.id, 'ai.settings_updated', 'settings', null, Object.keys(values).join(','));
    res.json(aiStatus());
  });

  router.put('/research/ai/prices/:model', requireAdmin, (req, res) => {
    const model = req.params.model;
    if (!/^[a-z0-9][a-z0-9.-]{1,79}$/.test(model)) throw badRequest('model must be a model id such as claude-sonnet-5-5');
    const price = parseBody(PRICE_SPEC, req.body);
    const prices = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'ai_prices'").get().value);
    prices[model] = price;
    db.prepare("UPDATE settings SET value = ? WHERE key = 'ai_prices'").run(JSON.stringify(prices));
    audit(db, req.user.id, 'ai.price_updated', 'settings', null, model);
    res.json(aiStatus());
  });

  return router;
}
