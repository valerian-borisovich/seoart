/**
 * GET /api/v1/articles/:slug — одна готовая статья аккаунта по ключу x-api-key.
 *
 * 404 и для несуществующего slug, и для черновика: клиенту нельзя раскрывать,
 * что черновик существует. Черновиком считается любой статус, кроме
 * `ready`/`published` (раздел 10 дизайна).
 */

import { getDb } from '@seoart/db';
import { resolveApiKey } from '@/lib/api-key';
import { toArticleDto, type ArticleRow, type ArticleVersionRow, type RelatedPost } from '@/lib/article-dto';
import type { NextRequest } from 'next/server';

/** Сколько связанных статей показываем в `relatedPosts`. */
const RELATED_LIMIT = 3;

/** Статусы, которые видит внешний клиент (раздел 10 дизайна). */
const VISIBLE_STATUSES = ['ready', 'published'] as const;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const key = request.headers.get('x-api-key');
  if (!key) {
    return Response.json({ error: 'invalid_api_key' }, { status: 401 });
  }

  const accountId = await resolveApiKey(getDb(), key);
  if (!accountId) {
    return Response.json({ error: 'invalid_api_key' }, { status: 401 });
  }

  const { slug } = await context.params;
  const notFound = () =>
    Response.json({ error: 'article_not_found' }, { status: 404 });

  const db = getDb();
  const [statusA, statusB] = VISIBLE_STATUSES;

  type ArticleWithVersionRow = {
    id: string;
    slug: string;
    title: string;
    status: string;
    cover_path: string | null;
    published_at: Date | null;
    project_id: string;
    v_meta_title: string | null;
    v_meta_description: string | null;
    v_meta_keywords: string | null;
    v_outline: unknown;
    v_html: string | null;
    v_markdown: string | null;
    v_reading_time: number | null;
  };

  // Статья ищется только в проектах аккаунта и только в видимых статусах.
  const rows: ArticleWithVersionRow[] = await db.$client`
    SELECT
      a.id, a.slug, a.title, a.status, a.cover_path, a.published_at, a.project_id,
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
      AND a.slug = ${slug}
      AND a.status IN (${statusA}, ${statusB})
    LIMIT 1
  `;

  const row = rows[0];
  if (!row) {
    return notFound();
  }

  const article: ArticleRow = {
    id: row.id,
    slug: row.slug,
    title: row.title,
    status: row.status as ArticleRow['status'],
    coverPath: row.cover_path,
    publishedAt: row.published_at,
  };

  const version: ArticleVersionRow = {
    metaTitle: row.v_meta_title,
    metaDescription: row.v_meta_description,
    metaKeywords: row.v_meta_keywords,
    outline: row.v_outline,
    html: row.v_html,
    markdown: row.v_markdown,
    readingTime: row.v_reading_time,
  };

  // Связанные статьи — другие видимые статьи того же проекта, по publishedAt DESC.
  const relatedRows: Array<{ slug: string; meta_title: string | null; title: string }> =
    await db.$client`
      SELECT a.slug, a.title, av.meta_title
      FROM articles a
      LEFT JOIN article_versions av ON av.id = a.current_version_id
      WHERE a.project_id = ${row.project_id}
        AND a.id <> ${row.id}
        AND a.status IN (${statusA}, ${statusB})
      ORDER BY a.published_at DESC NULLS LAST
      LIMIT ${RELATED_LIMIT}
    `;

  const relatedPosts: RelatedPost[] = relatedRows.map((r) => ({
    slug: r.slug,
    headline: r.meta_title ?? r.title,
  }));

  return Response.json(toArticleDto(article, version, relatedPosts));
}
