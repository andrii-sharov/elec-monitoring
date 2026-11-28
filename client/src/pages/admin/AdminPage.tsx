import { useTranslation } from 'react-i18next';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs';
import { useTabParam } from '@/lib/useTabParam';
import { adminTabs, type AdminTab } from './api';
import { DevicesPanel } from './DevicesPanel';
import { HealthPanel } from './HealthPanel';
import { NotificationsPanel } from './NotificationsPanel';
import { RequireAdmin } from './RequireAdmin';

function AdminSections() {
  const { t } = useTranslation();
  const [tab, select] = useTabParam(adminTabs, 'health');
  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-heading text-2xl font-bold" data-motion="enter">
        {t('app.admin.title')}
      </h1>
      <Tabs value={tab} onValueChange={(value) => select(value as AdminTab)}>
        <TabsList variant="pill" aria-label={t('app.admin.tabs.label')}>
          {adminTabs.map((value) => (
            <TabsTab key={value} value={value}>
              {t(`app.admin.tabs.${value}`)}
            </TabsTab>
          ))}
        </TabsList>
        <TabsPanel value="health">
          <HealthPanel />
        </TabsPanel>
        <TabsPanel value="devices">
          <DevicesPanel />
        </TabsPanel>
        <TabsPanel value="notifications">
          <NotificationsPanel />
        </TabsPanel>
      </Tabs>
    </div>
  );
}

export function AdminPage() {
  return (
    <RequireAdmin>
      <AdminSections />
    </RequireAdmin>
  );
}
