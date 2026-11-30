// Set a company's step by hand from its card (30.11.2026): one menu with the steps a person decides – back to review,
// approved, meeting, quote, became a client, rejected (it joins the excluded companies), keep in touch later – and
// "Closed without a deal", which asks for the reason. The message steps follow from the messages themselves.

import { useState } from 'react';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useAction } from '../../hooks/useApi.js';
import { post } from '../../api.js';
import { ErrorBox, useToast, usePrompt } from '../../ui/index.js';
import { useCounts } from '../../app/CountsProvider.jsx';
import { CloseCompanyDialog } from './CloseCompanyDialog.jsx';

const MANUAL_STAGES = ['review', 'approved', 'meeting', 'quote', 'won', 'rejected', 'deferred'];

/** The step shown as the menu's current value. */
function currentLabel(t, card) {
  if (card.status === 'rejected') return t('manualStage.rejected');
  if (card.status === 'deferred') return t('manualStage.deferred');
  const { journey } = card;
  if (journey.stage === 'closed') return journey.next.outcome === 'won' ? t('journeyOutcome.won') : t('flowTable.lost');
  return t(`journeyStage.${journey.stage}`);
}

export function CardStageControl({ card, onChanged }) {
  const { t } = useI18n();
  const toast = useToast();
  const prompt = usePrompt();
  const { refresh } = useCounts();
  const [closing, setClosing] = useState(false);
  const set = useAction(async (stage) => {
    const note = stage === 'rejected' || stage === 'deferred'
      ? await prompt({ title: t(`manualStage.${stage}`), label: t('blocked.reasonOptional'), confirmLabel: t('manualStage.set'), minLength: 0 })
      : '';
    if (note === null) return;
    await post(`/opportunities/${card.id}/stage`, { stage, note: note.trim() || null });
    toast({ title: t('manualStage.done', { name: card.company.name, stage: t(`manualStage.${stage}`) }) });
    refresh();
    onChanged();
  });
  return (
    <>
      <label className="flex items-center gap-2 text-sm text-muted">
        {t('manualStage.label')}
        <select
          className="rounded-[8px] border border-line-strong bg-surface px-3 py-2 text-sm font-semibold text-fg"
          value="" disabled={set.busy}
          onChange={(event) => (event.target.value === 'lost' ? setClosing(true) : set.run(event.target.value))}
        >
          <option value="" disabled>{currentLabel(t, card)}</option>
          {MANUAL_STAGES.map((stage) => <option key={stage} value={stage}>{t(`manualStage.${stage}`)}</option>)}
          {card.status === 'accepted' && <option value="lost">{t('flowTable.lost')}…</option>}
        </select>
      </label>
      {set.error && <ErrorBox message={set.error} />}
      {closing && <CloseCompanyDialog card={card} onClose={() => setClosing(false)} onClosed={() => { setClosing(false); onChanged(); }} />}
    </>
  );
}
