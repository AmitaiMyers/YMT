// The outreach report (30.11.2026, Tomer's request 6): of the companies written to, how many answered yes, how many no,
// the response rate, and how the closed ones ended – became clients, and each reason for closing without a deal.

import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useLoad } from '../../hooks/useApi.js';
import { toQuery } from '../../api.js';
import { useAuth } from '../../auth/AuthProvider.jsx';
import { PageHeader, Card, Loaded, SkeletonRows } from '../../ui/index.js';
import { TeamToggle } from '../../components/TeamToggle.jsx';
import { CLOSE_REASONS } from '../../../../shared/enums.js';

function Figure({ label, value, tone = 'text-fg', hint }) {
  return (
    <div className="rounded-[10px] border border-line bg-surface p-4 shadow-e1">
      <p className="text-[13px] text-muted">{label}</p>
      <p className={`mt-1 text-3xl font-bold tabular ${tone}`}>{value}</p>
      {hint && <p className="mt-1 text-[12.5px] text-subtle">{hint}</p>}
    </div>
  );
}

export function OutreachReportPage() {
  const { t } = useI18n();
  const { user } = useAuth();
  const [all, setAll] = useState(false);
  const result = useLoad(`/reports/outreach${toQuery({ owner: all ? 'all' : 'me' })}`);
  return (
    <>
      <PageHeader title={t('nav.outreachReport')} subtitle={t('report.subtitle')} actions={user.role === 'admin' ? <TeamToggle showAll={all} onChange={setAll} /> : undefined} />
      <Loaded result={result} skeleton={<SkeletonRows rows={4} />}>
        {(report) => (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Figure label={t('report.approached')} value={report.approached} hint={t('report.messages', { count: report.messages })} />
              <Figure label={t('report.rate')} value={report.response_rate === null ? '—' : `${report.response_rate}%`} hint={t('report.rateHint')} />
              <Figure label={t('report.positive')} value={report.positive} tone="text-success-fg" />
              <Figure label={t('report.negative')} value={report.negative} tone="text-danger-fg" />
              <Figure label={t('report.noAnswer')} value={report.no_answer} />
              <Figure label={t('report.waiting')} value={report.waiting} />
              <Figure label={t('report.won')} value={report.won} tone="text-success-fg" />
            </div>
            <Card title={t('report.closeReasons')}>
              <ul className="grid gap-2 sm:grid-cols-2">
                {CLOSE_REASONS.map((reason) => (
                  <li key={reason} className="flex items-center justify-between rounded-[8px] bg-sunken px-3 py-2 text-sm">
                    <span>{t(`closeReason.${reason}`)}</span>
                    <span className="font-semibold tabular">{report.close_reasons[reason]}</span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        )}
      </Loaded>
    </>
  );
}
