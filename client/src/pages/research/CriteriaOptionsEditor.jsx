// The team's own entries in the agent form's "needs" or "sectors" list (30.11.2026): rename one (saved when leaving
// the field), remove one, add a new one. The fixed entries the agent sorts cards by stay as they are.

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useAction } from '../../hooks/useApi.js';
import { del, patch, post } from '../../api.js';
import { Button, IconButton, Dialog, ErrorBox } from '../../ui/index.js';

const INPUT_CLASS = 'w-full rounded-[6px] border border-line-strong bg-surface px-2.5 py-2 text-sm';

function OptionRow({ option, onChanged, onRenamed }) {
  const { t } = useI18n();
  const [name, setName] = useState(option.name);
  const rename = useAction(async () => {
    const next = name.trim();
    if (next === option.name || next === '') return;
    await patch(`/criteria-options/${option.id}`, { name: next });
    onRenamed(option.name, next);
    onChanged();
  });
  const remove = useAction(async () => {
    await del(`/criteria-options/${option.id}`);
    onChanged();
  });
  return (
    <li className="py-2">
      <div className="flex items-center gap-2">
        <input type="text" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} onBlur={() => rename.run()}
          aria-label={t('criteriaOptions.nameOf', { name: option.name })} className={INPUT_CLASS} />
        <IconButton icon={Trash2} label={t('criteriaOptions.remove', { name: option.name })} disabled={remove.busy} onClick={() => remove.run()} />
      </div>
      <ErrorBox message={rename.error ?? remove.error} />
    </li>
  );
}

/** @param {{ kind: 'need' | 'sector', options: {id: number, kind: string, name: string}[], onChanged: () => void, onRenamed: (from: string, to: string) => void, onClose: () => void }} props */
export function CriteriaOptionsEditor({ kind, options, onChanged, onRenamed, onClose }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const add = useAction(async () => {
    await post('/criteria-options', { kind, name: name.trim() });
    setName('');
    onChanged();
  });
  const own = options.filter((option) => option.kind === kind);
  const taken = own.some((option) => option.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <Dialog open onClose={onClose} title={t(`criteriaOptions.title.${kind}`)} description={t('criteriaOptions.help')} width="max-w-lg">
      {own.length === 0
        ? <p className="text-sm text-muted">{t('criteriaOptions.empty')}</p>
        : <ul className="divide-y divide-line">{own.map((option) => <OptionRow key={`${option.id}-${option.name}`} option={option} onChanged={onChanged} onRenamed={onRenamed} />)}</ul>}
      <form className="mt-4 flex items-end gap-2 rounded-[10px] border border-dashed border-line-strong p-3" onSubmit={(event) => { event.preventDefault(); add.run(); }}>
        <label className="flex-1 text-sm font-medium text-fg">
          {t(`criteriaOptions.new.${kind}`)}
          <input type="text" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} className={`mt-1.5 ${INPUT_CLASS}`} />
        </label>
        <Button type="submit" icon={Plus} loading={add.busy} disabled={name.trim() === '' || taken} disabledReason={taken ? t('criteriaOptions.taken') : t('criteriaOptions.nameFirst')}>{t('criteriaOptions.add')}</Button>
      </form>
      <ErrorBox message={add.error} />
    </Dialog>
  );
}
