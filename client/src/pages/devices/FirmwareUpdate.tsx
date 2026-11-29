import type { Device, FirmwareUpdate as Update } from '@elec/shared/api';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useCancelFirmwareUpdate, useInstallFirmware } from '@/api/queries';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/forms/errorMessage';
import { useFormatters } from '@/lib/format';
import { useNow } from '@/lib/useNow';

const recentMs = 24 * 60 * 60 * 1000;

const settled = (update: Update) => update.status === 'FINISHED' || update.status === 'TIMED_OUT';

function isRecentSuccess(update: Update, now: number): boolean {
  return settled(update) && update.outcome === 'SUCCEEDED' && isRecent(update, now);
}

function isRecentFailure(update: Update, now: number): boolean {
  const failed =
    (update.status === 'TIMED_OUT' && update.outcome === null) ||
    (settled(update) && (update.outcome === 'FAILED' || update.outcome === 'ROLLED_BACK'));
  return failed && isRecent(update, now);
}

function isRecent(update: Update, now: number): boolean {
  const at = update.finished_at ?? update.window_ends_at;
  return at === null || now - Date.parse(at) < recentMs;
}

export function FirmwareUpdate({ device }: { device: Device }) {
  const { t } = useTranslation();
  const format = useFormatters();
  const now = useNow(60_000);
  const install = useInstallFirmware(device.id);
  const cancel = useCancelFirmwareUpdate(device.id);
  const { update, available, version: current } = device.firmware;
  const fail = (error: unknown) => toast.error(errorMessage(t, error));

  if (device.role !== 'OWNER') return null;

  let text: string | null = null;
  let action: { label: string; pending: boolean; run: () => void } | null = null;
  const installAction = (label: string, version?: string) => ({
    label,
    pending: install.isPending,
    run: () => install.mutate(version, { onError: fail }),
  });

  if (update?.status === 'QUEUED') {
    text = t('app.device.firmware.queued', { version: update.version });
    action = {
      label: t('app.device.firmware.cancel'),
      pending: cancel.isPending,
      run: () => cancel.mutate(undefined, { onError: fail }),
    };
  } else if (update?.status === 'INSTALLING') {
    text = update.window_ends_at
      ? t('app.device.firmware.installing', {
          version: update.version,
          time: format.time(update.window_ends_at),
        })
      : t('app.device.firmware.installingNoTime', { version: update.version });
  } else if (update && isRecentSuccess(update, now)) {
    text = t('app.device.firmware.updated', { version: update.version });
  } else if (update && isRecentFailure(update, now)) {
    text = t('app.device.firmware.failed', {
      version: update.version,
      outcome: update.outcome
        ? t(`app.admin.updateOutcome.${update.outcome}`)
        : t('app.admin.updateStatus.TIMED_OUT'),
    });
    action = installAction(t('app.device.firmware.retry'), update.version);
  } else if (available !== null) {
    text = t('app.device.firmware.available', { version: available, current: current ?? '' });
    action = installAction(t('app.device.firmware.install'));
  }

  if (text === null) return null;
  return (
    <div
      data-motion="enter"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border px-3 py-2 text-sm"
    >
      <span>{text}</span>
      {action ? (
        <Button
          variant="outline"
          size="sm"
          className="ms-auto"
          disabled={action.pending}
          onClick={action.run}
        >
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}
