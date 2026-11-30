// "Close company" (30.11.2026, Tomer's requests 5 and 21–24): the one way to close a company. Won – it became a client –
// or closed without a deal, with the reason (no answer, not interested, not relevant, other) and a short note.
// "Don't suggest again" (on by default for a lost one) keeps the agents from bringing it back.

import { useState } from 'react';
import { Trophy, CircleX } from 'lucide-react';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useAction } from '../../hooks/useApi.js';
import { post } from '../../api.js';
import { Dialog, Button, ErrorBox, useToast } from '../../ui/index.js';
import { FieldRow, FieldInput } from '../../components/EntityForm.jsx';
import { useCounts } from '../../app/CountsProvider.jsx';
import { CLOSE_REASONS } from '../../../../shared/enums.js';

export function CloseCompanyDialog({ card, initialOutcome = 'lost', onClose, onClosed }) {
  const { t } = useI18n();
  const toast = useToast();
  const { refresh } = useCounts();
  const [outcome, setOutcome] = useState(initialOutcome);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [dontSuggest, setDontSuggest] = useState(true);
  const lost = outcome === 'lost';
  const close = useAction(async () => {
    await post(`/opportunities/${card.id}/close`, {
      outcome, reason: lost ? reason : null, note: note.trim() || null, dont_suggest: lost && dontSuggest,
    });
    toast({ title: lost ? t('close.lostToast', { name: card.company.name }) : t('close.wonToast', { name: card.company.name }) });
    refresh();
    onClosed();
  });
  const choice = (value, Icon, label) => (
    <label className={`flex cursor-pointer items-center gap-2 rounded-[10px] border p-3 text-sm font-medium ${outcome === value ? 'border-link bg-info-soft' : 'border-line-strong hover:bg-hover'}`}>
      <input type="radio" name="close-outcome" checked={outcome === value} onChange={() => setOutcome(value)} />
      <Icon aria-hidden="true" size={17} className={value === 'won' ? 'text-success-fg' : 'text-danger-fg'} />
      {label}
    </label>
  );
  return (
    <Dialog open onClose={onClose} title={t('close.title', { name: card.company.name })} description={t('close.hint')} width="max-w-lg">
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); close.run(); }}>
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="sr-only">{t('close.outcome')}</legend>
          {choice('lost', CircleX, t('close.lost'))}
          {choice('won', Trophy, t('close.won'))}
        </fieldset>
        {lost && (
          <FieldRow field={{ name: 'reason', label: t('close.reason'), required: true }} inputId="close-reason">
            <FieldInput
              field={{ name: 'reason', type: 'select', required: true, options: CLOSE_REASONS.map((value) => ({ value, label: t(`closeReason.${value}`) })) }}
              inputId="close-reason" value={reason} onChange={setReason}
            />
          </FieldRow>
        )}
        <FieldRow field={{ name: 'note', label: t('close.note') }} inputId="close-note">
          <FieldInput field={{ name: 'note', type: 'text' }} inputId="close-note" value={note} onChange={setNote} />
        </FieldRow>
        {lost && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={dontSuggest} onChange={(event) => setDontSuggest(event.target.checked)} />
            {t('close.dontSuggest')}
          </label>
        )}
        {close.error && <ErrorBox message={close.error} />}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant={lost ? 'danger' : 'success'} loading={close.busy} disabled={lost && reason === ''} disabledReason={t('close.reasonFirst')}>
            {t('close.confirm')}
          </Button>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
        </div>
      </form>
    </Dialog>
  );
}
