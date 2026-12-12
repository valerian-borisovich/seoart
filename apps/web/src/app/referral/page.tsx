/**
 * `/referral` — витрина реферальной программы: «пригласи друга, кредиты получают
 * оба».
 *
 * Программа работает: код выдаётся при создании аккаунта (`registerAccount` в
 * `@seoart/auth`), приглашение считается по `accounts.referred_by`, бонус —
 * `REFERRAL_BONUS_CREDITS` на каждую сторону. Эта страница объясняет правила и
 * умеет собрать ссылку из любого кода; настоящий код аккаунта, его ссылка и
 * список приглашённых лежат в кабинете, на `/app/referral`.
 *
 * Сам интерактив живёт в `invite-panel.tsx`: буфер обмена и состояние полей
 * существуют только в браузере, серверной части про них знать нечего.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { getEnv } from '@seoart/shared';
import { getDictionary } from '@/lib/i18n';
import { param, type SearchParams } from '@/lib/search-params';

import { InvitePanel } from './invite-panel';

// Страница читает `?ref=` и cookie локали, поэтому отдаётся на каждый запрос:
// заготовки для неё нет, а Next иначе ругается на доступ к URL-данным вне
// `<Suspense>` (instant-shell-url-data).
export const instant = false;

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${dictionary.referral.heading} · ${dictionary.product.name}`,
    description: dictionary.referral.subheading,
  };
}

/**
 * Основа пригласительной ссылки: `APP_URL` без хвостового слэша плюс путь
 * регистрации. Код дописывает клиент — его набирает человек, и он же приходит
 * из `?ref=`.
 */
function registerUrlPrefix(): string {
  const appUrl = getEnv().APP_URL;
  const base = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;
  return `${base}/register?ref=`;
}

export default async function ReferralPage({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}) {
  const query = await searchParams;
  const dictionary = await getDictionary(query);
  const copy = dictionary.referral;
  // Пришли по чужой ссылке: код уже в URL. Показываем его в поле — человек
  // видит, с чем он пришёл, и может отправить такую же ссылку дальше.
  const initialCode = param(query.ref) ?? '';

  return (
    <div className="space-y-10">
      <header className="space-y-4">
        <h1 className="text-headline">{copy.heading}</h1>
        <p className="max-w-2xl text-lede text-secondary">{copy.subheading}</p>
      </header>

      <p className="max-w-2xl rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success">
        {copy.notice}
      </p>

      <InvitePanel
        copy={copy}
        registerUrlPrefix={registerUrlPrefix()}
        initialCode={initialCode}
      />

      <section className="space-y-6" aria-labelledby="referral-how">
        <h2 id="referral-how" className="text-subhead">
          {copy.howHeading}
        </h2>
        <ol className="grid gap-6 sm:grid-cols-3">
          {copy.how.map((step) => (
            <li key={step.title} className="rounded-card border border-subtle p-6">
              <h3 className="text-item-title">{step.title}</h3>
              <p className="mt-2 text-item-body text-secondary">{step.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <div className="flex flex-wrap gap-6">
        <Link href="/app/referral" className="text-control font-medium text-primary underline decoration-strong underline-offset-2 hover:text-secondary">
          {copy.dashboardCta}
        </Link>
        <Link href="/faq" className="text-control font-medium text-primary underline decoration-strong underline-offset-2 hover:text-secondary">
          {copy.faqCta}
        </Link>
        <Link href="/" className="text-control text-secondary underline-offset-2 hover:text-primary hover:underline">
          {copy.backHome}
        </Link>
      </div>
    </div>
  );
}
