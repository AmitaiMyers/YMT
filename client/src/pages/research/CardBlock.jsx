// A card whose company is on the "Don't suggest" list says so, with who added it and why, and can be taken off the list.
// (Adding happens when closing the company – "Close company" – or on the list page and from watch lists.)

import { Ban, Undo2 } from 'lucide-react';
import { useI18n, useFormat } from '../../i18n/I18nProvider.jsx';
import { useAction } from '../../hooks/useApi.js';
import { del } from '../../api.js';
import { Button, ErrorBox, Notice } from '../../ui/index.js';
import { useCounts } from '../../app/CountsProvider.jsx';

export function CardBlockedNotice({ card, onChanged }) {
  const { t } = useI18n();
  const format = useFormat();
  const { refresh } = useCounts();
  const unblock = useAction(async () => {
    await del(`/blocked-companies/${card.blocked.id}`);
    refresh();
    onChanged();
  });
  const { blocked } = card;
  return (
    <>
      <Notice tone="signal" icon={Ban}>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span>
            <strong>{t('blocked.cardNotice')}</strong>{' '}
            {t('blocked.cardNoticeBy', { name: blocked.blocked_by_name ?? '—', date: format.date(blocked.created_at) })}
            {blocked.reason && <> · <bdi>{blocked.reason}</bdi></>}
          </span>
          <Button variant="secondary" size="sm" icon={Undo2} loading={unblock.busy} onClick={() => unblock.run()}>{t('blocked.remove')}</Button>
        </span>
      </Notice>
      {unblock.error && <ErrorBox message={unblock.error} />}
    </>
  );
}
