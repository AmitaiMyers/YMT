// "Today" (30.11.2026, Tomer's request 1): the opening screen in the Focused view. One strip with how many companies sit
// at each step, then what is mine to do – overdue, today and in the next seven days – from the next step of each of my
// companies and my other tasks. One click from any line to the company.

import { Link } from 'react-router-dom';
import { CircleAlert, CalendarDays, CalendarRange, CheckCircle2 } from 'lucide-react';
import { useI18n, useFormat } from '../../i18n/I18nProvider.jsx';
import { useLoad } from '../../hooks/useApi.js';
import { PageHeader, Card, Loaded, SkeletonRows } from '../../ui/index.js';
import { useActionLabel, STAGE_ICONS } from './journey.jsx';
import { groupOf } from './FlowTable.jsx';
import { JOURNEY_STAGES } from '../../../../shared/enums.js';

const DAY_MS = 86_400_000;
const STRIP = [...JOURNEY_STAGES.filter((stage) => stage !== 'closed'), 'won', 'lost'];

/** My work items: each company's next step with its date, and tasks not tied to a company on the flow. */
function workItems(cards, tasks, actionLabel, format) {
  const flowCompanies = new Set(cards.map((card) => card.company_id));
  return [
    ...cards.filter((card) => card.next_date && card.journey.stage !== 'closed').map((card) => ({
      key: `card-${card.id}`, date: card.next_date.slice(0, 10), title: card.company_name, to: `/research/cards/${card.id}`,
      text: card.next_task ? card.next_task.description : actionLabel(card.journey.next, format),
    })),
    ...tasks.filter((task) => task.due_date && !flowCompanies.has(task.company_id)).map((task) => ({
      key: `task-${task.id}`, date: task.due_date, title: task.company_name ?? '', to: task.company_id ? `/companies/${task.company_id}` : '/research', text: task.description,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));
}

function Section({ icon: Icon, title, tone, items, empty }) {
  const format = useFormat();
  return (
    <Card title={<span className={`flex items-center gap-2 ${tone}`}><Icon aria-hidden="true" size={18} />{title} <span className="text-muted">({items.length})</span></span>}>
      {items.length === 0 ? <p className="text-sm text-subtle">{empty}</p> : (
        <ul className="divide-y divide-line">
          {items.map((item) => (
            <li key={item.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2">
              <span className={`w-24 shrink-0 text-[13px] tabular ${tone}`}>{format.date(item.date)}</span>
              <Link to={item.to} className="font-semibold text-fg hover:text-link hover:underline"><bdi>{item.title}</bdi></Link>
              <span className="text-sm text-muted"><bdi>{item.text}</bdi></span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function TodayPage() {
  const { t } = useI18n();
  const format = useFormat();
  const actionLabel = useActionLabel();
  const flow = useLoad('/flow');
  const work = useLoad('/my-work?scope=me');
  const today = new Date().toISOString().slice(0, 10);
  const weekEnd = new Date(Date.now() + 7 * DAY_MS).toISOString().slice(0, 10);
  return (
    <>
      <PageHeader title={t('today.title')} subtitle={t('today.subtitle', { date: format.date(today) })} />
      <Loaded result={flow} skeleton={<SkeletonRows rows={4} />}>
        {(data) => {
          const counts = Object.fromEntries(STRIP.map((group) => [group, data.cards.filter((card) => groupOf(card) === group).length]));
          return (
            <>
              <nav aria-label={t('today.stripLabel')} className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-9">
                {STRIP.map((group) => {
                  const Icon = STAGE_ICONS[group] ?? STAGE_ICONS.closed;
                  const label = group === 'won' ? t('flowTable.wonGroup') : group === 'lost' ? t('flowTable.lostGroup') : t(`journeyStage.${group}`);
                  return (
                    <Link key={group} to="/flow" className="rounded-[10px] border border-line bg-surface p-3 shadow-e1 transition-shadow transition-ui hover:shadow-e2">
                      <span className="flex items-center gap-1.5 text-[12.5px] text-muted"><Icon aria-hidden="true" size={14} />{label}</span>
                      <span className="mt-1 block text-2xl font-bold tabular text-fg">{counts[group]}</span>
                    </Link>
                  );
                })}
              </nav>
              <Loaded result={work} skeleton={<SkeletonRows rows={4} />}>
                {(mine) => {
                  const items = workItems(data.cards, mine.tasks, actionLabel, format);
                  return (
                    <div className="space-y-4">
                      <Section icon={CircleAlert} tone="text-danger-fg" title={t('today.overdue')} items={items.filter((item) => item.date < today)} empty={t('today.noneOverdue')} />
                      <Section icon={CalendarDays} tone="text-fg" title={t('today.today')} items={items.filter((item) => item.date === today)} empty={t('today.noneToday')} />
                      <Section icon={CalendarRange} tone="text-muted" title={t('today.week')} items={items.filter((item) => item.date > today && item.date <= weekEnd)} empty={t('today.noneWeek')} />
                      {items.length === 0 && <p className="flex items-center gap-2 text-sm text-success-fg"><CheckCircle2 aria-hidden="true" size={16} />{t('today.allClear')}</p>}
                    </div>
                  );
                }}
              </Loaded>
            </>
          );
        }}
      </Loaded>
    </>
  );
}
