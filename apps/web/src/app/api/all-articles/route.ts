/**
 * GET /api/all-articles — все статьи проектов аккаунта с поиском и фильтрами.
 *
 * Query: `project=<uuid|all>`, `status=<article_status|all>`, `q=<строка>`,
 * `page` (1-based), `limit` (1..100, по умолчанию 20). Пустой параметр читается
 * как `all`: страница без фильтров — нормальное состояние.
 *
 * Ответ:
 *   200 { articles, total, page, limit, pages }
 *       article: { id, title, slug, status, isManual, projectId, projectName,
 *                  createdAt, publishedAt }
 *       порядок — `created_at DESC`: свежие статьи сверху, как в списке проекта;
 *   400 { error } — битый параметр: project | status | page | limit;
 *   401 { error } — нет сессии.
 *
 * Чужие статьи недоступны даже теоретически: `WHERE p.account_id = <актор>`
 * стоит в условии выборки (см. `buildWhere`), а не проверкой после.
 */

import { getDb, type Db } from '@seoart/db';
import {
  buildWhere,
  offsetFor,
  parseCreateManualArticle,
  parseFilters,
  toListItem,
  totalPages,
  uniqueSlug,
  type ArticleListItem,
  type ArticleListRow,
} from '@/lib/all-articles';
import { getCurrentActor } from '@/lib/session';

/**
 * Занятые в проекте slug'и вокруг базы: точное совпадение и `base-2`, …
 *
 * Заодно ответ на вопрос «свободен ли slug» для явного ввода. Ограничение
 * строки — как в воркере: 200 строк хватает, чтобы подобрать суффикс.
 */
async function takenSlugs(db: Db, projectId: string, base: string): Promise<string[]> {
  const rows: Array<{ slug: string }> = await db.$client`
    SELECT slug
    FROM articles
    WHERE project_id = ${projectId} AND (slug = ${base} OR slug LIKE ${`${base}-%`})
    LIMIT 200
  `;
  return rows.map((row) => row.slug);
}

export async function GET(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const query = new URL(request.url).searchParams;
  const parsed = parseFilters({
    project: query.get('project'),
    status: query.get('status'),
    q: query.get('q'),
    page: query.get('page'),
    limit: query.get('limit'),
  });
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const filters = parsed.value;
  const where = buildWhere(filters, actor.account.id);
  const offset = offsetFor(filters.page, filters.limit);
  const db = getDb();

  // Текст WHERE строит buildWhere: в него попадают только служебные слова,
  // значения — параметрами $1..$n, поэтому `unsafe` здесь так же безопасен,
  // как шаблонный тег. Динамика нужна: фильтров может быть ноль, один или три.
  const countRows: Array<{ count: number }> = await db.$client.unsafe(
    `SELECT count(*)::int AS count
       FROM articles a
       JOIN projects p ON p.id = a.project_id
       ${where.text}`,
    [...where.params],
  );
  const total = countRows[0]?.count ?? 0;

  const rows: ArticleListRow[] = await db.$client.unsafe(
    `SELECT a.id, a.slug, a.title, a.status, a.is_manual,
            a.created_at, a.published_at, a.project_id, p.name AS project_name
       FROM articles a
       JOIN projects p ON p.id = a.project_id
       ${where.text}
      ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${where.params.length + 1} OFFSET $${where.params.length + 2}`,
    [...where.params, filters.limit, offset],
  );

  const articles: ArticleListItem[] = rows.map(toListItem);
  return Response.json({
    articles,
    total,
    page: filters.page,
    limit: filters.limit,
    pages: totalPages(total, filters.limit),
  });
}

/**
 * POST /api/all-articles — ручная статья («+ Empty article»), без кредита.
 *
 * Тело: `{ project: <uuid>, title: <3..200>, slug?: <slug> }`.
 *
 * Создаётся строка `articles` со `status='review'`, `is_manual=true` и
 * `idea_id = NULL`, плюс версия 1 с минимальным markdown: пустую версию
 * отвергает редактор, поэтому оставляем заголовок верхнего уровня.
 * `current_version_id` указывает на неё.
 *
 * Кредит НЕ списывается: ни строк в `credit_transactions`, ни изменения
 * `accounts.credits` — ручная статья ничего не стоит (CONTEXT.md, Manual
 * Article). Статья сразу в `review`, то есть её можно править и одобрить.
 *
 * Ответы:
 *   201 { id, slug, title, status } — создана;
 *   400 { error } — битое поле: project | title_* | slug_*;
 *   401 { error } — нет сессии;
 *   404 { error } — проекта нет или он чужой;
 *   409 { error: 'duplicateSlug' } — slug занят в проекте.
 */
export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'body' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return Response.json({ error: 'body' }, { status: 400 });
  }

  const fields = body as Record<string, unknown>;
  const parsed = parseCreateManualArticle({
    project: fields['project'],
    title: fields['title'],
    slug: fields['slug'],
  });
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: 400 });
  }
  const draft = parsed.value;

  const db = getDb();
  const project: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects
    WHERE id = ${draft.projectId} AND account_id = ${actor.account.id}
    LIMIT 1
  `;
  if (project.length === 0) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  // Slug уникален внутри проекта. Явный slug не переиначиваем: коллизия —
  // отказ, а не тихий суффикс. Авто-slug, наоборот, сам берёт `-2`, `-3`, …
  const taken = await takenSlugs(db, draft.projectId, draft.slug);
  if (draft.slugProvided && taken.includes(draft.slug)) {
    return Response.json({ error: 'duplicateSlug' }, { status: 409 });
  }
  const slug = uniqueSlug(draft.slug, taken);
  if (slug === null) {
    return Response.json({ error: 'duplicateSlug' }, { status: 409 });
  }

  try {
    const created = await db.$client.begin(async (tx) => {
      const inserted: Array<{ id: string }> = await tx`
        INSERT INTO articles (project_id, idea_id, slug, title, status, is_manual)
        VALUES (${draft.projectId}, NULL, ${slug}, ${draft.title}, 'review', true)
        RETURNING id
      `;
      const articleId = inserted[0]?.id;
      if (articleId === undefined) {
        return null;
      }

      const versions: Array<{ id: string }> = await tx`
        INSERT INTO article_versions (article_id, version, markdown)
        VALUES (${articleId}, 1, ${draft.markdown})
        RETURNING id
      `;
      const versionId = versions[0]?.id ?? null;
      if (versionId !== null) {
        await tx`
          UPDATE articles SET current_version_id = ${versionId}, updated_at = NOW()
          WHERE id = ${articleId}
        `;
      }
      return { id: articleId, versionId };
    });

    if (created === null) {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    return Response.json(
      { id: created.id, slug, title: draft.title, status: 'review' },
      { status: 201 },
    );
  } catch (error) {
    // Гонка: параллельная вкладка успела занять slug между SELECT и INSERT.
    if ((error as { code?: string } | null)?.code === '23505') {
      return Response.json({ error: 'duplicateSlug' }, { status: 409 });
    }
    throw error;
  }
}
