import type { Metadata } from 'next';

import { getDb } from '@seoart/db';
import { getDictionary, getLocale } from '@/lib/i18n';

import { getLinkHubCopy } from '@/lib/linkhub-copy';
import { requireActor } from '@/lib/session';
import { LinkHubClient } from './linkhub-client';

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return { title: `Link Hub · ${dictionary.product.name}` };
}

export const instant = false;

/**
 * Кабинет: Link Hub — страницы сайта для внутренних и внешних ссылок.
 *
 * Страница серверная: берёт актора, локаль и список проектов. Всё остальное
 * (выбор проекта, импорт, таблица с переключателями, форма, удаление) — в
 * `LinkHubClient`, который ходит только в `/api/linkhub*`.
 */
export default async function LinkHubPage() {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getLinkHubCopy(locale);

  const rows: Array<{ id: string; name: string; url: string }> = await getDb().$client`
    SELECT id, name, url
    FROM projects
    WHERE account_id = ${actor.account.id}
    ORDER BY created_at DESC
  `;

  return (
    <>
      <section className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{copy.lead}</p>
      </section>

      <LinkHubClient locale={locale} copy={copy} projects={rows} />
    </>
  );
}
