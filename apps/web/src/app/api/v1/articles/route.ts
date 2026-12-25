/**
 * GET /api/v1/articles — список готовых статей аккаунта по ключу x-api-key.
 *
 * Параметры: `page` (0-based, по умолчанию 0, не больше `MAX_PAGE`),
 * `limit` (1..50, по умолчанию 10). `category` и `tag` — часть контракта
 * раздела 10 дизайна, но в MVP таблицы категорий и тегов нет, поэтому
 * параметры принимаются и пока не фильтруют.
 *
 * По ключу действует лимит 60 запросов в минуту (пункт 6.3) — при превышении
 * 429 с `Retry-After`. Считаем после проверки ключа: незачем копить счётчики
 * для мусорных значений заголовка.
 */

import { getDb } from '@seoart/db';
// Импорты из `src/lib` — относительные, а не через алиас `@/`: в `vitest.config.mts`
// этого пакета нет `resolve.alias`, поэтому тест, который импортирует роут
// напрямую (`route.test.ts`), алиас бы не разрешил. В остальном `app/**` живёт на `@/`.
import { hashApiKey, resolveApiKey } from '../../../../lib/api-key';
import {
  mapArticleWithVersion,
  parsePagination,
  toArticleDto,
  type ArticleListDbRow,
} from '../../../../lib/article-dto';
import { checkRateLimit } from '../../../../lib/rate-limit';
import type { NextRequest } from 'next/server';

/** Статусы, которые видит внешний клиент (раздел 10 дизайна). */
const VISIBLE_STATUSES = ['ready', 'published'] as const;

/**
 * Лимит на ключ API (пункт 6.3): 60 запросов в минуту — клиент, который
 * синхронизирует каталог раз в минуту, укладывается с запасом, а скрейпер,
 * обходящий список построчно, упирается в 429 и читает `Retry-After`.
 */
const ARTICLES_RATE_LIMIT = { limit: 60, windowMs: 60_000 };

/** 401 без деталей: не раскрываем, что именно не так с ключом. */
function unauthorized(): Response {
  return Response.json({ error: 'invalid_api_key' }, { status: 401 });
}

/** 400 с понятным текстом для конкретной кривой строки в query. */
function badRequest(message: string): Response {
  return Response.json({ error: message }, { status: 400 });
}

/** 429: сколько секунд осталось до освобождения слота — в `Retry-After`. */
function tooManyRequests(retryAfterSeconds: number): Response {
  return Response.json(
    { error: 'too_many_requests' },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } },
  );
}

export async function GET(request: NextRequest): Promise<Response> {
  const key = request.headers.get('x-api-key');
  if (!key) {
    return unauthorized();
  }

  const accountId = await resolveApiKey(getDb(), key);
  if (!accountId) {
    return unauthorized();
  }

  // Счётчик — по ключу, но не по самому ключу: в Map не должен попадать
  // секрет, который клиент передаёт в заголовке. Берём SHA-256 (`hashApiKey`
  // — та же функция, что и для колонки `api_keys.hash`); альтернатива была бы
  // `accountId`, но тогда один клиент лишал бы бюджета другие ключи аккаунта.
  const limit = checkRateLimit(`api|articles|key:${hashApiKey(key)}`, ARTICLES_RATE_LIMIT);
  if (!limit.allowed) {
    return tooManyRequests(limit.retryAfterSeconds);
  }

  const search = request.nextUrl.searchParams;
  const pagination = parsePagination(
    search.get('page') ?? undefined,
    search.get('limit') ?? undefined,
  );
  if (!pagination.ok) {
    return badRequest(pagination.error);
  }

  const db = getDb();
  const [statusA, statusB] = VISIBLE_STATUSES;

  // Список готовых статей проектов аккаунта, по publishedAt DESC.
  // Текущая версия подтягивается LEFT JOIN-ом: контракту нужен полный объект
  // статьи (html, markdown, метаданные) в списке, а не только в slug-роуте.
  const rows: ArticleListDbRow[] = await db.$client`
    SELECT
      a.id, a.slug, a.title, a.status, a.cover_path, a.published_at,
      av.id AS v_id,
      av.meta_title AS v_meta_title,
      av.meta_description AS v_meta_description,
      av.meta_keywords AS v_meta_keywords,
      av.outline AS v_outline,
      av.html AS v_html,
      av.markdown AS v_markdown,
      av.reading_time AS v_reading_time
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN article_versions av ON av.id = a.current_version_id
    WHERE p.account_id = ${accountId}
      AND a.status IN (${statusA}, ${statusB})
    ORDER BY a.published_at DESC NULLS LAST, a.created_at DESC
    LIMIT ${pagination.limit} OFFSET ${pagination.page * pagination.limit}
  `;

  // Всего готовых статей для total.
  const totalRows: Array<{ total: string }> = await db.$client`
    SELECT COUNT(*)::text AS total
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    WHERE p.account_id = ${accountId} AND a.status IN (${statusA}, ${statusB})
  `;
  const total = Number(totalRows[0]?.total ?? 0);

  const articlesOut = rows.map((row) => {
    const { article, version } = mapArticleWithVersion(row);
    return toArticleDto(article, version);
  });

  return Response.json({
    articles: articlesOut,
    total,
    page: pagination.page,
    limit: pagination.limit,
  });
}
