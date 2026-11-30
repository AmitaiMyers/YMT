// Excluded companies (27.11.2026; renamed 30.11): every company no agent may suggest again – added by hand, from a watch
// list or when closing it, plus every company rejected or closed as not relevant. Each has the team's own
// classification, typed by hand (suggestions from the ones already used), and the list can be filtered by it.

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Ban, Undo2 } from 'lucide-react';
import { useI18n, useFormat } from '../../i18n/I18nProvider.jsx';
import { useLoad, useAction } from '../../hooks/useApi.js';
import { post, patch, del } from '../../api.js';
import { Card, Loaded, PageHeader, Table, Button, SkeletonRows, EmptyState, ErrorBox, useToast, useConfirm } from '../../ui/index.js';
import { FieldRow, FieldInput } from '../../components/EntityForm.jsx';

function AddBlockForm({ onAdded, categories }) {
  const { t } = useI18n();
  const toast = useToast();
  const [values, setValues] = useState({ name: '', website: '', category: '', reason: '' });
  const set = (field) => (value) => setValues((previous) => ({ ...previous, [field]: value }));
  const add = useAction(async () => {
    await post('/blocked-companies', { name: values.name, website: values.website || null, category: values.category.trim() || null, reason: values.reason || null });
    toast({ title: t('blocked.added', { name: values.name }) });
    setValues({ name: '', website: '', category: '', reason: '' });
    onAdded();
  });
  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); add.run(); }}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <FieldRow field={{ name: 'name', label: t('blocked.company'), required: true }} inputId="block-name">
          <FieldInput field={{ name: 'name', type: 'text', required: true }} inputId="block-name" value={values.name} onChange={set('name')} />
        </FieldRow>
        <FieldRow field={{ name: 'website', label: t('blocked.website') }} inputId="block-website">
          <FieldInput field={{ name: 'website', type: 'text' }} inputId="block-website" value={values.website} onChange={set('website')} />
        </FieldRow>
        <FieldRow field={{ name: 'category', label: t('blocked.category'), help: t('blocked.categoryHelp') }} inputId="block-category">
          <CategoryInput id="block-category" value={values.category} onChange={set('category')} categories={categories} />
        </FieldRow>
        <FieldRow field={{ name: 'reason', label: t('blocked.reason') }} inputId="block-reason">
          <FieldInput field={{ name: 'reason', type: 'text' }} inputId="block-reason" value={values.reason} onChange={set('reason')} />
        </FieldRow>
      </div>
      {add.error && <ErrorBox message={add.error} />}
      <Button type="submit" variant="danger" icon={Ban} loading={add.busy} disabled={values.name.trim() === ''} disabledReason={t('blocked.nameFirst')}>
        {t('blocked.add')}
      </Button>
    </form>
  );
}

const CATEGORY_LIST_ID = 'excluded-categories';

/** Free text with the classifications already used as suggestions. */
function CategoryInput({ id, value, onChange, onBlur, label, categories }) {
  return (
    <>
      <input
        id={id} type="text" list={CATEGORY_LIST_ID} value={value} aria-label={label} maxLength={100}
        onChange={(event) => onChange(event.target.value)} onBlur={onBlur}
        className="w-full rounded-[6px] border border-line-strong bg-surface px-3 py-2 text-sm"
      />
      <datalist id={CATEGORY_LIST_ID}>{categories.map((category) => <option key={category} value={category} />)}</datalist>
    </>
  );
}

/** The classification of one company, edited in the row and saved when leaving the field. */
function CategoryCell({ block, categories, onSaved }) {
  const { t } = useI18n();
  const [value, setValue] = useState(block.category ?? '');
  const save = useAction(async () => {
    if (value.trim() === (block.category ?? '')) return;
    await patch(`/blocked-companies/${block.id}`, { category: value.trim() || null });
    onSaved();
  });
  return (
    <>
      <CategoryInput id={`category-${block.id}`} label={t('blocked.categoryFor', { name: block.name })} value={value} onChange={setValue} onBlur={() => save.run()} categories={categories} />
      {save.error && <ErrorBox message={save.error} />}
    </>
  );
}

export function BlockedCompaniesPage() {
  const { t } = useI18n();
  const format = useFormat();
  const toast = useToast();
  const confirm = useConfirm();
  const result = useLoad('/blocked-companies');
  const [filter, setFilter] = useState('');
  const categories = result.data ? [...new Set(result.data.map((block) => block.category).filter(Boolean))].sort() : [];
  const remove = useAction(async (block) => {
    const ok = await confirm({ title: t('blocked.remove'), body: t('blocked.removeBody', { name: block.name }), confirmLabel: t('blocked.remove') });
    if (!ok) return;
    await del(`/blocked-companies/${block.id}`);
    toast({ title: t('blocked.removed', { name: block.name }) });
    result.reload();
  });
  return (
    <>
      <PageHeader title={t('nav.blocked')} subtitle={t('blocked.subtitle')} />
      <div className="space-y-6">
        <Card title={t('blocked.addTitle')}><AddBlockForm onAdded={result.reload} categories={categories} /></Card>
        {remove.error && <ErrorBox message={remove.error} />}
        <Card>
          <Loaded result={result} skeleton={<SkeletonRows rows={5} />}>
            {(blocks) => (
              <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted">{t('blocked.filter')}</span>
                {['', ...categories, '-'].map((category) => (
                  <Button key={category || 'all'} size="sm" variant={filter === category ? 'primary' : 'secondary'} aria-pressed={filter === category} onClick={() => setFilter(category)}>
                    {category === '' ? t('blocked.all', { count: blocks.length })
                      : category === '-' ? t('blocked.unclassified', { count: blocks.filter((block) => !block.category).length })
                        : `${category} (${blocks.filter((block) => block.category === category).length})`}
                  </Button>
                ))}
              </div>
              <Table
                caption={t('nav.blocked')}
                columns={[
                  { key: 'name', label: t('blocked.company'), render: (block) => (block.card_id
                    ? <Link className="font-medium text-link hover:underline" to={`/research/cards/${block.card_id}`}><bdi>{block.name}</bdi></Link>
                    : <bdi className="font-medium">{block.name}</bdi>) },
                  { key: 'domain', label: t('blocked.website'), render: (block) => (block.domain ? <span dir="ltr">{block.domain}</span> : '—') },
                  { key: 'category', label: t('blocked.category'), render: (block) => <CategoryCell key={`${block.id}-${block.category}`} block={block} categories={categories} onSaved={result.reload} /> },
                  { key: 'reason', label: t('blocked.reason') },
                  { key: 'blocked_by_name', label: t('blocked.by'), render: (block) => <div>{block.blocked_by_name ?? '—'}<div className="text-[13px] text-subtle">{format.date(block.created_at)}</div></div> },
                  { key: 'remove', label: <span className="sr-only">{t('blocked.remove')}</span>, render: (block) => (
                    <Button variant="ghost" size="sm" icon={Undo2} onClick={() => remove.run(block)}>{t('blocked.remove')}</Button>
                  ) },
                ]}
                rows={blocks.filter((block) => filter === '' || (filter === '-' ? !block.category : block.category === filter))}
                empty={<EmptyState icon={Ban} title={t('blocked.none')}>{t('blocked.noneHint')}</EmptyState>}
              />
              </>
            )}
          </Loaded>
        </Card>
      </div>
    </>
  );
}
