// Settings (editable by any staff member), data & privacy visibility, backups and audit log.

import { Router } from 'express';
import { statSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseBody } from '../validate.js';
import { getSettings, count, audit } from '../db.js';
import { requireAdmin } from '../auth.js';
import { badRequest, forbidden } from '../http.js';
import { exportCardsCsv } from '../research/exportCards.js';
import { MAX_FOLLOWUPS_HARD_LIMIT, VIEW_MODES } from '../constants.js';

const SETTINGS_SPEC = {
  company_name: { type: 'string', max: 120 },
  stale_days: { type: 'int', min: 1, max: 365 },
  max_followups: { type: 'int', min: 1, max: MAX_FOLLOWUPS_HARD_LIMIT },
  target_new_leads_monthly: { type: 'int', min: 0 },
  target_meetings_monthly: { type: 'int', min: 0 },
  target_revenue_yearly_usd: { type: 'int', min: 0 },
  share_link_days: { type: 'int', min: 1, max: 90 },
  followup_after_days: { type: 'int', min: 1, max: 60 },
};

const VIEW_MODE_SPEC = { view_mode: { type: 'string', required: true, enum: VIEW_MODES } };

const EXPORT_COMPANIES_SPEC = { owner: { type: 'string', required: true, enum: ['me', 'all'] } };

const COUNTED_TABLES = ['users', 'companies', 'contacts', 'triggers', 'deals', 'interactions', 'approvals',
  'meetings', 'tasks', 'documents', 'signatures', 'resources', 'share_links', 'opportunities', 'sources', 'facts', 'suppressions', 'replies', 'approved_answers', 'discovery_requests', 'audit_log'];

function fileSize(filePath) {
  return filePath === ':memory:' ? 0 : statSync(filePath).size;
}

const AI_PROVIDER_NOTES = {
  claude: 'Anthropic Claude API – research, outreach and meeting-summary drafts: public company information, search queries, the mandate text, the recipient\'s name and job title, the messages exchanged with them, YMT\'s approved answers, and meeting notes or transcripts a staff member pastes',
  openai: 'OpenAI API – research, outreach and meeting-summary drafts: public company information, search queries, the mandate text, the recipient\'s name and job title, the messages exchanged with them, YMT\'s approved answers, and meeting notes or transcripts a staff member pastes',
};

export function settingsRoutes(db, { dbPath, hostingLocation, googleEnabled, aiProviders }) {
  const router = Router();

  router.get('/settings', (req, res) => res.json(getSettings(db)));

  router.patch('/settings', (req, res) => {
    const changes = parseBody(SETTINGS_SPEC, req.body, { partial: true });
    const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) continue; // empty input keeps the existing value
      upsert.run(key, String(value));
    }
    audit(db, req.user.id, 'settings.updated', 'settings', null, Object.keys(changes).join(','));
    res.json(getSettings(db));
  });

  /** Focus or full view for everyone: an organisation-wide choice, so admins only. */
  router.put('/settings/view-mode', requireAdmin, (req, res) => {
    const { view_mode: mode } = parseBody(VIEW_MODE_SPEC, req.body);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'view_mode'").run(mode);
    audit(db, req.user.id, 'settings.view_mode', 'settings', null, mode);
    res.json(getSettings(db));
  });

  /** Clear answer to "where is our data?" for the Data & Privacy page. */
  router.get('/settings/data-info', (req, res) => {
    res.json({
      storage: aiProviders.length > 0 ? 'SQLite database file on this server' : 'SQLite database file on this server (no AI/LLM providers)',
      hosting_location: hostingLocation,
      database_path: dbPath,
      database_size_bytes: fileSize(dbPath),
      // Honest list of every outside service that can receive company data.
      external_services: [
        ...(googleEnabled ? ['Google Calendar – only for staff who connect it: meeting title, time, place, organisation and person name',
          'Gmail (read-only) – only for staff who allow it: YMT reads replies from people it approached; nothing is sent or changed'] : []),
        ...aiProviders.map((provider) => AI_PROVIDER_NOTES[provider]),
      ],
      row_counts: Object.fromEntries(COUNTED_TABLES.map((table) => [table, count(db, table)])),
    });
  });

  /** Consistent snapshot of the live database (VACUUM INTO) in DATA_DIR/backups. Returns the file path. */
  function createBackup(userId) {
    if (dbPath === ':memory:') throw badRequest('In-memory database cannot be backed up');
    const backupDir = path.join(path.dirname(dbPath), 'backups');
    mkdirSync(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, `ymt-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    db.prepare('VACUUM INTO ?').run(backupPath);
    audit(db, userId, 'backup.created', 'settings', null, backupPath);
    return backupPath;
  }

  /**
   * The full company export (every research card with everything known about it, see research/exportCards.js) as a
   * download, with a copy in DATA_DIR/exports next to the database. A UTF-8 byte-order mark is added so Excel shows
   * Hebrew correctly. Members export their own cards; admins can export everyone's.
   */
  router.get('/exports/companies.csv', (req, res) => {
    if (dbPath === ':memory:') throw badRequest('Exports need a database file (DATA_DIR)');
    const { owner } = parseBody(EXPORT_COMPANIES_SPEC, { owner: req.query.owner });
    if (owner === 'all' && req.user.role !== 'admin') throw forbidden('Admin role required');
    const { csv } = exportCardsCsv(db, { ownerId: owner === 'all' ? null : req.user.id });
    const exportDir = path.join(path.dirname(dbPath), 'exports');
    mkdirSync(exportDir, { recursive: true });
    const name = `ymt-companies-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.csv`;
    const exportPath = path.join(exportDir, name);
    const content = `\uFEFF${csv}`;
    writeFileSync(exportPath, content, 'utf8'); // a copy stays with YMT's data
    audit(db, req.user.id, 'export.saved', 'settings', null, exportPath);
    // The browser saves it in Downloads (Tomer's question 6).
    res.attachment(name).type('text/csv; charset=utf-8').send(content);
  });

  router.post('/settings/backup', requireAdmin, (req, res) => {
    const backupPath = createBackup(req.user.id);
    res.json({ backup_path: backupPath, size_bytes: fileSize(backupPath) });
  });

  /** Fresh backup streamed to the admin's computer, so a copy exists outside the server's disk. */
  router.get('/settings/backup/download', requireAdmin, (req, res) => {
    const backupPath = createBackup(req.user.id);
    audit(db, req.user.id, 'backup.downloaded', 'settings', null, path.basename(backupPath));
    res.download(backupPath, path.basename(backupPath), { headers: { 'Content-Type': 'application/vnd.sqlite3' } });
  });

  router.get('/audit-log', requireAdmin, (req, res) => {
    res.json(db.prepare(`SELECT a.*, u.display_name AS user_name FROM audit_log a
      LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300`).all());
  });

  return router;
}
