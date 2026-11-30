// Pilot measurement per mandate: cards reviewed, acceptance rate, duplicates, wrong-market matches, review time
// and AI cost per accepted card (YMT's review protocol).

import { useState } from 'react';
import { ChartColumn } from 'lucide-react';
import { useI18n, useFormat } from '../../i18n/I18nProvider.jsx';
import { useLoad } from '../../hooks/useApi.js';
import { toQuery } from '../../api.js';
import { Card, Loaded, PageHeader, Table, SkeletonRows, EmptyState } from '../../ui/index.js';
import { SegmentsPanel } from './SegmentsPanel.jsx';
import { FieldRow, FieldInput } from '../../components/EntityForm.jsx';
import { useCost } from './researchUi.jsx';

const isoDay = (date) => date.toISOString().slice(0, 10);

export function MetricsPage() {
  const { t } = useI18n();
  const format = useFormat();
  const cost = useCost();
  const [from, setFrom] = useState(isoDay(new Date(Date.now() - 30 * 86400000)));
  const [to, setTo] = useState(isoDay(new Date()));
  const result = useLoad(`/research/metrics${toQuery({ from, to })}`);
  const percent = (value) => (value === null ? '—' : `${Math.round(value * 100)}%`);
  const minutes = (value) => (value === null ? '—' : format.number(Math.round(value * 10) / 10));
  // "Label 3 · Label 1" from a { code: count } object.
  const counts = (byCode, prefix) => {
    const entries = Object.entries(byCode);
    return entries.length === 0 ? '—' : <span className="text-[13px]">{entries.map(([code, n]) => `${t(`${prefix}.${code}`)} ${n}`).join(' · ')}</span>;
  };

  const columns = [
    { key: 'code', label: t('research.mandate'), render: (row) => (row.code
      ? <div><span className="font-semibold">{row.code}</span><div className="text-[13px] text-subtle">{row.owner_name ?? t('research.noOwner')}</div></div>
      : t('research.noMandate')) },
    { key: 'reviewed', label: t('metrics.reviewed'), numeric: true },
    { key: 'accepted', label: t('metrics.accepted'), numeric: true },
    { key: 'acceptance_rate', label: t('metrics.acceptanceRate'), numeric: true, render: (row) => percent(row.acceptance_rate) },
    { key: 'duplicates', label: t('metrics.duplicates'), numeric: true },
    { key: 'wrong_market', label: t('metrics.wrongMarket'), numeric: true },
    { key: 'avg_review_minutes', label: t('metrics.minutesPerCard'), numeric: true, render: (row) => minutes(row.avg_review_minutes) },
    { key: 'review_minutes_by_version', label: t('metrics.minutesByVersion'), render: (row) => (row.review_minutes_by_version.length === 0 ? '—'
      : <span className="text-[13px]">{row.review_minutes_by_version.map((v) => t('metrics.versionMinutes', { version: v.version, minutes: minutes(v.avg_review_minutes), count: v.reviewed })).join(' · ')}</span>) },
    { key: 'contacts_wrong', label: t('metrics.wrongContacts'), numeric: true, render: (row) => (row.contacts_decided === 0 ? '—' : t('metrics.ofDecided', { n: row.contacts_wrong, total: row.contacts_decided })) },
    { key: 'pending', label: t('research.pending'), numeric: true },
    { key: 'cost_usd', label: t('research.cost'), numeric: true, render: (row) => cost(row.cost_usd) },
    { key: 'cost_per_accepted', label: t('metrics.costPerAccepted'), numeric: true, render: (row) => (row.cost_per_accepted === null ? '—' : cost(row.cost_per_accepted)) },
    { key: 'reject_reasons', label: t('metrics.rejectReasons'), render: (row) => counts(row.reject_reasons, 'rejectReason') },
    { key: 'drop_reasons', label: t('metrics.dropReasons'), render: (row) => counts(row.drop_reasons, 'dropReason') },
  ];

  return (
    <>
      <PageHeader title={t('nav.researchMetrics')} subtitle={t('metrics.subtitle')} />
      <div className="mb-6"><SegmentsPanel /></div>
      <h2 className="mb-3 text-lg font-semibold text-fg">{t('metrics.agentsTitle')}</h2>
      <Card className="mb-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:max-w-xl">
          <FieldRow field={{ name: 'from', label: t('metrics.from') }} inputId="metrics-from">
            <FieldInput field={{ name: 'from', type: 'date' }} inputId="metrics-from" value={from} onChange={setFrom} />
          </FieldRow>
          <FieldRow field={{ name: 'to', label: t('metrics.to') }} inputId="metrics-to">
            <FieldInput field={{ name: 'to', type: 'date' }} inputId="metrics-to" value={to} onChange={setTo} />
          </FieldRow>
        </div>
      </Card>
      <Card padded>
        <Loaded result={result} skeleton={<SkeletonRows rows={7} />}>
          {(data) => <Table caption={t('nav.researchMetrics')} rowKey="code" columns={columns} rows={data.rows} empty={<EmptyState icon={ChartColumn} title={t('metrics.none')} />} />}
        </Loaded>
      </Card>
    </>
  );
}
