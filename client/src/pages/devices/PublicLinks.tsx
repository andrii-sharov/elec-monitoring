import type { Device, PublicLink } from '@elec/shared/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, Link2, Pencil, Plus, Trash2 } from 'lucide-react';
import { type CSSProperties, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { revokePublicLink } from '@/api/endpoints';
import { queryKeys, usePublicLinks } from '@/api/queries';
import { useSession } from '@/api/session';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Moment } from '@/components/Moment';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/forms/errorMessage';
import { useFormatters } from '@/lib/format';
import { useNow } from '@/lib/useNow';
import { PublicLinkDialog } from './PublicLinkDialog';

type Editing = { link: PublicLink | null } | null;

export function PublicLinks({ device }: { device: Device }) {
  const { t } = useTranslation();
  const links = usePublicLinks(device.id);
  const now = useNow(60_000);
  const [editing, setEditing] = useState<Editing>(null);

  let body;
  if (links.isPending) {
    body = (
      <output aria-label={t('app.common.loading')}>
        <Skeleton className="h-10" />
      </output>
    );
  } else if (links.error) {
    body = (
      <p role="alert" className="text-danger">
        {errorMessage(t, links.error)}
      </p>
    );
  } else if (links.data.items.length === 0) {
    body = (
      <p data-motion="enter" className="text-sm text-muted-foreground">
        {t('app.publicLinks.empty')}
      </p>
    );
  } else {
    body = (
      <ul className="flex flex-col divide-y rounded-lg border">
        {links.data.items.map((link, index) => (
          <LinkRow
            key={link.id}
            deviceId={device.id}
            name={link.label ?? device.name}
            link={link}
            index={index}
            expired={link.expires_at !== null && new Date(link.expires_at).getTime() <= now}
            onEdit={() => setEditing({ link })}
          />
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby="public-links-title" className="flex flex-col gap-2">
      <div data-motion="enter" className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-1">
          <h3 id="public-links-title" className="flex items-center gap-2 font-medium">
            <Link2 aria-hidden="true" className="size-4" />
            {t('app.publicLinks.title')}
          </h3>
          <p className="text-sm text-muted-foreground">{t('app.publicLinks.hint')}</p>
        </div>
        <Button variant="outline" onClick={() => setEditing({ link: null })}>
          <Plus aria-hidden="true" />
          {t('app.publicLinks.create')}
        </Button>
      </div>
      {body}
      <PublicLinkDialog
        deviceId={device.id}
        link={editing?.link ?? null}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
      />
    </section>
  );
}

function LinkRow({
  deviceId,
  name,
  link,
  index,
  expired,
  onEdit,
}: {
  deviceId: string;
  name: string;
  link: PublicLink;
  index: number;
  expired: boolean;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const format = useFormatters();
  return (
    <li
      data-motion="enter"
      style={{ '--i': index } as CSSProperties}
      className="flex items-start gap-3 p-3"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={link.label ? 'font-medium' : 'font-medium text-muted-foreground'}>
            {name}
          </span>
          <Badge variant="secondary">{t(`app.publicLinks.levels.${link.level}`)}</Badge>
          {expired ? <Badge variant="outline">{t('app.publicLinks.expired')}</Badge> : null}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <Moment iso={link.created_at}>
            {t('app.publicLinks.created', { moment: format.moment(link.created_at) })}
          </Moment>
          {expired ? null : link.expires_at ? (
            <Moment iso={link.expires_at}>
              {t('app.publicLinks.expires', { moment: format.moment(link.expires_at) })}
            </Moment>
          ) : (
            <span>{t('app.publicLinks.neverExpires')}</span>
          )}
          {link.last_viewed_at ? (
            <Moment iso={link.last_viewed_at}>
              {t('app.publicLinks.viewed', { moment: format.moment(link.last_viewed_at) })}
            </Moment>
          ) : (
            <span>{t('app.publicLinks.neverViewed')}</span>
          )}
        </div>
      </div>
      <LinkActions
        deviceId={deviceId}
        linkId={link.id}
        name={t('app.publicLinks.actions', {
          name,
          level: t(`app.publicLinks.levels.${link.level}`),
          moment: format.moment(link.created_at),
        })}
        onEdit={onEdit}
      />
    </li>
  );
}

function LinkActions({
  deviceId,
  linkId,
  name,
  onEdit,
}: {
  deviceId: string;
  linkId: string;
  name: string;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const revoke = useMutation({
    mutationFn: () => revokePublicLink(api, deviceId, linkId),
    onSuccess: () => {
      toast.success(t('app.publicLinks.revoked'));
      return queryClient.invalidateQueries({ queryKey: queryKeys.publicLinks(deviceId) });
    },
    onError: (error) => toast.error(errorMessage(t, error)),
  });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-sm" disabled={revoke.isPending} aria-label={name}>
              <Ellipsis aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem onClick={onEdit}>
            <Pencil aria-hidden="true" />
            {t('app.publicLinks.edit')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirm(true)}>
            <Trash2 aria-hidden="true" />
            {t('app.publicLinks.revoke')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('app.publicLinks.revokeTitle')}
        body={t('app.publicLinks.revokeBody')}
        confirmLabel={t('app.publicLinks.revoke')}
        destructive
        onConfirm={() => revoke.mutate()}
      />
    </>
  );
}
