import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';

import { LocaleSwitcher } from '@/components/locale-switcher';
import { dictionaries, getDictionary, getLocale, localeSwitcherEnabled } from '@/lib/i18n';
import { getCurrentActor } from '@/lib/session';

import './globals.css';

// Локаль живёт в cookie, поэтому весь документ — и `<html lang>`, и шапка, и
// подвал — рисуется на каждый запрос: заготавливать на сборке нечего.
export const instant = false;

// Заголовок и описание берутся из словаря локали, поэтому metadata — асинхронная
// generateMetadata: статический экспорт не знает, какой cookie прислал браузер.
export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return {
    title: dictionary.meta.title,
    description: dictionary.meta.description,
  };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  const dictionary = dictionaries[locale];
  // Авторизованный пользователь: логотип и Home ведут в кабинет, в навигации —
  // Dashboard, а справа от переключателя языка — кнопка Logout. Гость видит
  // старое меню.
  const actor = await getCurrentActor();
  const homeHref = actor !== null ? '/app' : '/';

  return (
    <html lang={locale} className="h-full">
      {/* Фон и цвет текста приходят из @layer base (globals.css), поэтому здесь
          ни bg-*, ни text-* для них не нужно. */}
      <body className="flex min-h-full flex-col font-sans antialiased">
        <a
          href="#main"
          className="sr-only rounded-card bg-surface px-4 py-2 text-control text-primary focus:not-sr-only focus:absolute focus:z-50 focus:mt-2 focus:ms-2 focus:border focus:border-accent"
        >
          {dictionary.nav.skipToContent}
        </a>
        <header className="border-b border-subtle bg-canvas">
          <div className="mx-auto flex w-full max-w-wrap flex-wrap items-center justify-between gap-4 px-(--wrap-pad) py-5">
            {/* Название продукта целиком берётся из словаря: резать строку на
                «SEO» и «Art» нельзя — в другой локали другие слова. */}
            <Link href={homeHref} className="text-item-title hover:text-primary">
              {dictionary.product.name}
            </Link>
            <nav className="flex items-center gap-6 text-caption text-secondary">
              {actor !== null ? (
                <Link
                  href="/app"
                  className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
                >
                  {dictionary.nav.dashboard}
                </Link>
              ) : (
                <Link href="/" className="py-[0.3rem] hover:text-primary focus-visible:outline-accent">
                  {dictionary.nav.home}
                </Link>
              )}
              <Link
                href="/pricing"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.nav.pricing}
              </Link>
              <Link
                href="/blog"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.nav.blog}
              </Link>
              <Link
                href="/news"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.nav.news}
              </Link>
              <Link
                href="/faq"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.nav.faq}
              </Link>
            </nav>
            <div className="flex flex-wrap items-center gap-3">
              {/* Переключатель языка — под флагом LOCALE_SWITCHER_ENABLED.
                  Выключен: в разметке ничего не остаётся (ни placeholder'а, ни
                  пустого div), а locale всегда en, поэтому и lang="en". */}
              {localeSwitcherEnabled() ? (
                <LocaleSwitcher dictionary={dictionary} active={locale} />
              ) : null}
              {actor !== null ? (
                <form action="/api/auth/logout" method="post">
                  {/* Кнопка-призрак: рамка + вторичный текст, высота 44 px. */}
                  <button
                    type="submit"
                    className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-card border border-subtle px-4 text-control text-secondary hover:bg-surface hover:text-primary focus-visible:outline-accent"
                  >
                    {dictionary.nav.logout}
                  </button>
                </form>
              ) : (
                <>
                  <Link
                    href="/login"
                    className="text-control text-secondary underline-offset-4 hover:text-primary hover:underline focus-visible:outline-accent"
                  >
                    {dictionary.nav.login}
                  </Link>
                  <Link
                    href="/register"
                    className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent"
                  >
                    {dictionary.nav.register}
                  </Link>
                </>
              )}
            </div>
          </div>
        </header>

        <main id="main" className="mx-auto w-full max-w-wrap flex-1 px-(--wrap-pad) py-16">{children}</main>

        <footer className="border-t border-subtle bg-canvas">
          <div className="mx-auto flex w-full max-w-wrap flex-col gap-3 px-(--wrap-pad) py-8 text-caption text-secondary md:flex-row md:items-center md:justify-between">
            <p>{dictionary.footer.rights}</p>
            {/* flex-wrap — на 360 px пять ссылок в одну строку не влезают. */}
            <nav className="flex flex-wrap items-center gap-6">
              <Link
                href="/tools"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.footer.tools}
              </Link>
              <Link
                href="/faq"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.footer.faq}
              </Link>
              <Link
                href="/referral"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.footer.referral}
              </Link>
              <Link
                href="/terms"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.footer.terms}
              </Link>
              <Link
                href="/privacy"
                className="py-[0.3rem] hover:text-primary focus-visible:outline-accent"
              >
                {dictionary.footer.privacy}
              </Link>
            </nav>
          </div>
        </footer>
      </body>
    </html>
  );
}
