import type { DeviceListItem } from '@elec/shared/api';
import type { HistoryOutage } from './week';

export type PowerView = Pick<DeviceListItem, 'name' | 'state' | 'state_since' | 'last_seen_at'> & {
  open_outage: HistoryOutage | null;
};

export function stateStart(device: PowerView) {
  return device.state === 'OFFLINE' && device.open_outage
    ? device.open_outage.started_at
    : device.state_since;
}
