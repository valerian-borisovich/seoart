import type { Metadata } from 'next';

import { LegalPage } from '@/components/legal-page';
import { getDictionary } from '@/lib/i18n';
import { type SearchParams } from '@/lib/search-params';

// Текст и локаль зависят от ?lang — instant-оболочку не строим.
export const instant = false;

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${dictionary.terms.heading} · ${dictionary.product.name}`,
    description: dictionary.terms.lead,
  };
}

export default async function TermsPage({ searchParams }: { searchParams: SearchParams }) {
  const dictionary = await getDictionary(await searchParams);
  return <LegalPage page={dictionary.terms} />;
}
