// The Lead flow as a table (30.11.2026, Tomer's central request): one group per step – from To review to Won and
// Closed without a deal – each with its count and collapsible. A row reads on its own: the company in bold with the
// contact under it, the step (changed right from the row), the next step in words, its date (red once it has passed),
// the last thing that happened, and links to write to the contact. The board stays as the other tab.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, Mail, Search, CircleAlert } from 'lucide-react';
import { useI18n, useFormat } from '../../i18n/I18nProvider.jsx';
import { useAction } from '../../hooks/useApi.js';
import { post, patch } from '../../api.js';
import { useAuth } from '../../auth/AuthProvider.jsx';
import { ErrorBox, useToast } from '../../ui/index.js';
import { STAGE_ICONS, needsYou, useActionLabel } from './journey.jsx';
import { CloseCompanyDialog } from './CloseCompanyDialog.jsx';
import { JOURNEY_STAGES } from '../../../../shared/enums.js';

// The table's groups: the journey stages, with "Closed" split into won and lost (Tomer's request 8).
const GROUPS = [...JOURNEY_STAGES.filter((stage) => stage !== 'closed'), 'won', 'lost'];
const GROUP_TONES = {
  review: 'bg-info-soft text-link', approved: 'bg-sunken text-fg', message: 'bg-signal-soft text-signal-fg', waiting: 'bg-signal-soft text-signal-fg',
  replied: 'bg-success-soft text-success-fg', meeting: 'bg-success-soft text-success-fg', quote: 'bg-success-soft text-success-fg',
  won: 'bg-success text-white', lost: 'bg-danger-soft text-danger-fg',
};
// Deal stages a row can move to (the ones its workflow has); the rest of the steps follow from messages and replies.
const MOVE_STAGES = ['research', 'call', 'meeting', 'proposal', 'contract'];
const COLLAPSED_KEY = 'ymt.flowTable.collapsed';

export const groupOf = (card) => (card.journey.stage === 'closed' ? card.journey.next.outcome : card.journey.stage);

function readCollapsed() {
  return new Set(JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? '[]'));
}

const today = () => new Date().toISOString().slice(0, 10);

/** The step, coloured; for an approved company a menu moves it to another stage or closes it. */
function StageCell({ card, onChanged, onCloseCompany }) {
  const { t } = useI18n();
  const toast = useToast();
  const group = groupOf(card);
  const label = group === 'won' ? t('journeyOutcome.won') : group === 'lost' ? t('flowTable.lost') : t(`journeyStage.${group}`);
  const move = useAction(async (stage) => {
    await patch(`/deals/${card.deal.id}`, { stage });
    toast({ title: t('flowTable.moved', { name: card.company_name, stage: t(`stage.${stage}`) }) });
    onChanged();
  });
  const canMove = card.status === 'accepted' && card.deal !== null && card.deal.status === 'open';
  if (!canMove) return <span className={`inline-block rounded-full px-2.5 py-1 text-[13px] font-semibold ${GROUP_TONES[group]}`}>{label}</span>;
  return (
    <>
      <select
        aria-label={t('flowTable.changeStage', { name: card.company_name })}
        className={`max-w-44 cursor-pointer rounded-full border-0 px-2.5 py-1 text-[13px] font-semibold ${GROUP_TONES[group]}`}
        value=""
        disabled={move.busy}
        onChange={(event) => (event.target.value === 'close' ? onCloseCompany(card) : move.run(event.target.value))}
      >
        <option value="" disabled>{label}</option>
        {MOVE_STAGES.filter((stage) => card.deal.stages.includes(stage) && stage !== card.deal.stage).map((stage) => (
          <option key={stage} value={stage}>{t('flowTable.moveTo', { stage: t(`stage.${stage}`) })}</option>
        ))}
        <option value="close">{t('close.button')}…</option>
      </select>
      {move.error && <ErrorBox message={move.error} />}
    </>
  );
}

/** The next step's date: red once passed; changing it sets the company's next task (Tomer's request 4). */
function DateCell({ card, onChanged }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const actionLabel = useActionLabel();
  const format = useFormat();
  const value = card.next_date ? card.next_date.slice(0, 10) : '';
  const overdue = value !== '' && value < today() && card.journey.stage !== 'closed';
  const save = useAction(async (date) => {
    if (card.next_task) await patch(`/tasks/${card.next_task.id}`, { due_date: date || null });
    else await post('/tasks', { company_id: card.company_id, description: actionLabel(card.journey.next, format), assignee: user.display_name, due_date: date });
    onChanged();
  });
  if (card.journey.stage === 'closed') return <span className="text-[13px] text-subtle">{format.date(card.journey.since)}</span>;
  return (
    <div className="flex items-center gap-1.5">
      {overdue && <CircleAlert aria-hidden="true" size={15} className="shrink-0 text-danger-fg" />}
      <input
        type="date"
        aria-label={t('flowTable.dateFor', { name: card.company_name })}
        className={`rounded-[6px] border border-transparent bg-transparent px-1 py-0.5 text-[13px] hover:border-line-strong focus:border-link ${overdue ? 'font-semibold text-danger-fg' : 'text-fg'}`}
        value={value}
        disabled={save.busy}
        onChange={(event) => save.run(event.target.value)}
      />
      {overdue && <span className="sr-only">{t('flowTable.overdue')}</span>}
      {save.error && <ErrorBox message={save.error} />}
    </div>
  );
}

/** "Email sent on 26.11", "Replied on 27.11", "Meeting on 1.12" (Tomer's request 9). */
function LastAction({ action }) {
  const { t } = useI18n();
  const format = useFormat();
  if (action === null) return <span className="text-[13px] text-subtle">{t('flowTable.nothingYet')}</span>;
  const date = format.date(action.at);
  const text = action.type === 'meeting' ? t('flowTable.lastMeeting', { date })
    : action.type === 'reply' ? t('flowTable.lastReply', { date })
      : t('flowTable.lastSent', { channel: t(`channel.${action.channel}`), date });
  return <span className="text-[13px] text-muted">{text}</span>;
}

function Row({ card, showOwner, onChanged, onCloseCompany }) {
  const { t } = useI18n();
  const format = useFormat();
  const actionLabel = useActionLabel();
  const { contact } = card;
  const urgent = needsYou(card.journey.next);
  return (
    <tr className="border-b border-line align-top last:border-0 hover:bg-hover">
      <td className="px-3 py-2.5">
        <Link to={`/research/cards/${card.id}`} className="font-semibold text-fg hover:text-link hover:underline"><bdi>{card.company_name}</bdi></Link>
        <div className="mt-0.5 text-[13px] text-subtle">
          {contact ? <><bdi>{contact.full_name}</bdi>{contact.job_title && <> · <bdi>{contact.job_title}</bdi></>}</> : t('flowTable.noContact')}
        </div>
      </td>
      <td className="px-3 py-2.5"><StageCell card={card} onChanged={onChanged} onCloseCompany={onCloseCompany} /></td>
      <td className="px-3 py-2.5">
        <span className={`text-[13.5px] ${urgent ? 'font-medium text-fg' : 'text-muted'}`}>{actionLabel(card.journey.next, format)}</span>
        {card.next_task && card.next_task.description !== actionLabel(card.journey.next, format) && (
          <div className="text-[12.5px] text-subtle"><bdi>{card.next_task.description}</bdi></div>
        )}
      </td>
      <td className="px-3 py-2.5"><DateCell card={card} onChanged={onChanged} /></td>
      <td className="px-3 py-2.5"><LastAction action={card.last_action} /></td>
      <td className="px-3 py-2.5">
        <span className="flex items-center gap-1">
          {contact && contact.email && (
            <a href={`mailto:${contact.email}`} className="rounded-[6px] p-1.5 text-link hover:bg-hover" aria-label={t('flowTable.emailTo', { name: contact.full_name })} title={contact.email}><Mail size={16} aria-hidden="true" /></a>
          )}
          {contact && contact.linkedin_url && (
            <a href={contact.linkedin_url} target="_blank" rel="noreferrer" className="rounded-[6px] p-1.5 text-link hover:bg-hover" aria-label={t('flowTable.linkedinOf', { name: contact.full_name })}><span aria-hidden="true" className="flex h-4 w-4 items-center justify-center rounded-[3px] bg-link text-[10px] font-bold leading-none text-white">in</span></a>
          )}
        </span>
      </td>
      {showOwner && <td className="px-3 py-2.5 text-[13px] text-muted">{card.owner_name ?? t('research.noOwner')}</td>}
    </tr>
  );
}

function Group({ group, cards, collapsed, onToggle, showOwner, onChanged, onCloseCompany }) {
  const { t } = useI18n();
  const Icon = STAGE_ICONS[group] ?? STAGE_ICONS.closed;
  const label = group === 'won' ? t('flowTable.wonGroup') : group === 'lost' ? t('flowTable.lostGroup') : t(`journeyStage.${group}`);
  const overdue = cards.filter((card) => card.next_date && card.next_date.slice(0, 10) < today() && group !== 'won' && group !== 'lost').length;
  const headingId = `flow-group-${group}`;
  return (
    <section aria-labelledby={headingId} className="rounded-[12px] border border-line bg-surface shadow-e1">
      <h2 id={headingId} className="m-0">
        <button type="button" aria-expanded={!collapsed} onClick={onToggle} className="flex w-full items-center gap-2 px-4 py-3 text-start hover:bg-hover">
          <ChevronDown aria-hidden="true" size={18} className={`shrink-0 text-subtle transition-transform transition-ui ${collapsed ? '-rotate-90 rtl:rotate-90' : ''}`} />
          <span className={`flex h-7 w-7 items-center justify-center rounded-full ${GROUP_TONES[group]}`}><Icon aria-hidden="true" size={15} /></span>
          <span className="text-[15px] font-semibold text-fg">{label}</span>
          <span className="rounded-full bg-sunken px-2 text-[12.5px] font-semibold text-muted">{t('flow.countLabel', { count: cards.length })}</span>
          {overdue > 0 && <span className="text-[12.5px] font-medium text-danger-fg">{t('flowTable.overdueCount', { count: overdue })}</span>}
        </button>
      </h2>
      {!collapsed && cards.length > 0 && (
        <div className="overflow-x-auto border-t border-line">
          <table className="min-w-full text-sm">
            <caption className="sr-only">{label}</caption>
            <thead>
              <tr className="border-b border-line text-start text-[12.5px] text-subtle">
                {['company', 'stage', 'next', 'date', 'last', 'links', ...(showOwner ? ['owner'] : [])].map((column) => (
                  <th key={column} scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">{t(`flowTable.column.${column}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>{cards.map((card) => <Row key={card.id} card={card} showOwner={showOwner} onChanged={onChanged} onCloseCompany={onCloseCompany} />)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const SORTS = {
  date: (a, b) => (a.next_date ?? '9999').localeCompare(b.next_date ?? '9999'),
  name: (a, b) => a.company_name.localeCompare(b.company_name),
  recent: (a, b) => (b.journey.since ?? '').localeCompare(a.journey.since ?? ''),
};

export function FlowTable({ cards, showOwner, onChanged }) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('date');
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [closing, setClosing] = useState(null);
  const toggle = (group) => setCollapsed((previous) => {
    const next = new Set(previous);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
    return next;
  });
  const needle = query.trim().toLowerCase();
  const shown = cards
    .filter((card) => needle === '' || `${card.company_name} ${card.contact ? card.contact.full_name : ''}`.toLowerCase().includes(needle))
    .filter((card) => !onlyOverdue || (card.next_date && card.next_date.slice(0, 10) < today() && card.journey.stage !== 'closed'))
    .sort(SORTS[sort]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative flex min-w-64 flex-1 items-center sm:max-w-sm">
          <Search aria-hidden="true" size={16} className="pointer-events-none absolute start-3 text-subtle" />
          <span className="sr-only">{t('flowTable.search')}</span>
          <input
            type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('flowTable.search')}
            className="w-full rounded-[8px] border border-line-strong bg-surface py-2 pe-3 ps-9 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-muted">
          {t('flowTable.sort')}
          <select value={sort} onChange={(event) => setSort(event.target.value)} className="rounded-[8px] border border-line-strong bg-surface px-2 py-1.5 text-sm text-fg">
            {Object.keys(SORTS).map((key) => <option key={key} value={key}>{t(`flowTable.sortBy.${key}`)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" checked={onlyOverdue} onChange={(event) => setOnlyOverdue(event.target.checked)} />
          {t('flowTable.onlyOverdue')}
        </label>
      </div>
      {GROUPS.map((group) => {
        const groupCards = shown.filter((card) => groupOf(card) === group);
        if (groupCards.length === 0 && (needle !== '' || onlyOverdue)) return null;
        return (
          <Group
            key={group} group={group} cards={groupCards} collapsed={collapsed.has(group)} onToggle={() => toggle(group)}
            showOwner={showOwner} onChanged={onChanged} onCloseCompany={setClosing}
          />
        );
      })}
      {closing && (
        <CloseCompanyDialog
          card={{ id: closing.id, company: { name: closing.company_name } }}
          onClose={() => setClosing(null)}
          onClosed={() => { setClosing(null); onChanged(); }}
        />
      )}
    </div>
  );
}
