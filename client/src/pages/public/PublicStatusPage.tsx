import type { PublicStatus } from '@elec/shared/api';
import { RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { isApiError } from '@/api/errors';
import { usePublicStatus } from '@/api/queries';
import { BrandMark, Wordmark } from '@/components/BrandMark';
import { PowerCard } from '@/components/device/PowerCard';
import { StatusMark } from '@/components/device/StatusMark';
import { Illustration } from '@/components/Illustration';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { PowerStrip } from '@/components/PowerStrip';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/forms/errorMessage';
import { DeviceHistory } from '../devices/history/DeviceHistory';
import { PublicPeople } from './PublicPeople';

export function PublicStatusPage() {
  const { token = '' } = useParams();
  return (
    <PublicShell>
      <meta name="robots" content="noindex" />
      <meta name="referrer" content="no-referrer" />
      <PublicBody token={token} />
    </PublicShell>
  );
}

function PublicShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-svh flex-col">
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between gap-2 px-4 py-3 sm:px-6">
        <Link
          to="/"
          className="flex min-w-0 items-center gap-2 rounded-md focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <BrandMark className="size-7" />
          <Wordmark className="truncate text-sm sm:text-base" />
        </Link>
        <LanguageSwitcher />
      </header>
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 p-4 sm:px-6 sm:pt-6">
        {children}
      </main>
      <footer className="mx-auto w-full max-w-5xl px-4 py-6 text-sm text-muted-foreground sm:px-6">
        <Link
          to="/"
          className="underline underline-offset-4 transition-colors duration-(--app-motion-duration) hover:text-foreground"
        >
          {t('app.publicPage.cta')}
        </Link>
      </footer>
    </div>
  );
}

function PublicBody({ token }: { token: string }) {
  const { t } = useTranslation();
  const status = usePublicStatus(token);

  if (
    isApiError(status.error, 'expired') ||
    (isApiError(status.error) && status.error.status === 400)
  ) {
    return (
      <div data-motion="enter" className="flex flex-col items-start gap-3">
        <Illustration name="notFound" className="w-44" />
        <h1 className="font-heading text-2xl font-bold">{t('app.publicPage.goneTitle')}</h1>
        <p className="text-muted-foreground">{t('app.publicPage.goneBody')}</p>
      </div>
    );
  }
  if (status.isError && !status.data) {
    return (
      <div role="alert" className="flex items-center gap-2 text-danger">
        <span>{errorMessage(t, status.error)}</span>
        <Button variant="outline" size="sm" onClick={() => void status.refetch()}>
          <RotateCw aria-hidden="true" />
          {t('app.common.retry')}
        </Button>
      </div>
    );
  }
  if (!status.data) {
    return (
      <output aria-label={t('app.common.loading')} className="flex flex-col gap-3">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-24" />
      </output>
    );
  }
  return <PublicStatusView status={status.data} token={token} />;
}

function PublicStatusView({ status, token }: { status: PublicStatus; token: string }) {
  const { t } = useTranslation();
  const history = status.level !== 'STATE';
  const strip = history && status.state !== 'PENDING';
  return (
    <>
      <div data-motion="enter" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="font-heading text-2xl font-bold break-words sm:text-3xl">{status.name}</h1>
          <StatusMark state={status.state} lastSeenAt={status.last_seen_at} />
        </div>
        <div className={strip ? 'grid gap-3 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]' : ''}>
          <PowerCard device={status} />
          {strip ? (
            <div className="flex flex-col gap-4 rounded-xl bg-card p-5 text-card-foreground shadow-(--app-surface-shadow) ring-1 ring-(--app-surface-ring) sm:p-6">
              <PowerStrip source={{ token }} />
            </div>
          ) : null}
        </div>
      </div>
      {history ? (
        <section aria-labelledby="public-history-title" className="flex flex-col gap-3">
          <h2
            id="public-history-title"
            data-motion="enter"
            className="font-heading text-lg font-medium"
          >
            {t('app.publicPage.history')}
          </h2>
          <DeviceHistory source={{ token }} />
        </section>
      ) : null}
      {status.people ? <PublicPeople people={status.people} /> : null}
    </>
  );
}
