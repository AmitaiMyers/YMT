// One agent's whole prompt as a Markdown file (08.12.2026), to read or analyse outside the CRM: its settings, how a run
// works, and the exact text each AI step receives. The prompts come from the same builders a run uses (tasks.js), so the
// file matches what the agent is sent. Nothing runs and nothing is stored.

import { MIN_RUN_BATCH, MAX_RUN_BATCH } from '../constants.js';
import { discoverRequest, classifyRequest, judgeRequest, contactsRequest, SEARCH_ROUNDS } from './tasks.js';
import { CRITERIA_FIELDS } from './mandates.js';
import { contactKeywordsFor } from './spec.js';
import { entriesPerRun } from './watchLists.js';
import { EXTRA_CANDIDATES, isoDay, publishedAfterFor } from './runner.js';

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ROUND_TITLES = { web: 'the web', linkedin: 'LinkedIn' };
const STEPS = {
  discover: 'Step 1 – Search for companies',
  classify: 'Step 2 – Classify a company',
  judge: 'Step 3 – Judge against the criteria',
  contacts: 'Step 4 – Find decision makers',
};
const SKIP_HEADING = 'Companies the search skips';

// What the steps after the search see of one company; a run fills in the real values.
const SAMPLE_CANDIDATE = { companyName: '{company name}', website: '{company website}', sourceUrl: '{source link}', quote: '{quoted sentence from the source}' };
const SAMPLE_COMPANY = {
  name: '{company name}', israel_connection: '{Israeli connection}', sector: '{sector}', subsector: '{subsector}', model_primary: '{business model}',
  export_proof: '{proof of export}', employees_min: '{min}', employees_max: '{max}', revenue_usd_min: '{min}', revenue_usd_max: '{max}',
  markets: [{ market: '{market}', status: '{status}', fit: '{fit}' }],
};
const SAMPLE_EVIDENCE = {
  date: '{source date}', url: '{source link}', quote: '{quoted sentence from the source}', businessNeed: '{the need in one sentence}',
  targetCountry: '{target country}',
};

// ------------------------------------------------------------------ Markdown helpers

/** A fenced block its content cannot close: the fence is longer than any run of backticks inside. */
function fenced(language, content) {
  const longest = Math.max(2, ...Array.from(content.matchAll(/`+/g), (match) => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${content}\n${fence}`;
}

/** A table cell: one line, pipes escaped. */
function cell(value) {
  return String(value).replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|');
}

function table(header, rows) {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`),
  ].join('\n');
}

// ------------------------------------------------------------------ the AI steps

function aiTaskOf(aiTasks, task) {
  if (!(task in aiTasks)) throw new Error(`The AI settings have no entry for the task "${task}"`);
  return aiTasks[task];
}

function webSearchText(request, aiTask) {
  if (request.webSearch === null) return 'off';
  // Only the Claude adapter limits the number of searches (ai/claude.js); OpenAI's web search takes no limit.
  return aiTask.provider === 'claude' ? `on, up to ${request.webSearch.maxUses} searches` : 'on';
}

function stepIntro(task, aiTask, request) {
  return `AI task \`${task}\`: ${aiTask.provider} · ${aiTask.model}. It answers by calling the tool \`${request.tool.name}\` `
    + `(format at the end of this step). Max output tokens: ${request.maxTokens}.`;
}

function answerFormat(tool) {
  const definition = { name: tool.name, description: tool.description, input_schema: tool.schema };
  return [`### Answer format: ${tool.name}`, '', fenced('json', JSON.stringify(definition, null, 2))];
}

/** The skip list of one round, as a placeholder for the list at the end of the file (plus, from round 2, the run's own). */
function skipPlaceholder(skippedCount, round) {
  const parts = [
    ...(skippedCount > 0 ? [`${skippedCount === 1 ? 'the company' : `the ${skippedCount} companies`} listed under "${SKIP_HEADING}" at the end of this file`] : []),
    ...(round > 1 ? ['every company this run already checked'] : []),
  ];
  return parts.length === 0 ? [] : [`{${parts.join(', and ')}}`];
}

function searchStep({ mandate, aiTask, skippedCount, today, publishedAfter }) {
  const batchSize = mandate.default_batch;
  const base = { mandate, version: mandate.version, batchSize, publishedAfter, today };
  const rounds = SEARCH_ROUNDS.map((focus, index) => discoverRequest({ ...base, round: index + 1, knownCompanies: skipPlaceholder(skippedCount, index + 1) }));
  const listSize = entriesPerRun(batchSize);
  const watch = discoverRequest({
    ...base, knownCompanies: [],
    watchCompanies: Array.from({ length: listSize }, (_, index) => ({ name: `{listed company ${index + 1}}`, website: '{its website}' })),
  });
  return [
    `## ${STEPS.discover}`,
    '',
    stepIntro('discover', aiTask, rounds[0]),
    '',
    '### System message (every round)',
    '',
    fenced('text', rounds[0].system),
    ...rounds.flatMap((request, index) => [
      '',
      `### Round ${index + 1} – ${ROUND_TITLES[SEARCH_ROUNDS[index]]}`,
      '',
      ...(index > 0 ? [`Runs only when the earlier rounds did not find all ${batchSize} companies. Shown as if they found none: a later round asks only for the companies still needed.`, ''] : []),
      `Web search: ${webSearchText(request, aiTask)}.`,
      '',
      fenced('text', request.prompt),
    ]),
    '',
    '### Instead of the rounds: checking a watch list',
    '',
    `A run on a watch list (chosen when running, or the weekly list) has one round: it checks up to ${listSize} companies from the list, `
      + `and the list rotates so later runs check the others. Web search: ${webSearchText(watch, aiTask)}.`,
    '',
    fenced('text', watch.prompt),
    '',
    ...answerFormat(rounds[0].tool),
  ];
}

function singleStep(task, aiTask, request, when) {
  return [
    `## ${STEPS[task]}`,
    '',
    `${when} ${stepIntro(task, aiTask, request)} Web search: ${webSearchText(request, aiTask)}.`,
    '',
    '### System message',
    '',
    fenced('text', request.system),
    '',
    '### Prompt',
    '',
    fenced('text', request.prompt),
    '',
    ...answerFormat(request.tool),
  ];
}

// ------------------------------------------------------------------ the file

function settingsSection({ mandate, ownerName, weeklyListName, aiTasks, monthlyCapUsd, publishedAfter }) {
  const version = mandate.version;
  const weekly = mandate.schedule === 'weekly'
    ? `every ${WEEKDAY_NAMES[mandate.schedule_weekday]}: ${weeklyListName === null ? 'an open search' : `checks the watch list "${weeklyListName}"`}`
    : 'off';
  return [
    '## Settings',
    '',
    table(['Setting', 'Value'], [
      ['Code', mandate.code],
      ['Name', mandate.name],
      ['Owner', ownerName ?? 'none'],
      ['Status', mandate.status],
      ['Weekly run', weekly],
      ['Companies per run', `${mandate.default_batch} (a run asks for ${MIN_RUN_BATCH}–${MAX_RUN_BATCH})`],
      ['Sources no older than', `${mandate.freshness_days} days (today: published on or after ${publishedAfter})`],
      ['Criteria version', `${version.version}, saved ${version.created_at.slice(0, 10)}`],
      ['Change note', version.change_note || '–'],
      ['Monthly AI budget (all agents together)', `USD ${monthlyCapUsd}`],
    ]),
    '',
    table(['AI step', 'Task', 'Provider · model'], Object.entries(STEPS).map(([task, title]) => {
      const aiTask = aiTaskOf(aiTasks, task);
      return [title, task, `${aiTask.provider} · ${aiTask.model}`];
    })),
  ];
}

function runSection(mandate) {
  const rounds = SEARCH_ROUNDS.map((focus, index) => `${index + 1}: ${ROUND_TITLES[focus]}`).join(', ');
  return [
    '## How a run works',
    '',
    `1. **Search** (step 1). An open search has up to ${SEARCH_ROUNDS.length} rounds – ${rounds}. LinkedIn is searched only through the `
      + 'search engine (public posts, articles and job ads; no login). The run stops as soon as it has its companies. Each round asks '
      + `for the companies still needed and keeps up to ${EXTRA_CANDIDATES} more, to make up for ones that fail the checks. From round 2 the `
      + 'search also skips every company the run already checked, and a company named again is not checked again.',
    '2. **Checks in code, before any further AI cost.** The source link must be one the search really returned (otherwise it may be '
      + `invented); the source must be published within the last ${mandate.freshness_days} days; the company must not be on SHEPHA's exclusion `
      + 'list or the "Don\'t suggest" list; the same initiative (same source, or the same need and country on an open card) must not '
      + 'already be in the CRM.',
    '3. **Classify** (step 2): the company\'s profile. A value is kept only when a fact cites a source the search returned.',
    '4. **Rules in code.** Dropped: no Israeli connection; no proof of export; already established in the target market (its own '
      + 'subsidiary, office, plant or joint venture there, or its largest market). The exclusion lists are checked again with the '
      + 'names the profile found.',
    '5. **Judge** (step 3): the verdict against the criteria; "no_match" is dropped.',
    '6. **Size rule in code**, for a company new to YMT: below the minimum size it is dropped; below the revenue floor it stays only '
      + 'with a strong trigger, flagged.',
    '7. **Card**: it goes to review, to the owner of the agent whose countries and needs cover it (otherwise to manual assignment).',
    '8. **Find decision makers** (step 4) for each new card.',
  ];
}

function criteriaSection(version) {
  const criteria = Object.fromEntries(CRITERIA_FIELDS.map((field) => [field, version[field]]));
  return ['## Criteria (as saved)', '', fenced('json', JSON.stringify(criteria, null, 2))];
}

function skipSection(skipped) {
  return [
    `## ${SKIP_HEADING} (${skipped.length})`,
    '',
    'Every company already in the CRM and every company on the "Don\'t suggest" list, newest first, as the search receives them.',
    '',
    skipped.length === 0 ? 'None yet.' : fenced('text', skipped.join('\n')),
  ];
}

/**
 * The Markdown file. `mandate` carries its current `version`; `aiTasks` is the parsed ai_tasks setting; `skipped` is the
 * skip list every search gets (runner.js skippedCompanies); `now` dates the file and the freshness window.
 */
export function agentPromptMarkdown({ mandate, ownerName, weeklyListName, aiTasks, monthlyCapUsd, services, skipped, now }) {
  const today = isoDay(now);
  const publishedAfter = publishedAfterFor(mandate.freshness_days, now);
  const version = mandate.version;
  const sections = [
    [
      `# Agent ${mandate.code} · ${mandate.name} – the whole prompt`,
      '',
      `Exported from the YMT CRM on ${today}. The agent's settings, how a run works, and the exact text each AI step receives:`,
      'system message, prompt and answer format. Values that change per company or per run are shown in {curly braces}; dates are',
      'as of the export day.',
    ],
    settingsSection({ mandate, ownerName, weeklyListName, aiTasks, monthlyCapUsd, publishedAfter }),
    runSection(mandate),
    criteriaSection(version),
    searchStep({ mandate, aiTask: aiTaskOf(aiTasks, 'discover'), skippedCount: skipped.length, today, publishedAfter }),
    singleStep('classify', aiTaskOf(aiTasks, 'classify'), classifyRequest(SAMPLE_CANDIDATE),
      'Runs once for each company that passed the checks after the search.'),
    singleStep('judge', aiTaskOf(aiTasks, 'judge'),
      judgeRequest({ mandate, version, company: SAMPLE_COMPANY, evidence: SAMPLE_EVIDENCE, services }),
      'Runs once for each company the rules in code kept after the classification.'),
    singleStep('contacts', aiTaskOf(aiTasks, 'contacts'), contactsRequest({
      company: { name: '{company name}', website: '{company website}' },
      opportunity: { business_need: '{the need in one sentence}', target_country: '{target country}' },
      proposedService: '{the first offer on the card}', keywords: contactKeywordsFor(mandate.code),
    }), 'Runs for each new card.'),
    skipSection(skipped),
  ];
  return `${sections.map((lines) => lines.join('\n')).join('\n\n')}\n`;
}
