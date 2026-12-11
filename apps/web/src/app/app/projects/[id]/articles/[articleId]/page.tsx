import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { getDb } from '@seobot/db';
import { getDictionary, getLocale } from '@/lib/i18n';
import { editorCopy } from '@/lib/editor-copy';
import { renderMarkdownPreview } from '@/lib/markdown-preview';
import { requireActor } from '@/lib/session';
import { articleStatusKey } from '@/lib/project-view';
import EditorClient from './editor-client';

// Страница зависит от cookie-сессии и состояния БД — только динамический рендер.
export const instant = false;





interface ArticleRow {
  id: string;
  slug: string;
  title: string;
  status: string;
  decline_reason: string | null;
  published_at: string | null;
  project_name: string;
  project_timezone: string;
  cost_usd: string | null;
  v_id: string | null;
  v_version: number | null;
  v_markdown: string | null;
  v_created_at: string | null;
}

interface VersionRow {
  id: string;
  version: number;
  created_at: string | null;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string; articleId: string }>;
}): Promise<Metadata> {
  const dictionary = await getDictionary();
  const { articleId } = await params;
  const actor = await requireActor();
  const rows: Array<{ title: string }> = await getDb().$client`
    SELECT a.title
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    WHERE a.id = ${articleId} AND p.account_id = ${actor.account.id}
    LIMIT 1
  `;
  const title = rows[0]?.title;
  return {
    title:
      (title !== undefined ? `${title} · ` : '') +
      dictionary.auth.project.article.heading +
      ' · Редактор',
  };
}

/**
 * Редактор статьи: markdown + безопасное превью + список версий + откат.
 *
 * Сохранение/откат/отказ — POST на /api/articles/[id]/edit|rollback|decline.
 * Slug при этом не меняется — инвариант схемы.
 */
export default async function ArticleEditorPage({
  params,
}: {
  params: Promise<{ id: string; articleId: string }>;
}) {
  const actor = await requireActor();
  const dictionary = await getDictionary();
  // Локаль нужна клиенту: даты версий форматируются с её порядком частей.
  const locale = await getLocale();
  const copy = dictionary.auth.project;
  const articleCopy = copy.article;
  const { id, articleId } = await params;
  const db = getDb();

  const articleRows = (await db.$client`
    SELECT
      a.id, a.slug, a.title, a.status, a.decline_reason, a.published_at,
      p.name AS project_name,
      p.timezone AS project_timezone,
      (
        SELECT COALESCE(SUM(l.cost_usd), 0)::text
        FROM llm_calls l WHERE l.article_id = a.id
      ) AS cost_usd,
      av.id AS v_id,
      av.version AS v_version,
      av.markdown AS v_markdown,
      av.created_at AS v_created_at
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN article_versions av ON av.id = a.current_version_id
    WHERE a.id = ${articleId} AND p.id = ${id} AND p.account_id = ${actor.account.id}
    LIMIT 1
  `) as unknown as ArticleRow[];
  const article = articleRows[0];
  if (article === undefined) {
    notFound();
  }

  const versions = (await db.$client`
    SELECT id, version, created_at
    FROM article_versions
    WHERE article_id = ${articleId}
    ORDER BY version DESC
  `) as unknown as VersionRow[];

  const statusKey = articleStatusKey(article.status);

  // Превью безопасным рендером (экранирование + минимальная разметка).
  const previewHtml = article.v_markdown === null || article.v_markdown === ''
    ? ''
    : renderMarkdownPreview(article.v_markdown);

  return (
    <>
      <nav className="space-y-1 text-caption text-tertiary" aria-label="breadcrumb">
        <Link href="/app" className="underline">
          {copy.back}
        </Link>
        <span aria-hidden="true"> · </span>
        <Link href={`/app/projects/${id}#articles`} className="underline">
          {article.project_name}
        </Link>
      </nav>

      <div>
        <Link
          href={`/app/projects/${id}#articles`}
          className="text-control text-secondary underline hover:text-primary"
        >
          ← {articleCopy.back}
        </Link>
      </div>

      <header className="space-y-2">
        <p className="text-caption text-tertiary">
          {editorCopy.title}
        </p>
        <h1 className="text-title">{article.title}</h1>
        <p className="font-mono text-caption text-tertiary">/{article.slug}</p>
        {article.decline_reason !== null ? (
          <p className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger">
            Причина отказа: {article.decline_reason}
          </p>
        ) : null}
      </header>

      <dl className="grid gap-6 rounded-card border border-subtle bg-surface p-6 sm:grid-cols-3">
        <div className="space-y-1">
          <dt className="text-caption text-tertiary">{copy.articlesStatusLabel}</dt>
          <dd className="font-medium text-primary">
            {copy.articleStatuses[statusKey]}
          </dd>
        </div>
        <div className="space-y-1">
          <dt className="text-caption text-tertiary">{articleCopy.versionLabel}</dt>
          <dd className="font-medium text-primary">
            {article.v_version === null ? '—' : article.v_version}
          </dd>
        </div>
        <div className="space-y-1">
          <dt className="text-caption text-tertiary">{articleCopy.slugLabel}</dt>
          <dd className="truncate font-mono text-caption text-primary">
            {article.slug}
          </dd>
        </div>
      </dl>

      <EditorClient
        articleId={article.id}
        projectId={id}
        currentVersion={article.v_version ?? 0}
        initialMarkdown={article.v_markdown ?? ''}
        initialPreviewHtml={previewHtml}
        status={article.status}
        versions={versions.map((v) => ({
          id: v.id,
          version: v.version,
          createdAt: v.created_at,
        }))}
        locale={locale}
        timeZone={article.project_timezone}
      />
    </>
  );
}
