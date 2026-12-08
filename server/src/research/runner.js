// Executes one research run and one calibration. Every AI result is validated; only cited facts are stored;
// every card is a draft for its owner. Nothing is sent to anyone.

import { insert, update, findById, transaction, nowIso, audit } from '../db.js';
import { BudgetError } from '../ai/service.js';
import { findExistingCompany, normalizeDomain, normalizeUrl, normalizeName } from './classification.js';
import { assignOpportunity, isStale } from './assign.js';
import { findExclusion } from './exclusions.js';
import { findBlock, blockedNames } from './blocked.js';
import { isStrongTrigger } from './score.js';
import { loadServices } from './catalogue.js';
import { contactKeywordsFor, marketOf } from './spec.js';
import { loadMandates, findVersion } from './mandates.js';
import { entriesPerRun, pickEntries, recordChecks, matchEntry } from './watchLists.js';
import {
  discoverRequest, parseCandidates, parseCandidate, classifyRequest, parseClassification, judgeRequest, parseJudgement,
  InvalidResultError, contactsRequest, parseContacts, parseContact, parseCompanyRoutes, MAX_CONTACTS, SEARCH_ROUNDS,
} from './tasks.js';

const DAY_MS = 86400000;
// Every company already in the CRM is skipped by the search (30.11.2026); the cap only guards the prompt's size.
const KNOWN_COMPANIES_IN_PROMPT = 3000;
// Candidates one search round may return beyond what the run still needs, to make up for ones that fail checks.
export const EXTRA_CANDIDATES = 3;

const COMPANY_COLUMNS = ['parent_company', 'business_unit', 'israel_connection', 'incorporation_country', 'hq_country', 'model_primary',
  'model_secondary', 'sector', 'subsector', 'employees_min', 'employees_max', 'employees_as_of', 'revenue_usd_min', 'revenue_usd_max',
  'revenue_fiscal_year', 'revenue_basis', 'revenue_original', 'ownership', 'export_proof', 'registry_number', 'description'];
// Decision 3 (24.11): "enters from 10 employees when revenue is unknown" applies to mandates without an employee range.
const MIN_EMPLOYEES_WITHOUT_RANGE = 10;
// Market statuses that make the company the wrong buyer for an entry mandate (decision 5).
const ESTABLISHED_STATUSES = ['established', 'main_market'];

/** "Name (domain)": how the search is told which companies to skip. */
function skipName(name, website) {
  const domain = normalizeDomain(website);
  return domain ? `${name} (${domain})` : name;
}

function knownCompanyNames(db) {
  return db.prepare('SELECT name, website FROM companies ORDER BY id DESC LIMIT ?').all(KNOWN_COMPANIES_IN_PROMPT)
    .map((row) => skipName(row.name, row.website));
}

/** Every company a search is told to skip: those already in the CRM and those on the "Don't suggest" list. */
export function skippedCompanies(db) {
  return [...new Set([...knownCompanyNames(db), ...blockedNames(db)])];
}

/** The date the search counts back from (LinkedIn shows "2w", "3mo"). */
export function isoDay(now) {
  return now.toISOString().slice(0, 10);
}

/** The oldest publication date a search accepts: `freshnessDays` before `now`. */
export function publishedAfterFor(freshnessDays, now) {
  return isoDay(new Date(now.getTime() - freshnessDays * DAY_MS));
}

/** The stored source for a URL (one row per canonical URL). */
export function upsertSource(db, { url, title, publishedOn, kind }) {
  const canonical = normalizeUrl(url);
  const existing = db.prepare('SELECT id FROM sources WHERE url = ?').get(canonical);
  if (existing) return existing.id;
  return insert(db, 'sources', { url: canonical, title, published_on: publishedOn, kind });
}

function exactValue(min, max) {
  return min !== null && min === max ? min : null;
}

/** New company from a classification, or fill only the empty columns of an existing one (never overwrite). */
function saveCompany(db, existing, candidate, classified) {
  const values = Object.fromEntries(COMPANY_COLUMNS.map((column) => [column, classified[column]]));
  values.customer_types = JSON.stringify(classified.customer_types);
  values.customer_markets = JSON.stringify(classified.customer_markets);
  if (!existing) {
    return insert(db, 'companies', {
      ...values,
      name: classified.entity_name ?? candidate.companyName,
      industry: classified.subsector ?? classified.sector ?? 'unknown',
      country: classified.hq_country ?? 'unknown',
      website: candidate.website ?? classified.website,
      employee_count: exactValue(classified.employees_min, classified.employees_max),
      annual_revenue_usd: exactValue(classified.revenue_usd_min, classified.revenue_usd_max),
      origin: 'research',
    });
  }
  const current = findById(db, 'companies', existing.id);
  const fill = {};
  for (const [column, value] of Object.entries(values)) {
    const empty = current[column] === null || current[column] === '[]';
    if (empty && value !== null && value !== '[]') fill[column] = value;
  }
  if (Object.keys(fill).length > 0) update(db, 'companies', existing.id, { ...fill, updated_at: nowIso() });
  return existing.id;
}

/** True when this company already has this initiative (same source, or an open card for the same need and country). */
function isKnownInitiative(db, companyId, candidate) {
  const sameSource = db.prepare(`SELECT 1 FROM opportunities o JOIN sources s ON s.id = o.evidence_source_id
    WHERE o.company_id = ? AND s.url = ?`).get(companyId, normalizeUrl(candidate.sourceUrl));
  if (sameSource) return true;
  return Boolean(db.prepare(`SELECT 1 FROM opportunities WHERE company_id = ? AND need_type = ? AND lower(target_country) = lower(?)
    AND status IN ('draft', 'needs_review', 'manual_assignment', 'accepted', 'verify')`).get(companyId, candidate.needType, candidate.targetCountry));
}

/** Queue (or re-queue) the decision-maker search for a card. Spec step 5: it runs before the review, for every new card. */
export function queueContactSearch(db, opportunityId, userId) {
  const existing = db.prepare('SELECT id, status FROM contact_searches WHERE opportunity_id = ?').get(opportunityId);
  if (!existing) {
    insert(db, 'contact_searches', { opportunity_id: opportunityId, requested_by: userId });
    return;
  }
  if (existing.status === 'queued' || existing.status === 'running') return;
  update(db, 'contact_searches', existing.id, { status: 'queued', error: null, requested_by: userId, finished_at: null });
}

/** The run log of a company that did not become a card. */
function recordDrop(db, runId, candidate, reason, detail = null) {
  insert(db, 'run_drops', {
    run_id: runId, company_name: candidate.companyName, website: candidate.website ?? null, reason, detail, source_url: candidate.sourceUrl ?? null,
  });
  return 'filtered';
}

function knownSize(min, max) {
  return max ?? min;
}

/**
 * New companies only (the bank keeps its companies whatever the threshold): below the mandate's minimum they do not enter;
 * between the minimum and the revenue floor they enter only with a strong trigger, flagged "below floor".
 * Returns { drop: reason | null, belowFloor: boolean }.
 */
export function sizeGate(version, company, judgement, evidenceDate, now) {
  const revenue = knownSize(company.revenue_usd_min, company.revenue_usd_max);
  if (revenue !== null) {
    if (version.revenue_min_usd !== null && revenue < version.revenue_min_usd) return { drop: 'below_minimum', belowFloor: false };
    if (version.revenue_floor_usd !== null && revenue < version.revenue_floor_usd) {
      const strong = isStrongTrigger({ trigger_kind: judgement.triggerKind, trigger_live: null, evidence_date: evidenceDate }, now);
      return strong ? { drop: null, belowFloor: true } : { drop: 'below_floor', belowFloor: false };
    }
    return { drop: null, belowFloor: false };
  }
  const employees = knownSize(company.employees_min, company.employees_max);
  const minimum = version.employees_min ?? MIN_EMPLOYEES_WITHOUT_RANGE;
  if (employees !== null && employees < minimum) return { drop: 'below_minimum', belowFloor: false };
  return { drop: null, belowFloor: false };
}

function targetMarketEntry(markets, targetCountry) {
  const market = marketOf(targetCountry);
  return market ? markets.find((entry) => entry.market === market) : undefined;
}

/**
 * The disqualifiers of the spec (no Israeli connection, no proven export) and the market rule of decision 5
 * (own presence or largest market in the target country). Returns { reason, detail } or null.
 */
export function disqualify(profile, markets, targetCountry) {
  if (profile.israel_connection === 'none') return { reason: 'no_israeli_connection', detail: null };
  if (profile.export_proof === 'none') return { reason: 'no_export', detail: null };
  const entry = targetMarketEntry(markets, targetCountry);
  if (entry && ESTABLISHED_STATUSES.includes(entry.status)) {
    return { reason: 'already_established', detail: `${entry.market}: ${entry.status}${entry.note ? ` – ${entry.note}` : ''}` };
  }
  return null;
}

function hasRejection(db, companyId) {
  return Boolean(db.prepare("SELECT 1 FROM opportunities WHERE company_id = ? AND status = 'rejected'").get(companyId));
}

function saveMarkets(db, companyId, markets) {
  const existing = db.prepare('SELECT id, status FROM company_markets WHERE company_id = ? AND market = ?');
  for (const entry of markets) {
    const row = existing.get(companyId, entry.market);
    if (row && entry.status === 'unknown' && row.status !== 'unknown') continue; // never replace a sourced status with "unknown"
    const sourceId = entry.sourceUrl ? upsertSource(db, { url: entry.sourceUrl, title: null, publishedOn: null, kind: 'web' }) : null;
    const values = { status: entry.status, fit: entry.fit, note: entry.note, source_id: sourceId, checked_at: nowIso() };
    if (row) update(db, 'company_markets', row.id, values);
    else insert(db, 'company_markets', { company_id: companyId, market: entry.market, ...values });
  }
}

function saveAliases(db, companyId, names, sourceUrl) {
  const add = db.prepare('INSERT OR IGNORE INTO company_aliases (company_id, name, name_key, source_url) VALUES (?, ?, ?, ?)');
  for (const name of names) {
    const key = normalizeName(name);
    if (key) add.run(companyId, name, key, sourceUrl);
  }
}

/** Classify the candidate's company; every value needs a source from the search, the classification or the evidence. */
async function classifyCompany(ai, { run, candidate, searchSources, now }) {
  const result = await ai.call('classify', classifyRequest(candidate), { runId: run.id, now });
  const allowed = new Set([...searchSources, ...result.sources.map((s) => normalizeUrl(s.url)), normalizeUrl(candidate.sourceUrl)]);
  const classified = parseClassification(result.input, (url) => URL.canParse(url) && allowed.has(normalizeUrl(url)));
  return { ...classified, sourceTitles: new Map(result.sources.map((s) => [normalizeUrl(s.url), s.title])) };
}

/** The agent's recommendation for the company against the mandate, on this evidence. */
async function judgeCompany(ai, { run, runMandate, services, name, classified, candidate, now }) {
  const result = await ai.call('judge', judgeRequest({
    mandate: runMandate, version: runMandate.version, company: { name, ...classified.company, markets: classified.markets }, services,
    evidence: { url: candidate.sourceUrl, date: candidate.publishedOn, quote: candidate.quote, businessNeed: candidate.businessNeed, targetCountry: candidate.targetCountry },
  }), { runId: run.id, now });
  return parseJudgement(result.input, services.map((service) => service.code));
}

/** Cited facts, other names and market statuses of a classification. Call inside a transaction. */
function saveFindings(db, companyId, classified, runId) {
  for (const fact of classified.facts) {
    const sourceId = upsertSource(db, { url: fact.sourceUrl, title: classified.sourceTitles.get(normalizeUrl(fact.sourceUrl)) ?? null, publishedOn: null, kind: 'web' });
    insert(db, 'facts', { company_id: companyId, field: fact.field, value: fact.value, source_id: sourceId, quote: fact.quote, entity_covered: fact.entityCovered, run_id: runId });
  }
  saveAliases(db, companyId, classified.otherNames, (classified.facts.find((fact) => fact.field === 'other_names') ?? { sourceUrl: null }).sourceUrl);
  saveMarkets(db, companyId, classified.markets);
}

/** The first reported initiative that belongs to the card's company, is backed by the search and fresh enough – or null. */
function freshInitiative(db, card, rawCandidates, listed, searchSources, freshnessDays, now) {
  const usedByOtherCard = db.prepare(`SELECT 1 FROM opportunities o JOIN sources s ON s.id = o.evidence_source_id
    WHERE o.company_id = ? AND o.id != ? AND s.url = ?`);
  for (const raw of rawCandidates) {
    let candidate;
    try {
      candidate = parseCandidate(raw, now);
    } catch (error) {
      if (!(error instanceof InvalidResultError)) throw error;
      continue; // one malformed answer does not stop the card's research
    }
    const ok = matchEntry(listed, candidate) !== null && searchSources.has(normalizeUrl(candidate.sourceUrl))
      && !isStale(candidate.publishedOn, freshnessDays, now) && !usedByOtherCard.get(card.company_id, card.id, normalizeUrl(candidate.sourceUrl));
    if (ok) return candidate;
  }
  return null;
}

/**
 * "Run agent" on one card: look for a fresh, dated initiative of its company, classify the company again and judge it
 * against the card's agent, then update the same card (new evidence when found; the company's empty fields filled and
 * new facts added; the agent's verdict, trigger and service replaced) and search for decision makers again.
 * Unlike a search run it never drops the company: the reviewer sees the new verdict on the card.
 */
async function researchCard(db, ai, { run, runMandate, services, publishedAfter, now, stats }) {
  const card = findById(db, 'opportunities', run.opportunity_id);
  const company = findById(db, 'companies', card.company_id);
  const evidence = findById(db, 'sources', card.evidence_source_id);
  const listed = [{ name: company.name, website: company.website, domain: normalizeDomain(company.website) }];
  const discovery = await ai.call('discover', discoverRequest({
    mandate: runMandate, version: runMandate.version, batchSize: 1, knownCompanies: [], publishedAfter, today: isoDay(now), watchCompanies: listed,
  }), { runId: run.id, now });
  stats.companies_checked = 1;
  const searchSources = new Set(discovery.sources.map((s) => normalizeUrl(s.url)));
  const fresh = freshInitiative(db, card, parseCandidates(discovery.input), listed, searchSources, runMandate.freshness_days, now);
  stats.candidates_found = fresh ? 1 : 0;
  const candidate = fresh ?? {
    companyName: company.name, website: company.website, sourceUrl: evidence.url, quote: card.evidence_quote, publishedOn: card.evidence_date,
    businessNeed: card.business_need, targetCountry: card.target_country, needType: card.need_type,
  };

  const classified = await classifyCompany(ai, { run, candidate, searchSources, now });
  const judgement = await judgeCompany(ai, { run, runMandate, services, name: company.name, classified, candidate, now });
  const flags = JSON.parse(card.flags).filter((flag) => flag !== 'weak_evidence');
  transaction(db, () => {
    saveCompany(db, company, candidate, classified.company);
    saveFindings(db, company.id, classified, run.id);
    const evidenceChange = fresh === null ? {} : {
      evidence_source_id: upsertSource(db, { url: fresh.sourceUrl, title: fresh.sourceTitle, publishedOn: fresh.publishedOn, kind: fresh.sourceKind }),
      evidence_date: fresh.publishedOn, evidence_quote: fresh.quote, business_need: fresh.businessNeed, need_type: fresh.needType,
      target_country: fresh.targetCountry, relationship_role: fresh.relationshipRole, trigger_live: null, trigger_checked_at: null,
    };
    update(db, 'opportunities', card.id, {
      ...evidenceChange,
      verdict: judgement.verdict, verdict_reason: judgement.reason, reason_to_act: judgement.reasonToAct,
      proposed_service: judgement.proposedService ?? card.proposed_service, trigger_kind: judgement.triggerKind,
      trigger_strength: judgement.triggerStrength, subsector_fit: judgement.subsectorFit, service_code: judgement.serviceCode,
      unknowns: JSON.stringify([...new Set([...classified.unknowns, ...judgement.unknowns])]),
      flags: JSON.stringify(judgement.verdict === 'weak' ? [...flags, 'weak_evidence'] : flags),
    });
    queueContactSearch(db, card.id, run.requested_by);
  });
}

/**
 * Classify, judge and store one candidate. Returns 'created' | 'duplicate' | 'filtered'.
 * AI calls happen before the database transaction, so a failed call never leaves half a card.
 */
async function processCandidate(db, ai, { run, runMandate, mandates, candidate, searchSources, services, now }) {
  // Step 2, before any AI cost: SHEPHA's exclusion list and the company bank.
  if (findExclusion(db, { name: candidate.companyName, website: candidate.website })) return recordDrop(db, run.id, candidate, 'shepha_exclusion');
  if (findBlock(db, { name: candidate.companyName, website: candidate.website })) return recordDrop(db, run.id, candidate, 'ymt_blocked');
  const foundFirst = findExistingCompany(db, { website: candidate.website, name: candidate.companyName, hqCountry: 'Israel' });
  if (foundFirst && isKnownInitiative(db, foundFirst.company.id, candidate)) return 'duplicate';

  // Steps 3–4: classify and verify, with a cited source for every value.
  const classified = await classifyCompany(ai, { run, candidate, searchSources, now });
  const profile = classified.company;
  const identity = {
    name: profile.entity_name ?? candidate.companyName, website: candidate.website ?? profile.website,
    registryNumber: profile.registry_number, otherNames: classified.otherNames,
  };

  if (findExclusion(db, identity)) return recordDrop(db, run.id, candidate, 'shepha_exclusion');
  if (findBlock(db, { name: identity.name, website: identity.website, otherNames: identity.otherNames })) return recordDrop(db, run.id, candidate, 'ymt_blocked');
  const disqualified = disqualify(profile, classified.markets, candidate.targetCountry);
  if (disqualified) return recordDrop(db, run.id, candidate, disqualified.reason, disqualified.detail);
  const marketEntry = targetMarketEntry(classified.markets, candidate.targetCountry);
  const found = foundFirst ?? findExistingCompany(db, { ...identity, hqCountry: profile.hq_country ?? 'Israel' });
  if (found && isKnownInitiative(db, found.company.id, candidate)) return 'duplicate';

  // Step 6: recommendation against the mandate.
  const judgement = await judgeCompany(ai, { run, runMandate, services, name: identity.name, classified, candidate, now });
  if (judgement.verdict === 'no_match') return recordDrop(db, run.id, candidate, 'not_a_match', judgement.reason);
  const size = found ? { drop: null, belowFloor: false } : sizeGate(runMandate.version, profile, judgement, candidate.publishedOn, now);
  if (size.drop) return recordDrop(db, run.id, candidate, size.drop);

  const assignment = assignOpportunity({
    runMandate, mandates, company: profile, verdict: judgement.verdict,
    opportunity: { targetCountry: candidate.targetCountry, needType: candidate.needType },
  });
  const flags = [
    ...assignment.flags,
    ...(found && found.match === 'name' ? ['possible_duplicate'] : []),
    ...(size.belowFloor ? ['below_floor'] : []),
    ...(marketEntry && marketEntry.status === 'distributor' && judgement.verdict !== 'defer' ? ['lower_priority'] : []),
    ...(found && hasRejection(db, found.company.id) ? ['rejected_before'] : []),
  ];

  transaction(db, () => {
    const companyId = saveCompany(db, found ? found.company : null, candidate, profile);
    const evidenceSourceId = upsertSource(db, { url: candidate.sourceUrl, title: candidate.sourceTitle, publishedOn: candidate.publishedOn, kind: candidate.sourceKind });
    saveFindings(db, companyId, classified, run.id);
    const id = insert(db, 'opportunities', {
      company_id: companyId, mandate_id: assignment.mandateId, mandate_version_id: assignment.versionId, run_id: run.id,
      owner_id: assignment.ownerId, relationship_role: candidate.relationshipRole, target_country: candidate.targetCountry,
      need_type: candidate.needType, business_need: candidate.businessNeed, evidence_source_id: evidenceSourceId,
      evidence_date: candidate.publishedOn, evidence_quote: candidate.quote, verdict: judgement.verdict, verdict_reason: judgement.reason,
      reason_to_act: judgement.reasonToAct, proposed_service: judgement.proposedService ?? runMandate.version.proposed_service,
      trigger_kind: judgement.triggerKind, trigger_strength: judgement.triggerStrength, subsector_fit: judgement.subsectorFit,
      service_code: judgement.serviceCode, originator: `agent:${runMandate.code}`,
      unknowns: JSON.stringify([...new Set([...classified.unknowns, ...judgement.unknowns])]), flags: JSON.stringify(flags),
      status: assignment.status,
    });
    queueContactSearch(db, id, run.requested_by);
  });
  return 'created';
}

function finishRun(db, runId, values) {
  const cost = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM ai_usage WHERE run_id = ?').get(runId).total;
  update(db, 'research_runs', runId, { ...values, cost_usd: cost, finished_at: nowIso() });
}

/**
 * Check and store one search round's candidates until the run has its companies. Every company looked at is added to
 * `checked` (as the search's skip list names it), whatever the outcome; the counts go to `stats`.
 */
async function processCandidates(db, ai, { run, runMandate, mandates, services, watched, rawCandidates, searchSources, checked, stats, now }) {
  for (const raw of rawCandidates) {
    if (stats.cards_created >= run.batch_size) break;
    let outcome;
    try {
      // A result that breaks the contract is counted and skipped; it must not stop the rest of the batch.
      // Only InvalidResultError is handled here: AI, budget and database errors still stop the run.
      const parsed = parseCandidate(raw, now);
      const name = skipName(parsed.companyName, parsed.website);
      const seen = checked.has(name); // the search named it again although this run already checked it: no second AI cost
      checked.add(name);
      const entry = watched === null ? null : matchEntry(watched, parsed);
      // Watch-list runs report listed companies only; the listed website fills in when the search gave none.
      const candidate = entry && !parsed.website ? { ...parsed, website: entry.website } : parsed;
      const listed = watched === null || entry !== null;
      const verifiable = searchSources.has(normalizeUrl(candidate.sourceUrl)); // else the URL may be invented
      if (seen) outcome = 'duplicate';
      else if (!listed) outcome = 'filtered';
      else if (!verifiable) outcome = recordDrop(db, run.id, candidate, 'unverifiable_source');
      else if (isStale(candidate.publishedOn, runMandate.freshness_days, now)) outcome = recordDrop(db, run.id, candidate, 'stale', candidate.publishedOn);
      else outcome = await processCandidate(db, ai, { run, runMandate, mandates, candidate, searchSources, services, now });
    } catch (error) {
      if (!(error instanceof InvalidResultError)) throw error;
      const name = typeof raw.company_name === 'string' && raw.company_name.trim() !== '' ? raw.company_name.trim() : 'unknown';
      if (name !== 'unknown') checked.add(name);
      outcome = recordDrop(db, run.id, { companyName: name, website: null, sourceUrl: null }, 'invalid_result', error.message);
    }
    if (outcome === 'created') stats.cards_created += 1;
    if (outcome === 'duplicate') stats.duplicates += 1;
    if (outcome === 'filtered') stats.filtered += 1;
  }
}

/** Run one queued research run to the end. Budget exhaustion pauses it ('waiting_budget'); other errors fail it. */
export async function executeRun(db, ai, runId, now = new Date()) {
  const run = findById(db, 'research_runs', runId);
  update(db, 'research_runs', runId, { status: 'running', started_at: nowIso(), error: null });
  // A run the monthly cap paused starts again from its first round; the cards it already made count towards its size.
  const made = db.prepare('SELECT COUNT(*) AS n FROM opportunities WHERE run_id = ?').get(runId).n;
  const stats = { candidates_found: 0, cards_created: made, duplicates: 0, filtered: 0, companies_checked: 0 };

  try {
    const mandates = loadMandates(db);
    const base = mandates.find((m) => m.id === run.mandate_id);
    if (!base) throw new Error(`Mandate #${run.mandate_id} not found`);
    const runMandate = { ...base, version: findVersion(db, run.mandate_version_id) };
    const services = loadServices(db);
    const publishedAfter = publishedAfterFor(base.freshness_days, now);

    if (run.opportunity_id !== null) {
      await researchCard(db, ai, { run, runMandate, services, publishedAfter, now, stats });
      finishRun(db, runId, { ...stats, status: 'done' });
      return;
    }
    const watched = run.watch_list_id === null ? null : pickEntries(db, run.watch_list_id, base.id, entriesPerRun(run.batch_size));
    if (watched !== null && watched.length === 0) throw new Error('The watch list has no companies the agents may check (the rest are on the "Don\'t suggest" list)');
    // An open search tries up to three rounds (web, LinkedIn, web) until the run has its companies; a watch-list check is one.
    const rounds = watched === null ? SEARCH_ROUNDS.length : 1;
    const checked = new Set(); // every company this run looked at: later rounds skip them
    for (let round = 1; round <= rounds && stats.cards_created < run.batch_size; round += 1) {
      const needed = run.batch_size - stats.cards_created;
      const discovery = await ai.call('discover', discoverRequest({
        mandate: runMandate, version: runMandate.version, batchSize: needed, publishedAfter, today: isoDay(now), watchCompanies: watched, round,
        knownCompanies: [...new Set([...skippedCompanies(db), ...checked])],
      }), { runId, now });
      if (watched !== null) {
        recordChecks(db, watched, base.id, runId, now); // checked even when nothing was found, so the rotation moves on
        stats.companies_checked = watched.length;
      }
      const rawCandidates = parseCandidates(discovery.input).slice(0, needed + EXTRA_CANDIDATES);
      stats.candidates_found += rawCandidates.length;
      const searchSources = new Set(discovery.sources.map((source) => normalizeUrl(source.url)));
      await processCandidates(db, ai, { run, runMandate, mandates, services, watched, rawCandidates, searchSources, checked, stats, now });
    }
    finishRun(db, runId, { ...stats, status: 'done' });
  } catch (error) {
    const status = error instanceof BudgetError ? 'waiting_budget' : 'failed';
    finishRun(db, runId, { ...stats, status, error: error.message });
    audit(db, null, `research.run_${status}`, 'research_runs', runId, error.message);
  }
}

// ------------------------------------------------------------------ calibration

function inScope(version, opportunity) {
  return version.target_countries.some((c) => c.toLowerCase() === opportunity.target_country.toLowerCase())
    && version.need_types.includes(opportunity.need_type);
}

function isCorrect(label, row) {
  const selected = row.inScope && row.verdict !== 'no_match';
  return label === 'good' ? selected : !selected;
}

/** Judge every saved example with both versions and store the before/after rows. */
export async function executeCalibration(db, ai, calibrationId, now = new Date()) {
  const calibration = findById(db, 'calibrations', calibrationId);
  update(db, 'calibrations', calibrationId, { status: 'running', error: null });
  try {
    const mandate = findById(db, 'mandates', calibration.mandate_id);
    const versions = { before: findVersion(db, calibration.from_version_id), after: findVersion(db, calibration.to_version_id) };
    const services = loadServices(db);
    const examples = db.prepare(`SELECT e.label, e.note, o.*, c.name AS company_name, c.israel_connection, c.sector, c.employees_min,
        c.employees_max, c.revenue_usd_min, c.revenue_usd_max, s.url AS evidence_url
      FROM calibration_examples e JOIN opportunities o ON o.id = e.opportunity_id
      JOIN companies c ON c.id = o.company_id JOIN sources s ON s.id = o.evidence_source_id
      WHERE e.mandate_id = ? ORDER BY e.id`).all(calibration.mandate_id);

    const rows = [];
    for (const example of examples) {
      const result = {};
      for (const [side, version] of Object.entries(versions)) {
        const reuse = side === 'before' && example.mandate_version_id === version.id && example.verdict !== null;
        let verdict = example.verdict;
        if (!reuse) {
          const judged = await ai.call('judge', judgeRequest({
            mandate, version, services, company: { name: example.company_name, ...example },
            evidence: { url: example.evidence_url, date: example.evidence_date, quote: example.evidence_quote, businessNeed: example.business_need, targetCountry: example.target_country },
          }), { calibrationId, now });
          verdict = parseJudgement(judged.input, services.map((service) => service.code)).verdict;
        }
        result[side] = { verdict, inScope: inScope(version, example) };
      }
      rows.push({
        opportunity_id: example.id, company: example.company_name, label: example.label,
        before: { ...result.before, correct: isCorrect(example.label, result.before) },
        after: { ...result.after, correct: isCorrect(example.label, result.after) },
      });
    }
    const cost = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM ai_usage WHERE calibration_id = ?').get(calibrationId).total;
    update(db, 'calibrations', calibrationId, { status: 'done', rows: JSON.stringify(rows), cost_usd: cost, finished_at: nowIso() });
  } catch (error) {
    const status = error instanceof BudgetError ? 'waiting_budget' : 'failed';
    update(db, 'calibrations', calibrationId, { status, error: error.message, finished_at: nowIso() });
  }
}

// ------------------------------------------------------------------ decision makers (Release 2)

/**
 * Store people as decision-maker proposals on a card, for the owner to confirm. People already at the company (contacts
 * or earlier proposals, by name) are skipped. Returns how many were added.
 * @param {{ fullName: string, jobTitle: string|null, email: string|null, linkedinUrl: string|null, sourceUrl: string, quote: string }[]} people
 * @param {'web'|'list'} sourceKind web = found by the AI's search; list = from a data provider (Apollo, Lusha)
 */
export function proposeContacts(db, opportunity, people, sourceKind) {
  const known = new Set([
    ...db.prepare('SELECT full_name FROM contacts WHERE company_id = ?').all(opportunity.company_id).map((c) => normalizeName(c.full_name)),
    ...db.prepare('SELECT name_key FROM contact_proposals WHERE company_id = ?').all(opportunity.company_id).map((p) => p.name_key),
  ]);
  let added = 0;
  for (const person of people) {
    const nameKey = normalizeName(person.fullName);
    if (nameKey === '' || known.has(nameKey)) continue;
    known.add(nameKey);
    const sourceId = upsertSource(db, { url: person.sourceUrl, title: null, publishedOn: null, kind: sourceKind });
    insert(db, 'contact_proposals', {
      opportunity_id: opportunity.id, company_id: opportunity.company_id, full_name: person.fullName, name_key: nameKey, job_title: person.jobTitle ?? '',
      email: person.email, linkedin_url: person.linkedinUrl, source_id: sourceId, quote: person.quote,
    });
    added += 1;
  }
  return added;
}

const ROUTE_COLUMNS = { email: 'general_email', phone: 'general_phone', linkedinPageUrl: 'linkedin_page_url', contactPageUrl: 'contact_page_url' };

/** Fill the company's empty general routes (never overwrite what staff or an earlier search stored). */
function saveCompanyRoutes(db, company, routes) {
  const fill = {};
  for (const [field, column] of Object.entries(ROUTE_COLUMNS)) {
    if (routes[field] !== null && company[column] === null) fill[column] = routes[field];
  }
  if (Object.keys(fill).length === 0) return;
  if ((fill.general_email || fill.general_phone) && routes.sourceUrl) fill.routes_source_url = routes.sourceUrl;
  update(db, 'companies', company.id, { ...fill, updated_at: nowIso() });
}

/** Search for decision makers of an accepted card and store them as proposals for the owner to confirm. */
export async function executeContactSearch(db, ai, searchId, now = new Date()) {
  const search = findById(db, 'contact_searches', searchId);
  update(db, 'contact_searches', searchId, { status: 'running', error: null });
  try {
    const opportunity = findById(db, 'opportunities', search.opportunity_id);
    const company = findById(db, 'companies', opportunity.company_id);
    const evidence = findById(db, 'sources', opportunity.evidence_source_id);
    const mandate = opportunity.mandate_id ? findById(db, 'mandates', opportunity.mandate_id) : null;
    const keywords = contactKeywordsFor(mandate ? mandate.code : null);
    const result = await ai.call('contacts', contactsRequest({ company, opportunity, proposedService: opportunity.proposed_service, keywords }), { contactSearchId: searchId, now });
    const allowed = new Set([...result.sources.map((s) => normalizeUrl(s.url)), normalizeUrl(evidence.url)]);
    const isAllowed = (url) => URL.canParse(url) && allowed.has(normalizeUrl(url));
    const people = [];
    for (const raw of parseContacts(result.input).slice(0, MAX_CONTACTS)) {
      try {
        people.push(parseContact(raw, isAllowed)); // a person without a usable source is skipped, not the whole search
      } catch (error) {
        if (!(error instanceof InvalidResultError)) throw error;
      }
    }
    const found = proposeContacts(db, opportunity, people, 'web');
    saveCompanyRoutes(db, company, parseCompanyRoutes(result.input, isAllowed, normalizeDomain(company.website)));
    const cost = db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM ai_usage WHERE contact_search_id = ?').get(searchId).total;
    update(db, 'contact_searches', searchId, { status: 'done', found, cost_usd: cost, finished_at: nowIso() });
  } catch (error) {
    const status = error instanceof BudgetError ? 'waiting_budget' : 'failed';
    update(db, 'contact_searches', searchId, { status, error: error.message, finished_at: nowIso() });
  }
}
