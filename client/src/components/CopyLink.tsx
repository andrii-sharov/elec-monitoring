import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type CopyLinkProps = {
  url: string;
  label: string;
  hint: string;
  copiedText: string;
  failedText: string;
};

export function CopyLink({ url, label, hint, copiedText, failedText }: CopyLinkProps) {
  const { t } = useTranslation();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(copiedText);
    } catch {
      toast.error(failedText);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">{hint}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input readOnly value={url} aria-label={label} onFocus={(event) => event.target.select()} />
        <Button type="button" variant="outline" onClick={() => void copy()}>
          {t('app.common.copy')}
        </Button>
      </div>
    </div>
  );
}
