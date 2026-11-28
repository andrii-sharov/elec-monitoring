import {
  adminDeviceDetailSchema,
  adminDevicesPageSchema,
  adminDevicesSummarySchema,
  adminHealthSchema,
  adminNotificationsSchema,
  type AdminDevicesQuery,
} from '@elec/shared/api';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { pollMs } from '@/api/queries';
import { useSession } from '@/api/session';

export const adminTabs = ['health', 'devices', 'notifications'] as const;
export type AdminTab = (typeof adminTabs)[number];

export function useAdminHealth() {
  const { api } = useSession();
  return useQuery({
    queryKey: ['admin', 'health'],
    queryFn: () => api.request('/api/admin/health', { schema: adminHealthSchema }),
    refetchInterval: pollMs.device,
  });
}

export function useAdminNotifications() {
  const { api } = useSession();
  return useQuery({
    queryKey: ['admin', 'notifications'],
    queryFn: () => api.request('/api/admin/notifications', { schema: adminNotificationsSchema }),
    refetchInterval: pollMs.device,
  });
}

export function useAdminSummary() {
  const { api } = useSession();
  return useQuery({
    queryKey: ['admin', 'summary'],
    queryFn: () => api.request('/api/admin/devices/summary', { schema: adminDevicesSummarySchema }),
    refetchInterval: pollMs.devices,
  });
}

export function useAdminDevices(query: Omit<AdminDevicesQuery, 'cursor' | 'limit'>) {
  const { api } = useSession();
  return useInfiniteQuery({
    queryKey: ['admin', 'devices', query],
    queryFn: ({ pageParam }) =>
      api.request('/api/admin/devices', {
        query: { ...query, cursor: pageParam },
        schema: adminDevicesPageSchema,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
}

export function useAdminDevice(id: string) {
  const { api } = useSession();
  return useQuery({
    queryKey: ['admin', 'device', id],
    queryFn: () =>
      api.request(`/api/admin/devices/${encodeURIComponent(id)}`, {
        schema: adminDeviceDetailSchema,
      }),
  });
}
