import type { Metadata } from 'next';

import { getDb } from '@seoart/db';
import { getDictionary, getLocale } from '@/lib/i18n';
import { getAllArticlesCopy } from '@/lib/article-list-copy';
import { requireActor } from '@/lib/session';

import { AllArticlesClient } from './all-articles-client';

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  const locale = await getLocale();
  return { title: `${getAllArticlesCopy(locale).heading} · ${dictionary.product.name}` };
}

// Список зависит от cookie и от состояния БД: страница за каждый запрос.
export const instant = false;

/**
 * Кабинет: All Articles — все статьи всех проектов аккаунта на одной странице.
 *
 * Страница серверная: проверяет сессию, берёт локаль и список проектов для
 * фильтров. Поиск, фильтры, пагинация, создание «+ Empty article» и удаление
 * ручных статей — в `AllArticlesClient`, который ходит только в
 * `/api/all-articles*`.
 */
export default async function AllArticlesPage() {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getAllArticlesCopy(locale);

  const projects: Array<{ id: string; name: string; url: string }> = await getDb().$client`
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

      <AllArticlesClient copy={copy} projects={projects} />
    </>
  );
}
