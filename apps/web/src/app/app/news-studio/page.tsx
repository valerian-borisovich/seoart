import type { Metadata } from 'next';

import { getDb } from '@seoart/db';
import { getLocale } from '@/lib/i18n';
import { getNewsStudioCopy } from '@/lib/news-copy';
import { requireActor } from '@/lib/session';

import { NewsStudioClient } from './news-studio-client';

interface ProjectRow {
  id: string;
  name: string;
}

interface NewsArticleRow {
  id: string;
  project_id: string;
  title: string;
  status: string;
  created_at: string;
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return { title: getNewsStudioCopy(locale).heading };
}

// Данные зависят от cookie и БД — страница за каждый запрос.
export const instant = false;

/**
 * /app/news-studio — свежая новость по теме проекта → очередь генерации.
 *
 * Форма (проект + query) и список новостных статей (`articles.is_news = true`).
 * Статусы: generating (в пайплайне) / published / failed / draft.
 */
export default async function NewsStudioPage(): Promise<React.ReactNode> {
  const actor = await requireActor();
  const db = getDb();

  const projects: ProjectRow[] = await db.$client`
    SELECT id, name FROM projects WHERE account_id = ${actor.account.id} ORDER BY name
  `;

  const articles: NewsArticleRow[] = await db.$client`
    SELECT a.id, a.project_id, a.title, a.status, a.created_at
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    WHERE a.is_news = true AND p.account_id = ${actor.account.id}
    ORDER BY a.created_at DESC
    LIMIT 50
  `;

  const locale = await getLocale();
  const copy = getNewsStudioCopy(locale);

  return (
    <>
      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{copy.lead}</p>
      </header>

      <NewsStudioClient
        initial={articles.map((a) => ({
          id: a.id,
          projectId: a.project_id,
          title: a.title,
          status: a.status,
          createdAt: a.created_at,
        }))}
        projects={projects.map((p) => ({ id: p.id, name: p.name }))}
        copy={copy}
      />
    </>
  );
}
