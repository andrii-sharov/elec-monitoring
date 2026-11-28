import type { AdminNotifications } from '@elec/shared/api';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Moment } from '@/components/Moment';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAdminNotifications } from './api';
import { QueryGate } from './QueryGate';

function eventKey(event: string) {
  return event.replace('device.', '');
}

function Notifications({ data }: { data: AdminNotifications }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <Card data-motion="enter">
        <CardHeader>
          <CardTitle>{t('app.admin.notifications.queue')}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-2 text-sm text-muted-foreground">
            {t('app.admin.notifications.counts')}
          </p>
          <ul className="flex flex-col divide-y">
            {data.queue.map((row) => (
              <li
                key={row.type}
                className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
              >
                <span className="font-medium">{t(`app.channel.type.${row.type}`)}</span>
                <span className="flex items-center gap-3 text-sm">
                  {row.oldest_due_at ? (
                    <span className="text-muted-foreground">
                      {t('app.admin.notifications.oldestDue')} <Moment iso={row.oldest_due_at} />
                    </span>
                  ) : null}
                  <span className="font-medium tabular-nums">
                    {`${row.queued} / ${row.retrying} / ${row.due}`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <section className="flex flex-col gap-2">
        <h2 className="font-heading text-lg font-medium" data-motion="enter">
          {t('app.admin.notifications.recent')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('app.admin.notifications.failures', { count: data.failures_24h })}
        </p>
        {data.recent_failures.length === 0 ? (
          <p className="text-muted-foreground">{t('app.admin.notifications.noFailures')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data.recent_failures.map((failure, index) => (
              <li
                key={failure.id}
                data-motion="enter"
                style={{ '--i': index } as CSSProperties}
                className="flex flex-col gap-1 rounded-xl border bg-card p-3 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {t(`app.notifications.events.${eventKey(failure.event)}`)}
                  </span>
                  <Badge variant="secondary">{t(`app.channel.type.${failure.channel_type}`)}</Badge>
                  <span className="text-muted-foreground">
                    {t('app.admin.notifications.attempts', { count: failure.attempts })}
                  </span>
                  {failure.last_attempt_at ? (
                    <Moment iso={failure.last_attempt_at} className="text-muted-foreground" />
                  ) : null}
                </div>
                <p className="break-words text-danger">
                  {failure.last_error ?? t('app.admin.notifications.noError')}
                </p>
                <Link
                  to={`/admin/devices/${failure.device.id}`}
                  viewTransition
                  className="w-fit rounded-sm text-primary underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  {failure.device.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function NotificationsPanel() {
  const query = useAdminNotifications();
  return <QueryGate query={query}>{(data) => <Notifications data={data} />}</QueryGate>;
}
