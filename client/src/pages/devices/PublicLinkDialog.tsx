import { publicLinkLevels, type PublicLinkLevel } from '@elec/shared';
import type { PublicLink } from '@elec/shared/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { createPublicLink, updatePublicLink } from '@/api/endpoints';
import { isApiError } from '@/api/errors';
import { queryKeys } from '@/api/queries';
import { useSession } from '@/api/session';
import { CopyLink } from '@/components/CopyLink';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Segment, SegmentedControl } from '@/components/ui/segmented-control';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { errorMessage } from '@/forms/errorMessage';
import { FormAlert } from '@/forms/FormAlert';

const expiryOptions = ['never', '1', '7', '30'] as const;
type Expiry = (typeof expiryOptions)[number];

type PublicLinkDialogProps = {
  deviceId: string;
  link: PublicLink | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function PublicLinkDialog({ deviceId, link, open, onOpenChange }: PublicLinkDialogProps) {
  const [url, setUrl] = useState<string | null>(null);
  const close = () => {
    onOpenChange(false);
    setUrl(null);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()} disablePointerDismissal>
      {open ? (
        <DialogContent className="sm:max-w-md">
          {url ? (
            <CreatedLink url={url} onDone={close} />
          ) : (
            <LinkForm deviceId={deviceId} link={link} onCreated={setUrl} onSaved={close} />
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function CreatedLink({ url, onDone }: { url: string; onDone: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('app.publicLinks.createdTitle')}</DialogTitle>
      </DialogHeader>
      <CopyLink
        url={url}
        label={t('app.publicLinks.url')}
        hint={t('app.publicLinks.createdOnce')}
        copiedText={t('app.publicLinks.copied')}
        failedText={t('app.publicLinks.copyFailed')}
      />
      <Button className="justify-self-end" onClick={onDone}>
        {t('app.publicLinks.done')}
      </Button>
    </>
  );
}

function LinkForm({
  deviceId,
  link,
  onCreated,
  onSaved,
}: {
  deviceId: string;
  link: PublicLink | null;
  onCreated: (url: string) => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const queryClient = useQueryClient();
  const labelId = useId();
  const expiryId = useId();
  const [level, setLevel] = useState<PublicLinkLevel>(link?.level ?? 'STATE');
  const [label, setLabel] = useState(link?.label ?? '');
  const [expiry, setExpiry] = useState<Expiry>('never');
  const save = useMutation({
    mutationFn: () => {
      const body = { level, label: label.trim() || null };
      return link
        ? updatePublicLink(api, deviceId, link.id, body)
        : createPublicLink(api, deviceId, {
            ...body,
            expires_in_days: expiry === 'never' ? null : Number(expiry),
          });
    },
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.publicLinks(deviceId) });
      if (link || !saved.url) {
        if (link) toast.success(t('app.publicLinks.updated'));
        onSaved();
      } else {
        onCreated(saved.url);
      }
    },
  });
  const failure = save.error
    ? isApiError(save.error, 'conflict')
      ? t('app.publicLinks.limit')
      : errorMessage(t, save.error)
    : null;
  const expiryItems = expiryOptions.map((value) => ({
    value,
    label: t(`app.publicLinks.expiryOptions.${value}`),
  }));

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {link ? t('app.publicLinks.editTitle') : t('app.publicLinks.createTitle')}
        </DialogTitle>
        <DialogDescription>{t('app.publicLinks.hint')}</DialogDescription>
      </DialogHeader>
      <FormAlert message={failure} />
      <div className="flex flex-col gap-2">
        <span aria-hidden="true" className="text-sm font-medium">
          {t('app.publicLinks.level')}
        </span>
        <SegmentedControl label={t('app.publicLinks.level')}>
          {publicLinkLevels.map((value) => (
            <Segment key={value} aria-pressed={level === value} onClick={() => setLevel(value)}>
              {t(`app.publicLinks.levels.${value}`)}
            </Segment>
          ))}
        </SegmentedControl>
        <p className="text-sm text-muted-foreground">{t(`app.publicLinks.levelHints.${level}`)}</p>
        {level === 'PEOPLE' ? (
          <Alert data-motion="enter">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>{t('app.publicLinks.peopleWarning')}</AlertDescription>
          </Alert>
        ) : null}
      </div>
      <Field>
        <FieldLabel htmlFor={labelId}>{t('app.publicLinks.label')}</FieldLabel>
        <Input
          id={labelId}
          value={label}
          maxLength={64}
          autoComplete="off"
          onChange={(event) => setLabel(event.target.value)}
        />
        <FieldDescription>{t('app.publicLinks.labelHint')}</FieldDescription>
      </Field>
      {link ? null : (
        <Field>
          <FieldLabel htmlFor={expiryId}>{t('app.publicLinks.expiry')}</FieldLabel>
          <Select
            items={expiryItems}
            value={expiry}
            onValueChange={(next) => next && setExpiry(next)}
          >
            <SelectTrigger id={expiryId}>
              <SelectValue widthOf={expiryItems.map((item) => item.label)} />
            </SelectTrigger>
            <SelectContent align="start">
              {expiryItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <DialogClose render={<Button type="button" variant="outline" />}>
          {t('app.common.cancel')}
        </DialogClose>
        <Button type="submit" disabled={save.isPending}>
          {link ? t('app.common.save') : t('app.publicLinks.create')}
        </Button>
      </div>
    </form>
  );
}
