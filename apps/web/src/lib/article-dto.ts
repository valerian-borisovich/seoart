/**
 * Преобразование строк БД в формат публичного API (раздел 10 дизайна).
 *
 * Чистые функции без БД: роут сам выбирает строки (статья + текущая версия
 * + связанные статьи) и передаёт сюда. Черновики сюда не попадают — фильтрация
 * по статусу `ready`/`published` живёт в роуте, а на этом уровне статус
 * влияет только на флаг `published`.
 *
 * Строки БД описаны своими интерфейсами: `@seoart/web` не зависит от
 * `drizzle-orm` напрямую (он внутри `@seoart/db`), поэтому типы вынесены сюда.
 */

/** Строка таблицы `articles` (только поля, которые нужны API). */
export type ArticleRow = {
  id: string;
  slug: string;
  title: string;
  status: 'planned' | 'generating' | 'review' | 'ready' | 'published' | 'failed';
  coverPath: string | null;
  publishedAt: Date | string | null;
};

/** Строка таблицы `article_versions` (только поля, которые нужны API). */
export type ArticleVersionRow = {
  metaTitle: string | null;
  metaDescription: string | null;
  metaKeywords: string | null;
  outline: unknown;
  html: string | null;
  markdown: string | null;
  readingTime: number | null;
};

/** Поле `tags` контракта: в MVP у статьи нет отдельных тегов. */
export type ArticleTag = { title: string; slug: string };

/** Поле `category` контракта: в MVP категории отдельной таблицей не ведут. */
export type ArticleCategory = { title: string; slug: string };

/** Связанная статья в `relatedPosts`: только адресная часть. */
export type RelatedPost = { slug: string; headline: string };

/** Статья в виде, который уходит наружу: camelCase, готовая к `Response.json`. */
export type ArticleDto = {
  id: string;
  slug: string;
  title: string;
  headline: string;
  metaDescription: string | null;
  metaKeywords: string | null;
  outline: unknown;
  html: string | null;
  markdown: string | null;
  readingTime: number | null;
  image: string | null;
  tags: ArticleTag[];
  category: ArticleCategory | null;
  relatedPosts: RelatedPost[];
  published: boolean;
  publishedAt: string | null;
};

/**
 * Верхняя граница `page`. Дальше `OFFSET` становится дороже полезного
 * ответа: Postgres должен пройти и отбросить `page * limit` строк, а на
 * 100-тысячной странице каталога клиентов не бывает. Для публичного API это
 * ещё и защита от «прогулки» по всей таблице одним ключом.
 */
export const MAX_PAGE = 1000;

/**
 * Разбор `page` и `limit` из query-параметров списка статей.
 *
 * Чистая функция: отдаёт либо разбор, либо текст ошибки — покрыта
 * юнит-тестом без HTTP. Значения приходят строками (App Router так отдаёт).
 */
export function parsePagination(
  rawPage: string | undefined,
  rawLimit: string | undefined,
): { ok: true; page: number; limit: number } | { ok: false; error: string } {
  const page = rawPage ?? '0';
  if (!/^\d+$/.test(page)) {
    return { ok: false, error: `page должен быть целым числом ≥ 0, прислано: ${page}` };
  }
  const pageValue = Number(page);
  if (pageValue > MAX_PAGE) {
    return { ok: false, error: `page должен быть ≤ ${MAX_PAGE}, прислано: ${pageValue}` };
  }

  const limit = rawLimit ?? '10';
  if (!/^\d+$/.test(limit)) {
    return { ok: false, error: `limit должен быть целым числом 1..50, прислано: ${limit}` };
  }
  const limitValue = Number(limit);
  if (limitValue < 1 || limitValue > 50) {
    return { ok: false, error: `limit должен быть в диапазоне 1..50, прислано: ${limitValue}` };
  }

  return { ok: true, page: pageValue, limit: limitValue };
}

/**
 * `article_versions` — источник текста: markdown, html, plan (outline),
 * meta-данные и readingTime. `null` — статья ещё без версий, контент пустой.
 */
function versionFields(version: ArticleVersionRow | null) {
  return {
    headline: version?.metaTitle ?? undefined,
    metaDescription: version?.metaDescription ?? null,
    metaKeywords: version?.metaKeywords ?? null,
    outline: version?.outline ?? null,
    html: version?.html ?? null,
    markdown: version?.markdown ?? null,
    readingTime: version?.readingTime ?? null,
  };
}

/**
 * Строка `articles` из списка (с LEFT JOIN версии) в форме, которую отдаёт postgres.js.
 * Живёт здесь, а не в роуте: маппинг покрывается юнит-тестом без БД.
 */
export type ArticleListDbRow = {
  id: string;
  slug: string;
  title: string;
  status: string;
  cover_path: string | null;
  published_at: Date | null;
  /** id версии; null, если `current_version_id` у статьи пуст. */
  v_id: string | null;
  v_meta_title: string | null;
  v_meta_description: string | null;
  v_meta_keywords: string | null;
  v_outline: unknown;
  v_html: string | null;
  v_markdown: string | null;
  v_reading_time: number | null;
};

/**
 * Строка списка в пару (статья, версия) для `toArticleDto`.
 * Если `current_version_id` пуст — все `v_*` nullы, версия = null.
 */
export function mapArticleWithVersion(row: ArticleListDbRow): {
  article: ArticleRow;
  version: ArticleVersionRow | null;
} {
  const version: ArticleVersionRow | null = row.v_id === null
    ? null
    : {
        metaTitle: row.v_meta_title,
        metaDescription: row.v_meta_description,
        metaKeywords: row.v_meta_keywords,
        outline: row.v_outline,
        html: row.v_html,
        markdown: row.v_markdown,
        readingTime: row.v_reading_time,
      };

  return {
    article: {
      id: row.id,
      slug: row.slug,
      title: row.title,
      status: row.status as ArticleRow['status'],
      coverPath: row.cover_path,
      publishedAt: row.published_at,
    },
    version,
  };
}

/**
 * Строка БД статьи в DTO.
 *
 * `headline` берём из `metaTitle` версии, иначе — из заголовка статьи:
 * клиенту нужен человекочитаемый заголовок в любом случае.
 * `published` — true только для статуса `published`; `ready` отдаём тоже
 * (раздел 10: `ready` или `published`), но публикуемой статью не считаем.
 */
/**
 * postgres.js отдаёт timestamptz то объектом Date, то ISO-строкой — зависит от
 * того, как значение попало в базу (NOW() в SQL или параметр-строка из воркера).
 * Клиенту нужен один формат, поэтому приводим оба вида к ISO.
 */
function toIsoString(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function toArticleDto(
  article: ArticleRow,
  version: ArticleVersionRow | null,
  relatedPosts: RelatedPost[] = [],
): ArticleDto {
  const fields = versionFields(version);

  return {
    id: article.id,
    slug: article.slug,
    title: article.title,
    headline: fields.headline ?? article.title,
    metaDescription: fields.metaDescription,
    metaKeywords: fields.metaKeywords,
    outline: fields.outline,
    html: fields.html,
    markdown: fields.markdown,
    readingTime: fields.readingTime,
    image: article.coverPath ?? null,
    tags: [],
    category: null,
    relatedPosts,
    published: article.status === 'published',
    publishedAt: toIsoString(article.publishedAt),
  };
}
