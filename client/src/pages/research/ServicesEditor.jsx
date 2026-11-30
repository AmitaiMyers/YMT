// The services catalogue, editable (30.11.2026): admins rename a service, change its status – which feeds the "fit to
// our service" part of the score: ready 20, in build or in review 12, not offered 0 – and add a new one (next code of
// its line). Used in Settings → Services and from the agent form ("Edit services").

import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useLoad, useAction } from '../../hooks/useApi.js';
import { patch, post } from '../../api.js';
import { Dialog, Loaded, SkeletonRows, Table, ErrorBox, StatusBadge, Button, useToast } from '../../ui/index.js';
import { FieldRow, FieldInput } from '../../components/EntityForm.jsx';
import { useEnumOptions } from '../../enumOptions.js';
import { SERVICE_STATUSES, SERVICE_LINES } from '../../../../shared/enums.js';

const STATUS_TONE = { ready: 'success', in_build: 'info', in_review: 'info', not_offered: 'neutral' };

function StatusCell({ service, canEdit, onChanged }) {
  const { t } = useI18n();
  const options = useEnumOptions();
  const save = useAction(async (status) => {
    await patch(`/services/${service.code}`, { status });
    onChanged();
  });
  if (!canEdit) return <StatusBadge tone={STATUS_TONE[service.status]}>{t(`serviceStatus.${service.status}`)}</StatusBadge>;
  const inputId = `service-status-${service.code}`;
  return (
    <div className="min-w-44">
      <label className="sr-only" htmlFor={inputId}>{t('services.statusOf', { code: service.code })}</label>
      <FieldInput field={{ name: 'status', type: 'select', required: true, options: options('serviceStatus', SERVICE_STATUSES) }} inputId={inputId} value={service.status} onChange={(value) => save.run(value)} />
      <ErrorBox message={save.error} />
    </div>
  );
}

/** A service name, edited in the row and saved when leaving the field. */
function NameCell({ service, column, canEdit, onChanged }) {
  const { t } = useI18n();
  const [value, setValue] = useState(service[column]);
  const save = useAction(async () => {
    if (value.trim() === service[column] || value.trim() === '') return;
    await patch(`/services/${service.code}`, { [column]: value.trim() });
    onChanged();
  });
  if (!canEdit) return <bdi>{service[column]}</bdi>;
  return (
    <>
      <input
        type="text" value={value} onChange={(event) => setValue(event.target.value)} onBlur={() => save.run()} maxLength={200}
        aria-label={t(`services.${column}Of`, { code: service.code })} dir={column === 'name_he' ? 'rtl' : 'ltr'}
        className="w-full min-w-48 rounded-[6px] border border-line-strong bg-surface px-2 py-1.5 text-sm"
      />
      {save.error && <ErrorBox message={save.error} />}
    </>
  );
}

function AddServiceForm({ onAdded }) {
  const { t } = useI18n();
  const toast = useToast();
  const options = useEnumOptions();
  const [values, setValues] = useState({ line: 'GL', name_he: '', name_en: '', status: 'in_build' });
  const set = (key) => (value) => setValues((previous) => ({ ...previous, [key]: value }));
  const add = useAction(async () => {
    const service = await post('/services', values);
    toast({ title: t('services.added', { code: service.code }) });
    setValues({ line: values.line, name_he: '', name_en: '', status: 'in_build' });
    onAdded();
  });
  const input = (key, type, extra = {}) => (
    <FieldRow field={{ name: key, label: t(`services.new.${key}`), required: true }} inputId={`new-service-${key}`}>
      <FieldInput field={{ name: key, type, required: true, ...extra }} inputId={`new-service-${key}`} value={values[key]} onChange={set(key)} />
    </FieldRow>
  );
  return (
    <form className="mt-4 rounded-[10px] border border-dashed border-line-strong p-4" onSubmit={(event) => { event.preventDefault(); add.run(); }}>
      <h3 className="mb-3 text-sm font-semibold text-fg">{t('services.addTitle')}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        {input('line', 'select', { options: SERVICE_LINES.map((line) => ({ value: line, label: t(`services.line.${line}`) })) })}
        {input('name_he', 'text')}
        {input('name_en', 'text')}
        {input('status', 'select', { options: options('serviceStatus', SERVICE_STATUSES) })}
      </div>
      {add.error && <ErrorBox message={add.error} />}
      <Button type="submit" size="sm" icon={Plus} loading={add.busy} disabled={values.name_he.trim() === '' || values.name_en.trim() === ''} disabledReason={t('services.namesFirst')} className="mt-3">
        {t('services.add')}
      </Button>
    </form>
  );
}

export function ServicesTable({ canEdit }) {
  const { t } = useI18n();
  const result = useLoad('/services');
  return (
    <Loaded result={result} skeleton={<SkeletonRows rows={8} />}>
      {(services) => (
        <>
          <Table
            caption={t('services.title')}
            columns={[
              { key: 'code', label: t('services.code'), render: (service) => <span className="tabular font-medium" dir="ltr">{service.code}</span> },
              { key: 'name_he', label: t('services.nameHe'), render: (service) => <NameCell key={`${service.code}-he-${service.name_he}`} service={service} column="name_he" canEdit={canEdit} onChanged={result.reload} /> },
              { key: 'name_en', label: t('services.nameEn'), render: (service) => <NameCell key={`${service.code}-en-${service.name_en}`} service={service} column="name_en" canEdit={canEdit} onChanged={result.reload} /> },
              { key: 'status', label: t('services.status'), render: (service) => <StatusCell service={service} canEdit={canEdit} onChanged={result.reload} /> },
            ]}
            rows={services.map((service) => ({ ...service, id: service.code }))}
          />
          {canEdit && <AddServiceForm onAdded={result.reload} />}
        </>
      )}
    </Loaded>
  );
}

/** "Edit services" from the agent form: the same editable catalogue in a dialog. */
export function ServicesEditor({ onClose }) {
  const { t } = useI18n();
  return (
    <Dialog open onClose={onClose} title={t('services.title')} description={t('services.help')} width="max-w-4xl">
      <ServicesTable canEdit />
    </Dialog>
  );
}
