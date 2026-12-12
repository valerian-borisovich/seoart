import type { Metadata } from 'next';
import Link from 'next/link';

import { getDictionary } from '@/lib/i18n';
import { param, type SearchParams } from '@/lib/search-params';

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return { title: `${dictionary.auth.verify.heading} · ${dictionary.product.name}` };
}

// Текст зависит от того, есть ли `?token=` в ссылке из письма.
export const instant = false;

/**
 * Страница по ссылке из письма. Сама проверка — GET /api/auth/verify, и
 * переход к нему делает человек кнопкой: токен одноразовый, а браузеры
 * умеют предвыбирать ссылки, так что подтверждение «на лету» сожгло бы его.
 */
export default async function VerifyPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const dictionary = await getDictionary(query);
  const token = param(query.token);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <section className="space-y-3">
        <h1 className="text-title font-semibold tracking-tight">{dictionary.auth.verify.heading}</h1>
        <p className="text-secondary">
          {token === undefined ? dictionary.auth.verify.lead : dictionary.auth.verify.withTokenLead}
        </p>
      </section>

      {token === undefined ? (
        <p className="rounded-card border border-subtle bg-surface-hover px-4 py-3 text-item-body text-secondary">
          {dictionary.auth.verify.tokenMissing}
        </p>
      ) : (
        <a
          href={`/api/auth/verify?token=${encodeURIComponent(token)}`}
          className="w-full inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent"
        >
          {dictionary.auth.verify.confirmCta}
        </a>
      )}

      <p className="text-item-body text-tertiary">
        <Link href="/login" className="font-medium text-primary underline">
          {dictionary.auth.verify.backToLogin}
        </Link>
      </p>
    </div>
  );
}
