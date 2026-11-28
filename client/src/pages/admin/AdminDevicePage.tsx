import type { AdminDeviceDetail } from '@elec/shared/api';
import { RotateCw } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { isApiError } from '@/api/errors';
import { BackLink } from '@/components/BackLink';
import { StatusMark } from '@/components/device/StatusMark';
import { Moment, MomentRange } from '@/components/Moment';
import { OutageTags } from '@/components/OutageTags';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/forms/errorMessage';
import { useAdminDevice } from './api';
import { RequireAdmin } from './RequireAdmin';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2 first:pt-0 last:pb-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right break-words tabular-nums">{children}</dd>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card data-motion="enter">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Detail({ device }: { device: AdminDeviceDetail }) {
  const { t } = useTranslation();
  const none = t('app.admin.health.none');
  const { settings, telemetry } = device;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3" data-motion="enter">
        <h1 className="font-heading text-2xl font-bold">{device.name}</h1>
        <StatusMark state={device.state} lastSeenAt={device.last_seen_at} />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Section title={t('app.admin.device.owner')}>
          <dl className="divide-y">
            <Fact label={t('app.admin.device.owner')}>{device.owner.name}</Fact>
            <Fact label={t('app.admin.device.email')}>{device.owner.email ?? none}</Fact>
            <Fact label={t('app.admin.device.phone')}>{device.owner.phone ?? none}</Fact>
            <Fact label={t('app.admin.device.viewers')}>{device.viewers}</Fact>
            <Fact label={t('app.admin.device.created')}>
              <Moment iso={device.created_at} />
            </Fact>
          </dl>
        </Section>
        <Section title={t('app.admin.device.settings')}>
          <dl className="divide-y">
            <Fact label={t('app.admin.device.pingInterval')}>
              {t('common.duration.seconds', { value: settings.ping_interval_s })}
            </Fact>
            <Fact label={t('app.admin.device.offlineTimeout')}>
              {t('common.duration.seconds', { value: settings.offline_timeout_s })}
            </Fact>
            <Fact label={t('app.admin.device.settingsVersions')}>
              {`${settings.settings_version} / ${settings.applied_settings_version ?? none}`}
            </Fact>
            <Fact label={t('app.admin.device.autoUpdate')}>
              {settings.auto_update ? t('app.admin.device.on') : t('app.admin.device.off')}
            </Fact>
            <Fact label={t('app.admin.device.firmware')}>{device.fw_version ?? none}</Fact>
          </dl>
        </Section>
        <Section title={t('app.admin.device.telemetry')}>
          <dl className="divide-y">
            <Fact label={t('app.admin.device.rssi')}>{telemetry.rssi ?? none}</Fact>
            <Fact label={t('app.admin.device.uptime')}>
              {telemetry.uptime_s === null
                ? none
                : t('common.duration.seconds', { value: telemetry.uptime_s })}
            </Fact>
            <Fact label={t('app.admin.device.bootId')}>
              <span className="font-mono text-xs">{telemetry.boot_id ?? none}</span>
            </Fact>
            <Fact label={t('app.admin.devices.lastSeen')}>
              {device.last_seen_at ? <Moment iso={device.last_seen_at} /> : none}
            </Fact>
            <Fact label={t('app.admin.device.stateSince')}>
              <Moment iso={device.state_since} />
            </Fact>
          </dl>
        </Section>
        <Section title={t('app.admin.device.updates')}>
          {device.recent_updates.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('app.admin.device.noUpdates')}</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {device.recent_updates.map((update, index) => (
                <li
                  key={update.id}
                  data-motion="enter"
                  style={{ '--i': index } as CSSProperties}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm first:pt-0 last:pb-0"
                >
                  <span className="font-mono">{update.to_version}</span>
                  <span>
                    {update.outcome
                      ? t(`app.admin.updateOutcome.${update.outcome}`)
                      : t(`app.admin.updateStatus.${update.status}`)}
                  </span>
                  <Moment
                    iso={update.finished_at ?? update.created_at}
                    className="text-muted-foreground"
                  />
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      <Section title={t('app.admin.device.outages')}>
        {device.recent_outages.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('app.admin.device.noOutages')}</p>
        ) : (
          <ul className="flex flex-col divide-y">
            {device.recent_outages.map((outage, index) => (
              <li
                key={outage.id}
                data-motion="enter"
                style={{ '--i': index } as CSSProperties}
                className="flex flex-col gap-1 py-2 text-sm first:pt-0 last:pb-0"
              >
                {outage.ended_at ? (
                  <MomentRange from={outage.started_at} to={outage.ended_at} />
                ) : (
                  <Moment iso={outage.started_at} />
                )}
                <OutageTags outage={outage} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function Content({ id }: { id: string }) {
  const { t } = useTranslation();
  const device = useAdminDevice(id);
  if (device.data) return <Detail device={device.data} />;
  if (device.isError) {
    if (isApiError(device.error, 'not_found')) {
      return <h1 className="font-heading text-2xl font-bold">{t('app.admin.device.notFound')}</h1>;
    }
    return (
      <div role="alert" className="flex items-center gap-2 text-danger">
        <span>{errorMessage(t, device.error)}</span>
        <Button variant="outline" size="sm" onClick={() => void device.refetch()}>
          <RotateCw aria-hidden="true" />
          {t('app.common.retry')}
        </Button>
      </div>
    );
  }
  return (
    <output aria-label={t('app.common.loading')} className="flex flex-col gap-3">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-24" />
    </output>
  );
}

export function AdminDevicePage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  return (
    <RequireAdmin>
      <div className="flex flex-col gap-4">
        <BackLink to="/admin?tab=devices" label={t('app.admin.device.back')} />
        <Content id={id} />
      </div>
    </RequireAdmin>
  );
}
