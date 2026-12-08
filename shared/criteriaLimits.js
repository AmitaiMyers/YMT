// How long an agent's criteria may be (08.12.2026: widened for detailed agents – a search term may be a full phrase,
// the change note a paragraph). One source for the server's validation (server/src/routes/research.js) and the agent
// form's own check (client CriteriaForm), which explains a problem next to the field before anything is sent.
// max: characters of a text; maxItems: lines of a list; itemMax: characters of one line.

export const CRITERIA_LIMITS = {
  code: { max: 12 },
  name: { max: 120 },
  target_countries: { maxItems: 20, itemMax: 100 },
  accept_rule: { max: 3000 },
  false_positives: { maxItems: 50, itemMax: 500 },
  search_terms: { maxItems: 60, itemMax: 300 },
  exclusions: { maxItems: 200, itemMax: 300 },
  extra_needs: { maxItems: 30, itemMax: 300 },
  extra_sectors: { maxItems: 30, itemMax: 200 }, // 200: the longest name of the team's own sectors (criteria_options)
  proposed_service: { max: 300 },
  instructions: { max: 20000 },
  change_note: { max: 3000 },
};
