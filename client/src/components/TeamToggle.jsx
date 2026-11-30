// "Show the whole team" / "Show only mine" (Tomer's requests 11 and 31): one wording and one look on every screen that
// can show everyone's companies. Admins only; the screens decide what "mine" and "all" mean for their rows.

import { Users } from 'lucide-react';
import { useI18n } from '../i18n/I18nProvider.jsx';
import { Button } from '../ui/index.js';

export function TeamToggle({ showAll, onChange }) {
  const { t } = useI18n();
  return (
    <Button variant="secondary" icon={Users} aria-pressed={showAll} onClick={() => onChange(!showAll)}>
      {showAll ? t('team.showMine') : t('team.showAll')}
    </Button>
  );
}
