import type { Metadata } from 'next';

import { getDb } from '@seobot/db';
import { getLocale } from '@/lib/i18n';
import { getWebhookCopy } from '@/lib/webhook-copy';
import { requireActor } from '@/lib/session';

import { WebhooksClient } from './webhooks-client';

/** Строка webhooks + projects (для display name проекта). */
interface Row {
  id: string;
  project_id: string;
  project_name: string;
  url: string;
  events: string[];
  is_active: boolean;
  created_at: string;
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const copy = getWebhookCopy(locale);
  return { title: copy.heading };
}

// Данные зависят от cookie и от состояния БД — страница за каждый запрос.
export const instant = false;

/**
 * /app/webhooks — список webhook'ов, форма создания, журнал доставок.
 *
 * Секрет показывается один раз, при создании, и сразу уходит в `secretBox`.
 * Дальше в списке только url / events / проект.
 */
export default async function WebhooksPage(): Promise<React.ReactNode> {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getWebhookCopy(locale);

  const db = getDb();
  const rows: Row[] = await db.$client`
    SELECT w.id,
           w.project_id,
           p.name AS project_name,
           w.url,
           w.events,
           w.is_active,
           w.created_at
    FROM webhooks w
    JOIN projects p ON p.id = w.project_id
    WHERE p.account_id = ${actor.account.id}
    ORDER BY w.created_at DESC
  `;

  const list = rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    url: row.url,
    events: Array.isArray(row.events) ? row.events : [],
    isActive: row.is_active,
    createdAt: row.created_at,
  }));

  return (
    <>
      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{copy.lead}</p>
      </header>

      <WebhooksClient initial={list} copy={copy} />
    </>
  );
}
