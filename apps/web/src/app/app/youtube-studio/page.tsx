import type { Metadata } from 'next';

import { getDb } from '@seobot/db';
import { getLocale } from '@/lib/i18n';
import { getYoutubeCopy } from '@/lib/youtube-copy';
import { requireActor } from '@/lib/session';

import { YoutubeStudioClient } from './youtube-studio-client';

interface ProjectRow {
  id: string;
  name: string;
}

interface HeadlineRow {
  id: string;
  project_id: string;
  article_id: string | null;
  title: string;
  angle: string | null;
  source: string;
  scheduled_for: string | null;
  status: string;
  created_at: string;
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return { title: getYoutubeCopy(locale).heading };
}

// Данные зависят от cookie и БД — страница за каждый запрос.
export const instant = false;

/**
 * /app/youtube-studio — видео → headline в очередь генерации.
 *
 * Форма (проект + URL) сверху; ниже — последние headlines с `source='api'`
 * (именно 'api', а не 'generated': generated помечают is_news=true и
 * превращали бы видео в новость).
 */
export default async function YoutubeStudioPage(): Promise<React.ReactNode> {
  const actor = await requireActor();
  const db = getDb();

  const projects: ProjectRow[] = await db.$client`
    SELECT id, name FROM projects WHERE account_id = ${actor.account.id} ORDER BY name
  `;

  const rows: HeadlineRow[] = await db.$client`
    SELECT h.id, h.project_id, h.article_id, h.title, h.angle,
           h.source, h.scheduled_for, h.status, h.created_at
    FROM headlines h
    JOIN projects p ON p.id = h.project_id
    WHERE p.account_id = ${actor.account.id} AND h.source = 'api'
    ORDER BY h.created_at DESC
    LIMIT 20
  `;

  const locale = await getLocale();
  const copy = getYoutubeCopy(locale);

  return (
    <>
      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{copy.lead}</p>
      </header>

      <YoutubeStudioClient
        initial={rows.map((r) => ({
          id: r.id,
          projectId: r.project_id,
          articleId: r.article_id,
          title: r.title,
          angle: r.angle,
          source: r.source,
          scheduledFor: r.scheduled_for,
          status: r.status,
          createdAt: r.created_at,
        }))}
        projects={projects.map((p) => ({ id: p.id, name: p.name }))}
        copy={copy}
      />
    </>
  );
}
