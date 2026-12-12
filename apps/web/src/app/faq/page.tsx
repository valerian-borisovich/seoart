/**
 * `/faq` — частые вопросы о продукте.
 *
 * Темами вопросы взяты с опорой на базу знаний конкурента (FAQs, Getting
 * Started, Billing в docs.seobotai.com): автономность и модерация, качество и
 * факты, языки, публикация через API и CMS, кредиты и аккаунт. Формулировки и
 * ответы — наши, описывают то, как устроено у нас, включая честное «этого ещё
 * нет» (адаптеры CMS, webhooks, встроенный редактор).
 *
 * Аккордеон — на родных `details`/`summary`: состояние раскрытия ведёт браузер,
 * JavaScript на странице не нужен вовсе, поэтому контент виден и без JS, и
 * поисковику. Единственный скрипт на странице — `application/ld+json`: это
 * данные для поисковика (`FAQPage`), а не код, он ничего не исполняет.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

import { type Dictionary, getDictionary } from '@/lib/i18n';
import type { SearchParams } from '@/lib/search-params';

// Локаль и контент зависят от запроса — instant-оболочку не строим.
export const instant = false;

/**
 * Разметка `FAQPage` (schema.org — схема, которую читают поисковики): список
 * вопросов и ответов тем же текстом, что в аккордеоне, потому что взят из того
 * же словаря. Разойтись «что видит человек» и «что видит поисковик» не может.
 */
function faqJsonLd(groups: Dictionary['faq']['groups']): string {
  const payload = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: groups.flatMap((group) =>
      group.items.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    ),
  };
  return safeJsonLd(payload);
}

/**
 * JSON для `<script>` — с экранированными `&`, `<`, `>` и U+2028/U+2029.
 *
 * Без этого ответ со строкой `</script>` закрыл бы тег прямо внутри текста и
 * чужой HTML поехал бы в страницу, а U+2028 и U+2029 — допустимые символы JSON,
 * но в JavaScript разделители строк: их по-разному читают JSON-парсер и парсер
 * скрипта. Последовательность `\uXXXX` — для обоих тот же символ.
 */
function safeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/&/g, '\\u0026')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return {
    title: `${dictionary.faq.heading} · ${dictionary.product.name}`,
    description: dictionary.faq.subheading,
  };
}

export default async function FaqPage({ searchParams }: { readonly searchParams: SearchParams }) {
  const dictionary = await getDictionary(await searchParams);
  const copy = dictionary.faq;

  return (
    <div className="space-y-10">
      <header className="space-y-4">
        <h1 className="text-headline font-semibold tracking-tight">{copy.heading}</h1>
        <p className="max-w-2xl text-lede text-secondary">{copy.subheading}</p>
      </header>

      <div className="space-y-10">
        {/* id — по индексу группы: в заголовке пробелы и кириллица, это плохой id
            для `aria-labelledby`, а порядок групп в словаре фиксированный. */}
        {copy.groups.map((group, index) => (
          <section key={group.title} className="space-y-4" aria-labelledby={`faq-group-${index}`}>
            <h2
              id={`faq-group-${index}`}
              className="text-item-title font-semibold tracking-tight text-primary"
            >
              {group.title}
            </h2>
            <div className="space-y-3">
              {group.items.map((item) => (
                <details key={item.q} className="group rounded-card border border-subtle">
                  <summary className="flex cursor-pointer list-none items-start justify-between gap-4 px-5 py-4 text-item-body font-medium text-primary [&::-webkit-details-marker]:hidden">
                    <span>{item.q}</span>
                    {/* «Плюс» в закрытом состоянии, после поворота на 45° — крестик;
                        единственная индикация раскрытия, держится на CSS без скриптов. */}
                    <span
                      aria-hidden="true"
                      className="mt-0.5 shrink-0 text-lede leading-none text-tertiary transition-transform group-open:rotate-45"
                    >
                      +
                    </span>
                  </summary>
                  <div className="border-t border-subtle px-5 py-4 text-item-body leading-relaxed text-secondary">
                    <p>{item.a}</p>
                  </div>
                </details>
              ))}
            </div>
          </section>
        ))}
      </div>

      <p className="text-item-body text-secondary">
        <Link href="/" className="font-medium text-primary underline">
          {copy.backHome}
        </Link>
      </p>

      {/* FAQPage для поисковика: вопросы и ответы те же, что в аккордеоне выше.
          dangerouslySetInnerHTML — потому что содержимое `<script>` Next не
          экранирует сам, а строку мы получили из safeJsonLd. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: faqJsonLd(copy.groups) }}
      />
    </div>
  );
}
