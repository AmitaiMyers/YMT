// Segments on Research metrics (30.11.2026): which segments are stronger, how many companies each holds, and the
// companies in it ranked by score – open a segment to see them with their step, contact and need. The strength mixes the
// average score (half), the share approved in review and the share that said yes (a quarter each); every part is shown.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useLoad } from '../../hooks/useApi.js';
import { toQuery } from '../../api.js';
import { useAuth } from '../../auth/AuthProvider.jsx';
import { Card, Loaded, SkeletonRows } from '../../ui/index.js';
import { TeamToggle } from '../../components/TeamToggle.jsx';
import { ScoreBadge } from './researchUi.jsx';

const pct = (value) => (value === null ? '—' : `${value}%`);

function SegmentRow({ segment, rank }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const name = segment.segment.startsWith('sector:') ? t(`sector.${segment.segment.slice('sector:'.length)}`) : segment.segment;
  const outcomeLabel = (card) => (card.outcome === null ? '—' : t(`segments.outcome.${card.outcome}`));
  return (
    <li className="rounded-[10px] border border-line">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-start hover:bg-hover">
        <ChevronDown aria-hidden="true" size={18} className={`shrink-0 text-subtle transition-transform transition-ui ${open ? '' : '-rotate-90 rtl:rotate-90'}`} />
        <span className="w-6 text-sm font-bold tabular text-muted">{rank}</span>
        <span className="min-w-40 flex-1 font-semibold text-fg"><bdi>{name}</bdi></span>
        <span className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
          <span><strong className="text-fg">{t('segments.companies', { count: segment.companies })}</strong></span>
          <span>{t('segments.avgScore')}: <strong className="tabular text-fg">{segment.avg_score ?? '—'}</strong></span>
          <span>{t('segments.approved')}: <strong className="tabular text-fg">{pct(segment.approved_pct)}</strong></span>
          <span>{t('segments.positive')}: <strong className="tabular text-fg">{pct(segment.positive_pct)}</strong></span>
          <span>{t('segments.won')}: <strong className="tabular text-fg">{segment.won}</strong></span>
        </span>
        <span className="rounded-full bg-info-soft px-2.5 py-0.5 text-[13px] font-semibold text-link">{t('segments.strength', { value: segment.strength })}</span>
      </button>
      {open && (
        <div className="overflow-x-auto border-t border-line">
          <table className="min-w-full text-sm">
            <caption className="sr-only">{name}</caption>
            <thead>
              <tr className="border-b border-line text-[12.5px] text-subtle">
                {['rank', 'company', 'score', 'stage', 'outcome', 'need'].map((column) => (
                  <th key={column} scope="col" className="whitespace-nowrap px-3 py-2 text-start font-semibold">{t(`segments.column.${column}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {segment.list.map((card, index) => (
                <tr key={card.id} className="border-b border-line align-top last:border-0">
                  <td className="px-3 py-2 tabular text-muted">{index + 1}</td>
                  <td className="px-3 py-2">
                    <Link to={`/research/cards/${card.id}`} className="font-semibold text-fg hover:text-link hover:underline"><bdi>{card.company_name}</bdi></Link>
                    <div className="text-[12.5px] text-subtle">{card.contact ? <bdi>{[card.contact.full_name, card.contact.job_title].filter(Boolean).join(' · ')}</bdi> : t('flowTable.noContact')}</div>
                  </td>
                  <td className="px-3 py-2"><ScoreBadge score={card.score} tier={card.tier} /></td>
                  <td className="px-3 py-2 text-[13px]">{card.stage ? t(`journeyStage.${card.stage}`) : t('manualStage.deferred')}</td>
                  <td className="px-3 py-2 text-[13px]">{outcomeLabel(card)}</td>
                  <td className="max-w-md px-3 py-2 text-[13px] text-muted"><bdi>{card.business_need}</bdi></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  );
}

export function SegmentsPanel() {
  const { t } = useI18n();
  const { user } = useAuth();
  const [all, setAll] = useState(false);
  const result = useLoad(`/research/segments${toQuery({ owner: all ? 'all' : 'me' })}`);
  return (
    <Card title={t('segments.title')} actions={user.role === 'admin' ? <TeamToggle showAll={all} onChange={setAll} /> : undefined}>
      <p className="mb-3 text-[13px] text-muted">{t('segments.hint')}</p>
      <Loaded result={result} skeleton={<SkeletonRows rows={5} />}>
        {(segments) => (segments.length === 0 ? <p className="text-sm text-subtle">{t('segments.none')}</p> : (
          <ol className="space-y-2">{segments.map((segment, index) => <SegmentRow key={segment.segment} segment={segment} rank={index + 1} />)}</ol>
        ))}
      </Loaded>
    </Card>
  );
}
