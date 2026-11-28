import type { AdminHealth } from '@elec/shared/api';
import { useTranslation } from 'react-i18next';
import { Moment } from '@/components/Moment';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useFormatters } from '@/lib/format';
import { useAdminHealth } from './api';
import { QueryGate } from './QueryGate';

type Tone = 'OK' | 'STALE' | 'MISSING' | 'DEGRADED';

const toneClass: Record<Tone, string> = {
  OK: 'border-status-online/70 text-status-online',
  STALE: 'border-warning/70 text-warning',
  MISSING: 'border-destructive/70 text-destructive',
  DEGRADED: 'border-warning/70 text-warning',
};

function StatusBadge({ status }: { status: Tone }) {
  const { t } = useTranslation();
  return (
    <Badge variant="outline" className={toneClass[status]}>
      {t(`app.admin.status.${status}`)}
    </Badge>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="font-heading text-lg font-medium">{children}</dd>
    </div>
  );
}

function Health({ health }: { health: AdminHealth }) {
  const { t } = useTranslation();
  const format = useFormatters();
  const none = t('app.admin.health.none');
  return (
    <div className="flex flex-col gap-4">
      <Card data-motion="enter">
        <CardHeader>
          <CardTitle>{t('app.admin.health.overall')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <StatusBadge status={health.status} />
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Stat label={t('app.admin.health.instance')}>
              <span className="font-mono text-sm break-all">{health.instance.id}</span>
            </Stat>
            <Stat label={t('app.admin.health.uptime')}>
              {format.duration(health.instance.uptime_s)}
            </Stat>
            <Stat label={t('app.admin.health.database')}>
              {t('app.admin.health.latency', { ms: health.database.latency_ms })}
            </Stat>
          </dl>
        </CardContent>
      </Card>
      <Card data-motion="enter">
        <CardHeader>
          <CardTitle>{t('app.admin.health.workers')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col divide-y">
            {health.workers.map((worker) => (
              <li
                key={worker.worker}
                className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
              >
                <span className="font-medium">{worker.worker}</span>
                <span className="flex items-center gap-3 text-sm text-muted-foreground">
                  {worker.age_s === null ? (
                    t('app.admin.health.noBeat')
                  ) : (
                    <time>{t('app.admin.health.age', { age: format.duration(worker.age_s) })}</time>
                  )}
                  <StatusBadge status={worker.status} />
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <Card data-motion="enter">
        <CardHeader>
          <CardTitle>{t('app.admin.health.errors')}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Stat label={t('app.admin.health.lastHour')}>{health.errors.last_hour}</Stat>
            <Stat label={t('app.admin.health.last24h')}>{health.errors.last_24h}</Stat>
            <Stat label={t('app.admin.health.lastError')}>
              {health.errors.last_error_at ? <Moment iso={health.errors.last_error_at} /> : none}
            </Stat>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

export function HealthPanel() {
  const query = useAdminHealth();
  return <QueryGate query={query}>{(health) => <Health health={health} />}</QueryGate>;
}
