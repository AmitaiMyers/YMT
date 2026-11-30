// The services catalogue (decision 30: one catalogue, IL and GL lines), editable by admins – see research/ServicesEditor.

import { useI18n } from '../../i18n/I18nProvider.jsx';
import { useAuth } from '../../auth/AuthProvider.jsx';
import { Card } from '../../ui/index.js';
import { ServicesTable } from '../research/ServicesEditor.jsx';

export function ServicesSettings() {
  const { t } = useI18n();
  const { user } = useAuth();
  return (
    <Card title={t('services.title')} padded>
      <p className="mb-4 text-sm text-muted">{t('services.help')}</p>
      <ServicesTable canEdit={user.role === 'admin'} />
    </Card>
  );
}
