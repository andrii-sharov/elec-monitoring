import type { PublicPerson } from '@elec/shared/api';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';

export function PublicPeople({ people }: { people: PublicPerson[] }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="public-people-title" className="flex flex-col gap-3">
      <h2 id="public-people-title" data-motion="enter" className="font-heading text-lg font-medium">
        {t('app.publicPage.people')}
      </h2>
      <ul className="flex flex-col divide-y rounded-lg border">
        {people.map((person, index) => (
          <li
            key={`${person.role}-${index}`}
            data-motion="enter"
            style={{ '--i': index } as CSSProperties}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3"
          >
            <span className="font-medium">{person.name}</span>
            <Badge variant="secondary">{t(`app.publicPage.roles.${person.role}`)}</Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}
