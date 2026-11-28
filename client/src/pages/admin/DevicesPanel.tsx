import { deviceStates, type DeviceState } from '@elec/shared';
import type { AdminDevice } from '@elec/shared/api';
import { Search } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { StatusMark } from '@/components/device/StatusMark';
import { Moment } from '@/components/Moment';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Segment, SegmentedControl } from '@/components/ui/segmented-control';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAdminDevices, useAdminSummary } from './api';
import { QueryGate } from './QueryGate';
import { useDebouncedValue } from './useDebouncedValue';

const ANY = '';
const searchDelayMs = 300;

function setParam(params: URLSearchParams, key: string, value: string) {
  const next = new URLSearchParams(params);
  if (value) next.set(key, value);
  else next.delete(key);
  return next;
}

function DeviceRow({ device, index }: { device: AdminDevice; index: number }) {
  const { t } = useTranslation();
  const none = t('app.admin.health.none');
  return (
    <li data-motion="enter" style={{ '--i': index } as CSSProperties}>
      <Link
        to={`/admin/devices/${device.id}`}
        viewTransition
        className="grid gap-1.5 rounded-xl border bg-card p-3 text-sm transition-colors hover:bg-secondary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1fr)] sm:items-center sm:gap-4"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="truncate font-medium">{device.name}</span>
          <StatusMark state={device.state} />
        </span>
        <span className="min-w-0 truncate text-muted-foreground">
          {device.owner.email ?? device.owner.phone ?? device.owner.name}
        </span>
        <span className="text-muted-foreground">
          {device.last_seen_at ? <Moment iso={device.last_seen_at} /> : none}
        </span>
        <span className="font-mono text-muted-foreground">{device.fw_version ?? none}</span>
      </Link>
    </li>
  );
}

export function DevicesPanel() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const state = deviceStates.find((value) => value === params.get('state')) ?? null;
  const firmware = params.get('firmware') ?? ANY;
  const [text, setText] = useState(q);
  const debounced = useDebouncedValue(text.trim(), searchDelayMs);
  const summary = useAdminSummary();
  const devices = useAdminDevices({
    q: q || undefined,
    state: state ?? undefined,
    firmware: firmware || undefined,
  });

  useEffect(() => {
    if (debounced === q) return;
    setParams((previous) => setParam(previous, 'q', debounced), { replace: true });
  }, [debounced, q, setParams]);

  const update = (key: string, value: string) =>
    setParams((previous) => setParam(previous, key, value), { replace: true });

  const versions = (summary.data?.by_firmware ?? []).flatMap((entry) =>
    entry.version === null ? [] : [entry.version],
  );
  const firmwareItems = [
    { value: ANY, label: t('app.admin.devices.anyFirmware') },
    ...versions.map((version) => ({ value: version, label: version })),
  ];
  const chips: { value: DeviceState | null; label: string; count: number | undefined }[] = [
    { value: null, label: t('app.admin.devices.all'), count: summary.data?.total },
    ...deviceStates.map((value) => ({
      value,
      label: t(`app.state.${value}`),
      count: summary.data?.by_state[value],
    })),
  ];

  return (
    <div className="flex flex-col gap-4">
      <SegmentedControl label={t('app.admin.devices.stateFilter')}>
        {chips.map((chip) => (
          <Segment
            key={chip.value ?? 'all'}
            aria-pressed={state === chip.value}
            onClick={() => update('state', chip.value ?? '')}
          >
            {chip.label}
            {chip.count === undefined ? null : (
              <span className="ml-1.5 tabular-nums opacity-70">{chip.count}</span>
            )}
          </Segment>
        ))}
      </SegmentedControl>
      <div className="flex flex-wrap gap-2 max-sm:flex-col">
        <div className="relative min-w-0 flex-1 sm:max-w-md">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            className="pl-9"
            value={text}
            maxLength={100}
            aria-label={t('app.admin.devices.search')}
            placeholder={t('app.admin.devices.search')}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <Select
          items={firmwareItems}
          value={firmware}
          onValueChange={(next) => update('firmware', next ?? ANY)}
        >
          <SelectTrigger
            aria-label={t('app.admin.devices.firmwareFilter')}
            className="max-sm:w-full"
          >
            <SelectValue widthOf={firmwareItems.map((item) => item.label)} />
          </SelectTrigger>
          <SelectContent align="start">
            {firmwareItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <QueryGate query={devices}>
        {(data) => {
          const items = data.pages.flatMap((page) => page.items);
          if (items.length === 0) {
            return <p className="text-muted-foreground">{t('app.admin.devices.empty')}</p>;
          }
          return (
            <div className="flex flex-col items-start gap-3 self-stretch">
              <ul className="flex flex-col gap-2 self-stretch">
                {items.map((device, index) => (
                  <DeviceRow key={device.id} device={device} index={index} />
                ))}
              </ul>
              {devices.hasNextPage ? (
                <Button
                  variant="outline"
                  disabled={devices.isFetchingNextPage}
                  onClick={() => void devices.fetchNextPage()}
                >
                  {t('app.admin.devices.loadMore')}
                </Button>
              ) : null}
            </div>
          );
        }}
      </QueryGate>
    </div>
  );
}
