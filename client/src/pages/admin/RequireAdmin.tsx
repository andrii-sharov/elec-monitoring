import type { ReactNode } from 'react';
import { useSession } from '@/api/session';
import { NotFound } from '@/pages/NotFound';

export function RequireAdmin({ children }: { children: ReactNode }) {
  const { me } = useSession();
  return me?.is_admin ? children : <NotFound />;
}
