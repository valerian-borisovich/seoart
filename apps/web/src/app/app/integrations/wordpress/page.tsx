import type { Metadata } from 'next';

import { getDb } from '@seoart/db';
import { getLocale } from '@/lib/i18n';
import { getCmsCopy } from '@/lib/cms-copy';
import { requireActor } from '@/lib/session';

import { WordPressClient } from './wordpress-client';

/** Статья для select: id, slug, title. */
interface ArticleOption {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

/** Credential для select: id, name. */
interface CredentialOption {
  readonly id: string;
  readonly name: string;
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  const copy = getCmsCopy(locale);
  return { title: copy.heading };
}

// Данные зависят от cookie и от состояния БД — страница за каждый запрос.
export const instant = false;

/**
 * /app/integrations/wordpress — публикация статьи в WordPress.
 *
 * Формы: статья, credential (wordpress), site URL. Кнопка Publish.
 * Результат: success (link) или error (копи из cms-copy).
 */
export default async function WordPressIntegrationsPage(): Promise<React.ReactNode> {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getCmsCopy(locale);
  const db = getDb();

  // Статьи аккаунта (имеют текущую версию).
  const articleRows: Array<{ id: string; slug: string; title: string }> =
    await db.$client`
      SELECT a.id, a.slug, a.title
      FROM articles a
      JOIN projects p ON p.id = a.project_id
      WHERE p.account_id = ${actor.account.id} AND a.current_version_id IS NOT NULL
      ORDER BY a.created_at DESC
      LIMIT 200
    `;
  const articles: ArticleOption[] = articleRows.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
  }));

  // Credentials с provider='wordpress' (только активные).
  const credRows: Array<{ id: string; name: string }> = await db.$client`
    SELECT id, name
    FROM credential_vault
    WHERE account_id = ${actor.account.id} AND provider = 'wordpress' AND revoked_at IS NULL
    ORDER BY created_at DESC
  `;
  const credentials: CredentialOption[] = credRows.map((row) => ({
    id: row.id,
    name: row.name,
  }));

  return (
    <>
      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{copy.lead}</p>
      </header>

      <WordPressClient articles={articles} credentials={credentials} copy={copy} />
    </>
  );
}
