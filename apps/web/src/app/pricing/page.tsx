import type { Metadata } from 'next';

import { getDictionary } from '@/lib/i18n';
import { getCurrentActor } from '@/lib/session';
import { type SearchParams } from '@/lib/search-params';
import { Plans } from './plans';

// Тариф и локаль приходят из ?plan/?lang — instant-оболочку не строим.
export const instant = false;

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${dictionary.pricing.heading} · ${dictionary.product.name}`,
    description: dictionary.pricing.subheading,
  };
}

export default async function PricingPage({ searchParams }: { searchParams: SearchParams }) {
  const dictionary = await getDictionary(await searchParams);
  // Гость идёт регистрироваться с выбранным тарифом, авторизованный — в кабинет;
  // настоящий checkout подключат с биллингом (M5), параметр ?plan= уже передаётся.
  const isSignedIn = (await getCurrentActor()) !== null;
  const planBase = isSignedIn ? '/app' : '/register';

  return (
    <div className="space-y-10">
      <section className="space-y-4">
        <h1 className="text-headline font-semibold tracking-tight">{dictionary.pricing.heading}</h1>
        <p className="max-w-2xl text-lede text-secondary">{dictionary.pricing.subheading}</p>
      </section>

      <Plans
        plans={dictionary.pricing.plans}
        planBase={planBase}
        articlesLabel={dictionary.pricing.articlesLabel}
        projectsLabel={dictionary.pricing.projectsLabel}
      />

      <p className="text-item-body text-tertiary">{dictionary.pricing.note}</p>
    </div>
  );
}
