/**
 * Данные публичной витрины статей: `/blog` и `/news`.
 *
 * Витрина показывает готовые статьи одного аккаунта — нашего собственного
 * SEOArt, его UUID задан переменной `SHOWCASE_ACCOUNT_ID` (`lib/showcase.ts`).
 * Не всех клиентов: связка `articles.project_id → projects.account_id`, и в
 * каждом запросе витрины есть `p.account_id = <аккаунт витрины>`. Аккаунт не
 * задан — витрина пуста и в базу не ходит (fail closed): без домена и выбора
 * аккаунта наружу не должно уходить ничего чужого.
 *
 * Приватность черновикам обеспечивает и второй фильтр — по статусу: наружу
 * выходят только `ready` и `published`, остальные (`planned`, `generating`,
 * `review`, `failed`) не видны никому, кроме владельца в кабинете.
 *
 * Чистая часть — маппинг строк БД, фильтр статусов, сортировка, форматирование
 * дат и разбор `?page=`/`?limit=` — не знает ни про БД, ни про Next.js и
 * покрыта тестами в `public-articles.test.ts`. Функции с `db.$client` только
 * выполняют SQL и ничего не решают.
 *
 * Про `/news` честно: отдельного признака «это новость» в схеме нет — ни
 * колонки `is_news`, ни поля типа статьи (см. packages/db/src/schema/articles.ts).
 * Мы их не выдумываем и миграцию не делаем. Поэтому `/news` берёт тот же
 * источник, что и `/blog`, но отдаёт самые свежие по дате публикации
 * (`latestPublicCards`, `NEWS_LIMIT`). Когда появится news-генератор (этап P4
 * docs/design/seobot-parity-plan.md), собственный фильтр раздела окажется в
 * одном месте — в запросе `fetchLatestPublicArticleCards` ниже.
 */

import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '@seoart/shared';
import { getDb, type Db } from '@seoart/db';

/** Статусы статьи, которые видит публичная витрина (те же, что у REST API). */
export const PUBLIC_STATUSES = ['ready', 'published'] as const;

/** Сколько самых свежих статей показывает `/news`. */
export const NEWS_LIMIT = 10;

/** Сколько карточек на странице списка по умолчанию. */
export const DEFAULT_LIST_LIMIT = 10;

/** Верхняя граница `?limit=`: витрина не должна отдавать страницу на 10 МБ. */
export const MAX_LIST_LIMIT = 50;

/**
 * Строка `articles` с LEFT JOIN текущей версии — ровно то, что читает
 * postgres.js (snake_case). Тип локальный, как в `api/v1/articles/route.ts`:
 * `@seoart/web` не зависит от `drizzle-orm`, поэтому схему сюда не тянем.
 */
export type PublicArticleDbRow = {
  id: string;
  slug: string;
  title: string;
  status: string;
  cover_path: string | null;
  /** timestamptz: postgres.js отдаёт то Date, то ISO-строку — см. `toIsoString`. */
  published_at: Date | string | null;
  created_at: Date | string | null;
  v_meta_title: string | null;
  v_meta_description: string | null;
  v_html: string | null;
  v_markdown: string | null;
  v_reading_time: number | null;
};

/** Карточка статьи в списке `/blog` и `/news`. */
export type PublicArticleCard = {
  slug: string;
  title: string;
  /** Подпись под заголовком: `metaTitle` версии, иначе заголовок статьи. */
  headline: string;
  metaDescription: string | null;
  /** ISO-строка публикации или null — даты нет. */
  publishedAt: string | null;
  readingTime: number | null;
  image: string | null;
};

/** Полная статья страницы: всё из карточки плюс сам текст. */
export type PublicArticle = PublicArticleCard & {
  /** HTML из `article_versions.html`. Его делает пайплайн
   * `markdownToHtml` (packages/agents/src/pipeline/markdownToHtml.ts) с
   * экранированием ввода, но поле может содержать и pSEO-шаблон пользователя,
   * поэтому перед вставкой в страницу HTML чистит allowlist-санитайзер
   * (`lib/sanitize-html.ts`) — см. `apps/web/src/app/blog/article-view.tsx`. */
  html: string | null;
  /** Markdown той же версии — запасной вывод, когда HTML пуст. */
  markdown: string | null;
};

/** Разобранные параметры списка: страница (0-based) и размер страницы. */
export type PublicListQuery = {
  page: number;
  limit: number;
};

/** Копия словаря, нужная для форматирования дат (см. `common` в i18n). */
export type DateFormatCopy = {
  /** 12 названий месяцев, индекс 0 — январь; в русском — родительный падеж. */
  readonly months: readonly string[];
  /** Шаблон со токенами `{{day}}`, `{{month}}`, `{{year}}`. */
  readonly dateFormat: string;
  /** Что показать вместо даты, когда её нет или она битая. */
  readonly noDate: string;
  /** Подпись времени чтения с токеном `{{minutes}}`. */
  readonly readingTime: string;
};

/** Подключение: нужен только `$client` (postgres.js), без drizzle-слоя. */
export type PublicArticlesDb = Pick<Db, '$client'>;

/** Публичный ли статус? Всё остальное — черновик, на витрину не выходит. */
export function isPublicStatus(status: string): boolean {
  return (PUBLIC_STATUSES as readonly string[]).includes(status);
}

/**
 * Дата из БД в одну ISO-строку.
 *
 * postgres.js отдаёт `timestamptz` то объектом `Date`, то ISO-строкой —
 * зависит от того, как значение попало в базу (`NOW()` в SQL или параметр из
 * воркера). Прецедент — `toIsoString` в `lib/article-dto.ts`; повторяем его
 * здесь, чтобы модуль витрины оставался самодостаточным. Битое значение →
 * null, страница не падает.
 */
export function toIsoString(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Slug из URL в канонический вид или null.
 *
 * Правила те же, что у генератора адресов (`apps/worker/src/slug.ts`):
 * строчные латиница и цифры, дефисы между словами, до `SLUG_MAX_LENGTH`.
 * Приводим к нижнему регистру и режем пробелы: в ссылку из письма легко
 * попасть с хвостовым пробелом. `../etc`, `%2F`, кириллицу и пустоту
 * отдаём как null — страница отвечает 404, а не идёт запросом в базу.
 */
export function normalizeSlug(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const slug = raw.trim().toLowerCase();
  if (slug.length > SLUG_MAX_LENGTH) {
    return null;
  }
  return SLUG_PATTERN.test(slug) ? slug : null;
}

/** Поля, общие у карточки и полной статьи. */
function sharedFields(row: PublicArticleDbRow) {
  return {
    slug: row.slug,
    title: row.title,
    headline: row.v_meta_title ?? row.title,
    metaDescription: row.v_meta_description,
    publishedAt: toIsoString(row.published_at),
    readingTime: row.v_reading_time,
    image: row.cover_path,
  };
}

/** Строка БД в карточку; null — если статус не публичный. */
export function toPublicArticleCard(row: PublicArticleDbRow): PublicArticleCard | null {
  if (!isPublicStatus(row.status)) {
    return null;
  }
  return sharedFields(row);
}

/** Строка БД в полную статью; null — если статус не публичный. */
export function toPublicArticle(row: PublicArticleDbRow): PublicArticle | null {
  if (!isPublicStatus(row.status)) {
    return null;
  }
  return { ...sharedFields(row), html: row.v_html, markdown: row.v_markdown };
}

/**
 * Порядок на витрине: свежие сверху, статьи без даты — в конце.
 *
 * Дата может отсутствовать: `published_at` пуст, пока статью не опубликовали,
 * а у черновика без версии её и вовсе нет. На равных датах порядок остаётся
 * как из базы — сортировка стабильна, а SQL уже упорядочил строки по
 * `created_at`. Значение, которое не читается датой, считаем отсутствующим.
 */
export function sortPublicCards<T extends { publishedAt: string | null }>(
  items: readonly T[],
): T[] {
  const time = (value: string | null): number => {
    if (value === null) {
      return -Infinity;
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? -Infinity : parsed;
  };
  return [...items].sort((left, right) => time(right.publishedAt) - time(left.publishedAt));
}

/**
 * Строки БД в карточки: фильтр по статусу плюс сортировка по дате.
 *
 * Статус отсекается и в SQL, и здесь — защита от того, что запрос или схему
 * поправят, а витрина начнёт показывать черновики.
 */
export function publicCards(rows: readonly PublicArticleDbRow[]): PublicArticleCard[] {
  const cards: PublicArticleCard[] = [];
  for (const row of rows) {
    const card = toPublicArticleCard(row);
    if (card !== null) {
      cards.push(card);
    }
  }
  return sortPublicCards(cards);
}

/** `N` самых свежих публичных статей — список `/news`. */
export function latestPublicCards(
  rows: readonly PublicArticleDbRow[],
  limit: number = NEWS_LIMIT,
): PublicArticleCard[] {
  if (limit <= 0) {
    return [];
  }
  return publicCards(rows).slice(0, Math.trunc(limit));
}

/**
 * Карточки с одинаковым slug -> одна, первая по свежести; порядок сохраняется.
 *
 * Slug уникален только внутри проекта (`articles_project_id_slug_key` в
 * packages/db/src/schema/articles.ts): две статьи из разных проектов могут
 * лежать по одному адресу. Страница `/blog/[slug]` (`fetchPublicArticleBySlug`)
 * отдаёт первую по свежести статью с этим адресом, поэтому вторая карточка с
 * тем же слагом ведёт ровно в ту же статью — на витрине ей места нет. Заодно
 * после дедупликации `key={card.slug}` в списках снова честно уникален.
 */
export function dedupeCardsBySlug(cards: PublicArticleCard[]): PublicArticleCard[] {
  const seen = new Set<string>();
  const unique: PublicArticleCard[] = [];
  for (const card of cards) {
    if (seen.has(card.slug)) {
      continue;
    }
    seen.add(card.slug);
    unique.push(card);
  }
  return unique;
}

/**
 * `?page=` и `?limit=` списка.
 *
 * Мусор в URL — не ошибка пользователя, а повод показать первую страницу:
 * витрина не должна отдавать 500 из-за `?page=abc`. Значения целые,
 * `page >= 0`, `limit` в диапазоне 1..50.
 */
export function parsePublicListQuery(params: {
  readonly page?: string | string[] | undefined;
  readonly limit?: string | string[] | undefined;
}): PublicListQuery {
  return {
    page: wholeNumber(params.page, 0, 0),
    limit: wholeNumber(params.limit, DEFAULT_LIST_LIMIT, 1),
  };
}

/** Смещение OFFSET по разобранным параметрам. */
export function publicListOffset(query: PublicListQuery): number {
  return query.page * query.limit;
}

/** Сколько страниц по `total` записей при `limit`. */
export function publicPageCount(total: number, limit: number): number {
  if (total <= 0 || limit <= 0) {
    return 0;
  }
  return Math.ceil(total / limit);
}

/**
 * Дата публикации для человека: «November 23, 2026» / «23 ноября 2026».
 *
 * Месяцы берём из словаря, а не из `Intl`: набор строк остаётся в i18n, а
 * вывод не зависит от полноты ICU в образе контейнера. Считаем по UTC — как
 * `formatDate` в `lib/project-view.ts`, чтобы страница не гуляла на день
 * вместе с таймзоной сервера.
 */
export function formatPublicDate(
  value: Date | string | null | undefined,
  copy: DateFormatCopy,
): string {
  const iso = toIsoString(value);
  if (iso === null) {
    return copy.noDate;
  }
  const date = new Date(iso);
  const month = copy.months[date.getUTCMonth()] ?? '';
  return copy.dateFormat
    .replaceAll('{{day}}', String(date.getUTCDate()))
    .replaceAll('{{month}}', month)
    .replaceAll('{{year}}', String(date.getUTCFullYear()));
}

/**
 * Подпись времени чтения: «9 min read» / «9 мин чтения».
 * null — если времени чтения нет или оно не читается числом: страница
 * просто не показывает эту строку, «0 min read» честнее не бывает.
 */
export function formatReadingTime(
  minutes: number | null | undefined,
  copy: Pick<DateFormatCopy, 'readingTime'>,
): string | null {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) {
    return null;
  }
  return copy.readingTime.replaceAll('{{minutes}}', String(Math.round(minutes)));
}

/** Первое значение параметра (App Router отдаёт массив при `?page=1&page=2`). */
function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Целое ≥ min из строки запроса; мусор и выход за диапазон — значение по умолчанию. */
function wholeNumber(
  raw: string | string[] | undefined,
  fallback: number,
  min: number,
): number {
  const text = firstValue(raw);
  if (text === undefined || !/^\d+$/.test(text)) {
    return fallback;
  }
  const value = Number(text);
  if (value < min || !Number.isSafeInteger(value)) {
    return fallback;
  }
  return Math.min(value, MAX_LIST_LIMIT);
}

/**
 * Готовые статьи аккаунта витрины, свежие сверху.
 *
 * `accountId` — UUID аккаунта SEOArt (см. `lib/showcase.ts`); `null` — аккаунт
 * не настроен, витрина пуста и запрос в базу не уходит. Статья принадлежит
 * аккаунту через проект: `articles.project_id → projects.account_id`, поэтому
 * в запросе JOIN `projects` и условие `p.account_id`.
 *
 * `published_at` может быть null (статья одобрена без даты), поэтому такие
 * строки уходят в конец и порядок по `created_at` делает список стабильным.
 *
 * Список колонок повторяется в каждом запросе намеренно: postgres.js подставляет
 * интерполяцию как параметр (`$1`), поэтому SQL-фрагмент в переменную сюда не
 * вынести — получился бы `SELECT $1`.
 */
export async function fetchPublicArticleCards(
  query: PublicListQuery,
  accountId: string | null,
  db: PublicArticlesDb = getDb(),
): Promise<PublicArticleCard[]> {
  if (accountId === null) {
    return [];
  }
  const [statusA, statusB] = PUBLIC_STATUSES;
  const limit = Math.max(1, Math.trunc(query.limit));
  const offset = Math.max(0, Math.trunc(publicListOffset(query)));
  const rows: PublicArticleDbRow[] = await db.$client`
    SELECT
      a.id, a.slug, a.title, a.status, a.cover_path, a.published_at, a.created_at,
      av.meta_title AS v_meta_title,
      av.meta_description AS v_meta_description,
      av.html AS v_html,
      av.markdown AS v_markdown,
      av.reading_time AS v_reading_time
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN article_versions av ON av.id = a.current_version_id
    WHERE p.account_id = ${accountId}
      AND a.status IN (${statusA}, ${statusB})
    ORDER BY a.published_at DESC NULLS LAST, a.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
  return publicCards(rows);
}

/**
 * Самые свежие готовые статьи аккаунта витрины — список `/news`.
 *
 * `accountId` стоит первым, а не вслед за `limit`: у `limit` есть значение по
 * умолчанию, а параметр со значением по умолчанию не может стоять перед
 * обязательным — иначе вызов потерял бы `undefined` посередине.
 */
export async function fetchLatestPublicArticleCards(
  accountId: string | null,
  limit: number = NEWS_LIMIT,
  db: PublicArticlesDb = getDb(),
): Promise<PublicArticleCard[]> {
  if (accountId === null) {
    return [];
  }
  const [statusA, statusB] = PUBLIC_STATUSES;
  const size = Math.max(1, Math.trunc(limit));
  const rows: PublicArticleDbRow[] = await db.$client`
    SELECT
      a.id, a.slug, a.title, a.status, a.cover_path, a.published_at, a.created_at,
      av.meta_title AS v_meta_title,
      av.meta_description AS v_meta_description,
      av.html AS v_html,
      av.markdown AS v_markdown,
      av.reading_time AS v_reading_time
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN article_versions av ON av.id = a.current_version_id
    WHERE p.account_id = ${accountId}
      AND a.status IN (${statusA}, ${statusB})
    ORDER BY a.published_at DESC NULLS LAST, a.created_at DESC
    LIMIT ${size}
  `;
  return latestPublicCards(rows, size);
}

/**
 * Сколько готовых статей на витрине — для подписей и пагинации.
 *
 * Считает ровно тот же набор, что и `fetchPublicArticleCards`: аккаунт
 * витрины плюс публичные статусы. Иначе пагинация обещала бы страницы,
 * которых нет.
 */
export async function countPublicArticles(
  accountId: string | null,
  db: PublicArticlesDb = getDb(),
): Promise<number> {
  if (accountId === null) {
    return 0;
  }
  const [statusA, statusB] = PUBLIC_STATUSES;
  const rows: Array<{ total: string }> = await db.$client`
    SELECT COUNT(*)::text AS total
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    WHERE p.account_id = ${accountId}
      AND a.status IN (${statusA}, ${statusB})
  `;
  return Number(rows[0]?.total ?? 0);
}

/**
 * Одна готовая статья аккаунта витрины по slug или null.
 *
 * Slug уникален внутри проекта (`articles_project_id_slug_key`), а не глобально:
 * в двух проектах одного аккаунта может быть одинаковый адрес. Витрина
 * показывает первую по свежести строку — это следствие существующей схемы,
 * новой колонки или уникального индекса мы не заводим. Чужой аккаунт с таким же
 * адресом ответа не получает: условие по `p.account_id` в запросе.
 */
export async function fetchPublicArticleBySlug(
  slug: string,
  accountId: string | null,
  db: PublicArticlesDb = getDb(),
): Promise<PublicArticle | null> {
  if (accountId === null) {
    return null;
  }
  const [statusA, statusB] = PUBLIC_STATUSES;
  const rows: PublicArticleDbRow[] = await db.$client`
    SELECT
      a.id, a.slug, a.title, a.status, a.cover_path, a.published_at, a.created_at,
      av.meta_title AS v_meta_title,
      av.meta_description AS v_meta_description,
      av.html AS v_html,
      av.markdown AS v_markdown,
      av.reading_time AS v_reading_time
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN article_versions av ON av.id = a.current_version_id
    WHERE a.slug = ${slug}
      AND p.account_id = ${accountId}
      AND a.status IN (${statusA}, ${statusB})
    ORDER BY a.published_at DESC NULLS LAST, a.created_at DESC
    LIMIT 1
  `;
  const row = rows[0];
  return row === undefined ? null : toPublicArticle(row);
}
