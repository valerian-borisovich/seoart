/**
 * Лендинг витрины по макету docs/design/mockups/landing-a.html (строки 472–706)
 * и дизайн-системе docs/design/design-system.md. Переносится структура и
 * визуальный ритм макета, а не его CSS: классы макета заменены утилитами
 * Tailwind на токенах из globals.css (таблица «токен → класс» — §8.2).
 *
 * Порядок: hero, затем восемь нумерованных секций — 01 статистика,
 * 02 «как это работает», 03 журнал прогона, 04 куда попадают статьи,
 * 05 языки, 06 примеры статей, 07 подводка к FAQ, 08 финальный CTA.
 * Инверсная полоса от края до края (`bleed`) только у 08 — как `.s-final`
 * в макете; у 01 фона нет, там белая панель surface-raised над hero.
 * Вертикальный ритм — `mt-(--section-…)` по §4.4;
 * общую обёртку со `space-y-16` убираем, она воюет с ритмом макета.
 *
 * `<main>` в layout.tsx уже даёт контейнер `max-w-wrap px-(--wrap-pad)`,
 * поэтому inner-блоки секций пишутся без повторного контейнера — кроме
 * содержимого `bleed`-полосы, которое выезжает за пределы main.
 *
 * Числа панели статистики не выдуманы: три из них — свойства продукта из
 * словаря (шаги пайплайна, цена генерации), четвёртое — реальное количество
 * готовых статей в нашей базе, тот же запрос, что у `/blog`. Если база не
 * ответила, ячейка с числом просто не показывается: лендинг не имеет права
 * падать из-за витрины.
 *
 * Примеры статей дедуплицируются по slug: адрес уникален только внутри
 * проекта (`articles_project_id_slug_key`), поэтому `key={card.slug}` честен
 * лишь после `dedupeCardsBySlug` — см. комментарий на месте вызова.
 */

import Link from 'next/link';
import { Fragment } from 'react';

import { getDictionary } from '@/lib/i18n';
import {
  countPublicArticles,
  dedupeCardsBySlug,
  fetchLatestPublicArticleCards,
  formatPublicDate,
  formatReadingTime,
} from '@/lib/public-articles';
import { getCurrentActor } from '@/lib/session';
import { type SearchParams } from '@/lib/search-params';

/** Сколько примеров статей показывать на лендинге. */
const EXAMPLES_LIMIT = 3;

/** Склейка классов: false-значения выбрасываются — для карточки-ключа 04. */
function cx(...parts: Array<string | false>): string {
  return parts.filter(Boolean).join(' ');
}

/** Метка-номер секции: визуальное украшение, не читается скринридером.
 *  Кегль meta-tight (12 px, трекинг .12em) — как `.idx` в макете. */
const indexClasses = 'select-none font-mono text-meta-tight text-tertiary';

/** Шапка секции по §4.5: hairline сверху, рельс номера, `h2 text-headline`. */
function secHeadClasses(sm = false): string {
  return cx(
    'grid grid-cols-1 items-baseline gap-x-gutter gap-y-3 border-t pt-5',
    'md:grid-cols-[3.25rem_minmax(0,1fr)] lg:grid-cols-[var(--rail)_minmax(0,1fr)]',
    sm ? 'mb-0 border-strong' : 'mb-12 border-primary',
  );
}

/** Подводка под шапкой секции по §4.5: −20 px / 48 px, на мобильном без сдвига. */
const secNoteClasses =
  '-mt-5 mb-12 max-w-(--measure) text-lede text-secondary md:ms-[5.75rem] lg:ms-[7rem]';

/** Пункт списка: пара `item-title` + `item-body` по §3.2 (ровная иерархия). */
const itemTitleClasses = 'text-item-title';
const itemBodyClasses = 'max-w-(--measure) text-item-body text-secondary';

/** Кнопка-крупняк `btn-lg` (§6.1, ~53 px): hero и финальный CTA. */
const btnLgClasses =
  'inline-flex items-center gap-2.5 rounded-card bg-accent px-7 py-4 text-body text-accent-contrast hover:bg-accent-hover';

/** Кнопка-призрак (§6.1): рамка, вторичный фон в hover. */
const btnGhostClasses =
  'inline-flex min-h-11 items-center gap-2.5 rounded-card border border-subtle px-5 text-control text-primary hover:bg-surface';

// Секции «статистика» и «примеры» читают базу, поэтому заготовки на сборке нет.
export const instant = false;

export default async function HomePage({ searchParams }: { searchParams: SearchParams }) {
  const dictionary = await getDictionary(await searchParams);
  const copy = dictionary.home;
  const common = dictionary.common;
  // Авторизованный уже прошёл регистрацию: вместо Login/Register показываем
  // «Open dashboard» и ведём CTA сразу в кабинет.
  const actor = await getCurrentActor();
  const isSignedIn = actor !== null;
  // Главное действие гостя — регистрация: цена живёт в шапке и в финальном CTA,
  // поэтому hero не повторяет ссылку на тарифы третий раз.
  const ctaHref = isSignedIn ? '/app' : '/register';

  const [articlesCount, fetchedExamples] = await Promise.all([
    countPublicArticles().catch(() => null),
    fetchLatestPublicArticleCards(EXAMPLES_LIMIT).catch(() => []),
  ]);
  // Slug уникален только внутри проекта, две статьи из разных проектов могут
  // дать одинаковый адрес. `/blog/[slug]` всё равно отдаёт первую по свежести,
  // так что вторая карточка вела бы в ту же статью; после дедупликации
  // `key={card.slug}` ниже снова честно уникален.
  const examples = dedupeCardsBySlug(fetchedExamples);
  // Ключевая карточка в 04 — работающий сегодня pull API («Любой сайт — REST
  // API», .ig-key в макете). Якорим по содержимому, а не по позиции:
  // copy.integrations.items[0].title в обеих локалях — этот заголовок, но
  // перестановка элементов словаря не должна переносить акцент на WordPress.
  const keyIntegrationIndex = copy.integrations.items.findIndex((item) =>
    item.title.includes('REST API'),
  );

  return (
    <>
      {/* hero: единственный h1 страницы на дисплейном кегле. Перенос строки
          «Ваш SEO-блог» по дефису запрещён (§3.3): balance + hyphens-none +
          break-normal — критично на 360 px. */}
      <section className="pb-36 max-md:pb-18">
        <h1 className="text-display text-balance hyphens-none break-normal">{copy.heading}</h1>
        <p className="mt-9 max-w-(--measure) text-lede text-secondary">{copy.subheading}</p>
        <div className="mt-10 flex flex-wrap items-center gap-4">
          <Link href={ctaHref} className={btnLgClasses}>
            {isSignedIn ? copy.openDashboard : dictionary.nav.register}
            <span aria-hidden="true" className="font-mono">
              →
            </span>
          </Link>
        </div>
        {/* Строка спецификации: вся строка mono-meta (как `.spec-line` в макете),
            число — ink, подпись — secondary, между парами разделитель «·». */}
        <p className="mt-18 flex flex-wrap items-baseline gap-x-5 gap-y-2 border-t border-subtle pt-4 font-mono text-meta">
          {copy.specs.items.map((item, index) => (
            <Fragment key={item.label}>
              {index > 0 ? <span aria-hidden="true" className="text-strong">·</span> : null}
              <span className="inline-flex items-baseline gap-2">
                <span className="font-medium text-primary">{item.value}</span>
                <span className="text-secondary">{item.label}</span>
              </span>
            </Fragment>
          ))}
        </p>
      </section>

      {/* 01 — статистика: НЕ полоса, в макете .s-stats фона не имеет; панель
          цифр — роль surface-raised (§2.1): цвет surface, отличие border-subtle
          + shadow-lift + z-index. Несёт единственную на страницу тень (§5.3)
          и наезжает на hero отрицательным маргином (§4.4). */}
      <section
        aria-labelledby="home-stats"
        className="mt-(--section-stats) max-md:mt-(--section-stats-sm)"
      >
        <h2 id="home-stats" className="mb-5 text-item-lead font-semibold">
          <span aria-hidden="true" className="select-none font-mono text-meta-tight text-tertiary">
            01 /{' '}
          </span>
          {copy.stats.heading}
        </h2>
        <dl
          className={cx(
            'relative z-1 grid gap-px overflow-hidden rounded-card border border-subtle bg-subtle shadow-lift',
            'grid-cols-1 md:grid-cols-2',
            articlesCount === null
              ? 'lg:grid-cols-3'
              : 'lg:grid-cols-[1.35fr_1fr_1fr_1fr]',
          )}
        >
          {copy.stats.items.map((item) => (
            <div
              key={item.label}
              className="flex flex-col gap-3.5 bg-surface p-[clamp(1.5rem,2.5vw,2.25rem)]"
            >
              <dt className="font-mono text-metric text-primary">{item.value}</dt>
              <dd className="text-item-body text-secondary">{item.label}</dd>
            </div>
          ))}
          {articlesCount === null ? null : (
            <div className="flex flex-col gap-3.5 bg-surface p-[clamp(1.5rem,2.5vw,2.25rem)]">
              <dt className="font-mono text-metric text-accent">{articlesCount}</dt>
              <dd className="text-item-body text-primary">{copy.stats.articlesLabel}</dd>
            </div>
          )}
        </dl>
      </section>

      {/* 02 — как это работает: три шага одной типографской парой, отличие
          первого — только акцентная линия сверху (.step-1 в макете). */}
      <section
        aria-labelledby="home-how"
        className="mt-(--section-how) max-md:mt-(--section-how-sm)"
      >
        <div className={secHeadClasses()}>
          <span aria-hidden="true" className={indexClasses}>
            02
          </span>
          <h2 id="home-how" className="text-headline">
            {copy.howItWorksHeading}
          </h2>
        </div>
        <ol className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {copy.steps.map((step, index) => (
            <li
              key={step.title}
              className={cx(
                'flex flex-col gap-3.5 border-t border-strong pt-8 pb-9',
                // .step-1 в макете: граница сверху акцентом — линия, не текст.
                index === 0 && 'border-t-accent',
              )}
            >
              <h3 className={itemTitleClasses}>{step.title}</h3>
              <p className={itemBodyClasses}>{step.text}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* 03 — журнал прогона: строки с mono-номером в рельсе, а не одинаковые
          карточки; ведущей строки нет, все шесть равны (§3.2). */}
      <section
        aria-labelledby="home-features"
        className="mt-(--section-run) max-md:mt-(--section-run-sm)"
      >
        <div className={secHeadClasses()}>
          <span aria-hidden="true" className={indexClasses}>
            03
          </span>
          <h2 id="home-features" className="text-headline">
            {copy.features.heading}
          </h2>
        </div>
        <p className={secNoteClasses}>{copy.features.subheading}</p>
        <div className="border-b border-subtle">
          {copy.features.items.map((item, index) => (
            <article
              key={item.title}
              className="grid grid-cols-1 gap-x-gutter gap-y-3 border-t border-subtle py-8 hover:bg-surface-hover md:grid-cols-[3.25rem_minmax(0,1fr)] lg:grid-cols-[var(--rail)_minmax(0,1fr)]"
            >
              <span aria-hidden="true" className={indexClasses}>
                {String(index + 1).padStart(2, '0')}
              </span>
              <div>
                <h3 className={itemTitleClasses}>{item.title}</h3>
                <p className={`mt-3 ${itemBodyClasses}`}>{item.text}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* 04 — куда попадают статьи: плотная сетка со швами 1 px (§5.2 п.6,
          .igrid в макете); ключевая ячейка — surface-key с акцентным штрихом
          2 px сверху, полностью акцентная рамка запрещена (§5.2 п.4). */}
      <section
        aria-labelledby="home-integrations"
        className="mt-(--section-integrations) max-md:mt-(--section-integrations-sm)"
      >
        <div className={secHeadClasses()}>
          <span aria-hidden="true" className={indexClasses}>
            04
          </span>
          <h2 id="home-integrations" className="text-headline">
            {copy.integrations.heading}
          </h2>
        </div>
        <p className={secNoteClasses}>{copy.integrations.subheading}</p>
        <ul className="grid grid-cols-1 gap-px overflow-hidden rounded-card border border-subtle bg-subtle md:grid-cols-2 lg:grid-cols-3">
          {copy.integrations.items.map((item, index) => (
            <li
              key={item.title}
              className={cx(
                'flex flex-col gap-2.5 bg-surface px-[1.6rem] py-6 hover:bg-surface-hover',
                index === keyIntegrationIndex &&
                  'bg-surface-key shadow-[inset_0_2px_0_var(--color-accent)]',
              )}
            >
              <h3
                className={cx(itemTitleClasses, index === keyIntegrationIndex && 'text-accent')}
              >
                {item.title}
              </h3>
              <p className={itemBodyClasses}>{item.text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-6 max-w-(--measure) text-item-body text-tertiary">
          {copy.integrations.note}
        </p>
      </section>

      {/* 05 — языки: плотный список-таблица со швами (.lang-list в макете),
          рельс языка 8.5rem моношрифтом, текст — пара item-body. */}
      <section
        aria-labelledby="home-languages"
        className="mt-(--section-languages) max-md:mt-(--section-languages-sm)"
      >
        <div className={secHeadClasses()}>
          <span aria-hidden="true" className={indexClasses}>
            05
          </span>
          <h2 id="home-languages" className="text-headline">
            {copy.languages.heading}
          </h2>
        </div>
        <p className="max-w-(--measure) text-body text-secondary">{copy.languages.text}</p>
        <ul className="mt-10 grid gap-px border-y border-subtle bg-subtle">
          {copy.languages.items.map((item) => (
            <li
              key={item.title}
              className="grid grid-cols-1 gap-y-1.5 bg-canvas py-6 pr-1 md:grid-cols-[8.5rem_minmax(0,1fr)] md:gap-x-6"
            >
              <h3 className="font-mono text-[0.8125rem] font-medium tracking-[0.08em] text-primary">
                {item.title}
              </h3>
              <p className="max-w-(--measure) text-item-body text-secondary">{item.text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-caption text-tertiary">{copy.languages.note}</p>
      </section>

      {/* 06 — примеры статей: одна колонка на всех ширинах (.ex-grid в макете —
          minmax(0,1fr)): сверху шапка с кнопками, под ней список карточек без
          номеров; первая статья крупнее (.ex-1 = subhead). */}
      <section
        aria-labelledby="home-examples"
        className="mt-(--section-examples) max-md:mt-(--section-examples-sm)"
      >
        <div className="flex flex-col gap-10">
          <div className="flex flex-col gap-7">
            <div className={secHeadClasses(true)}>
              <span aria-hidden="true" className={indexClasses}>
                06
              </span>
              <h2 id="home-examples" className="text-headline">
                {copy.examples.heading}
              </h2>
            </div>
            <p className="max-w-(--measure) text-body text-secondary">{copy.examples.subheading}</p>
            <div className="flex flex-wrap gap-3">
              <Link href="/blog" className={btnGhostClasses}>
                {copy.examples.cta}
                <span aria-hidden="true" className="font-mono">
                  →
                </span>
              </Link>
              <Link href="/news" className={btnGhostClasses}>
                {copy.examples.newsCta}
              </Link>
            </div>
          </div>

          {examples.length === 0 ? (
            <div className="rounded-card border border-dashed border-strong p-8 text-secondary">
              {copy.examples.empty}
            </div>
          ) : (
            <ol className="border-t border-subtle">
              {examples.map((example, index) => {
                const readingTime = formatReadingTime(example.readingTime, common);
                return (
                  <li
                    key={example.slug}
                    className="flex flex-col gap-2.5 border-b border-subtle py-7"
                  >
                    <Link
                      href={`/blog/${example.slug}`}
                      className={cx(
                        'text-primary decoration-accent underline-offset-4 hover:underline',
                        index === 0 ? 'text-subhead' : itemTitleClasses,
                      )}
                    >
                      {example.headline}
                    </Link>
                    <p className="font-mono text-meta text-secondary">
                      {formatPublicDate(example.publishedAt, common)}
                      {readingTime === null ? '' : ` · ${readingTime}`}
                    </p>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </section>

      {/* 07 — подводка к FAQ: панель с рельсом номера, hairline-рамкой и
          кнопкой-призраком. */}
      <section
        aria-labelledby="home-faq"
        className="mt-(--section-faq) max-md:mt-(--section-faq-sm)"
      >
        <div className="grid grid-cols-1 gap-x-gutter gap-y-5 rounded-card border border-subtle bg-surface p-[clamp(1.75rem,4vw,3.5rem)] md:grid-cols-[3.25rem_minmax(0,1fr)] lg:grid-cols-[var(--rail)_minmax(0,1fr)]">
          <span aria-hidden="true" className={indexClasses}>
            07
          </span>
          <div className="flex flex-col items-start gap-5">
            <h2 id="home-faq" className="text-title">
              {copy.faqTeaser.heading}
            </h2>
            <p className="max-w-(--measure) text-body text-secondary">{copy.faqTeaser.text}</p>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-caption text-secondary">
              {copy.faqTeaser.topics.map((topic) => (
                <li key={topic}>{topic}</li>
              ))}
            </ul>
            <Link href="/faq" className={btnGhostClasses}>
              {copy.faqTeaser.cta}
              <span aria-hidden="true" className="font-mono">
                →
              </span>
            </Link>
          </div>
        </div>
      </section>

      {/* 08 — финальный CTA: инверсная полоса bleed на всю ширину, контент
          заново в контейнере; вторая кнопка — «на полосе» (§6.1). */}
      <section className="bleed mt-(--section-final) max-md:mt-(--section-final-sm) bg-band py-[clamp(3.5rem,7vw,6.5rem)]">
        <div className="mx-auto w-full max-w-wrap px-(--wrap-pad)">
          <span
            aria-hidden="true"
            className="mb-10 block select-none font-mono text-meta-tight text-band-muted"
          >
            08
          </span>
          {/* Финальный CTA — шаг display-alt (§3.2 и .final-grid h2 в макете),
              не headline. */}
          <h2 className="text-display-alt text-band-foreground">{copy.finalCta.heading}</h2>
          <p className="mt-6 max-w-(--measure) text-body text-band-muted">{copy.finalCta.text}</p>
          <div className="mt-12 flex flex-wrap gap-4 border-t border-band-hairline pt-8">
            <Link href={ctaHref} className={btnLgClasses}>
              {isSignedIn ? copy.openDashboard : copy.finalCta.primary}
              <span aria-hidden="true" className="font-mono">
                →
              </span>
            </Link>
            <Link
              href="/blog"
              className="inline-flex items-center rounded-card border border-band-hairline px-7 py-4 text-body text-band-foreground hover:border-band-foreground focus-visible:outline-band-foreground"
            >
              {copy.finalCta.secondary}
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
