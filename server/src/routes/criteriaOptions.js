// The team's own entries in the agent form's "needs" and "sectors" lists (30.11.2026): any staff member adds one,
// renames it or removes it. Versions keep the names they were saved with, so a change never rewrites an agent's history.
// Also serves the agent template (docs/agent-template.xlsx) that fills the new-agent form.

import { Router } from 'express';
import { fileURLToPath } from 'node:url';
import { parseBody, parseId } from '../validate.js';
import { findById, insert, update, removeById, audit } from '../db.js';
import { badRequest } from '../http.js';
import { CRITERIA_OPTION_KINDS } from '../../../shared/enums.js';

const NAME = { type: 'string', required: true, max: 200 };
const CREATE_SPEC = { kind: { type: 'string', required: true, enum: CRITERIA_OPTION_KINDS }, name: NAME };
const RENAME_SPEC = { name: NAME };
const AGENT_TEMPLATE = fileURLToPath(new URL('../../../docs/agent-template.xlsx', import.meta.url));

export function criteriaOptionRoutes(db) {
  const router = Router();
  const nameTaken = (kind, name, exceptId) => db.prepare('SELECT 1 FROM criteria_options WHERE kind = ? AND lower(name) = lower(?) AND id != ?')
    .get(kind, name, exceptId) !== undefined;

  router.get('/templates/agent.xlsx', (req, res) => res.download(AGENT_TEMPLATE, 'agent-template.xlsx'));

  router.get('/criteria-options', (req, res) => {
    res.json(db.prepare('SELECT id, kind, name FROM criteria_options ORDER BY kind, name COLLATE NOCASE').all());
  });

  router.post('/criteria-options', (req, res) => {
    const values = parseBody(CREATE_SPEC, req.body);
    if (nameTaken(values.kind, values.name, 0)) throw badRequest(`"${values.name}" is already in the list`);
    const id = insert(db, 'criteria_options', { ...values, created_by: req.user.id });
    audit(db, req.user.id, 'criteria_option.created', 'criteria_options', id, `${values.kind}: ${values.name}`);
    res.status(201).json(findById(db, 'criteria_options', id));
  });

  router.patch('/criteria-options/:id', (req, res) => {
    const option = findById(db, 'criteria_options', parseId(req.params.id));
    const { name } = parseBody(RENAME_SPEC, req.body);
    if (nameTaken(option.kind, name, option.id)) throw badRequest(`"${name}" is already in the list`);
    update(db, 'criteria_options', option.id, { name });
    audit(db, req.user.id, 'criteria_option.renamed', 'criteria_options', option.id, `${option.name} → ${name}`);
    res.json(findById(db, 'criteria_options', option.id));
  });

  router.delete('/criteria-options/:id', (req, res) => {
    const option = findById(db, 'criteria_options', parseId(req.params.id));
    removeById(db, 'criteria_options', option.id);
    audit(db, req.user.id, 'criteria_option.removed', 'criteria_options', option.id, `${option.kind}: ${option.name}`);
    res.json({ ok: true });
  });

  return router;
}
