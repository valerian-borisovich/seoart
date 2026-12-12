import type { Metadata } from 'next';
import Link from 'next/link';

import { getDb } from '@seoart/db';
import { getDictionary } from '@/lib/i18n';
import { requireActor } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return { title: `${dictionary.auth.app.heading} · ${dictionary.product.name}` };
}

// Кабинет живёт на каждый запрос: контент зависит от cookie, заготавливать на
// сборке нечего.
export const instant = false;

/**
 * Кабинет клиента: приветствие, счётчики аккаунта и список сайтов.
 * Страница закрывает две проверки: путь внутрь — только по живой сессии
 * (`requireActor`), и список читается из БД в рамках аккаунта.
 */
export default async function AppPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requireActor();
  const dictionary = await getDictionary();
  const copy = dictionary.auth.projects;

  // «Generate now» на чужом/несуществующем проекте ведёт сюда с
  // ?error=project_not_found — показываем тот же баннер, что и страница проекта.
  const query = await searchParams;
  const error = Array.isArray(query.error) ? query.error[0] : query.error;
  const projectNotFound = error === 'project_not_found';

  const rows: Array<{ id: string; name: string; url: string; status: string }> = await getDb().$client`
    SELECT id, name, url, status
    FROM projects
    WHERE account_id = ${actor.account.id}
    ORDER BY created_at DESC
  `;

  return (
    <>
      {projectNotFound ? (
        <div
          role="status"
          className="rounded-card border border-warning-border bg-warning-bg p-4"
        >
          <p className="text-item-body text-warning">{dictionary.auth.project.banners.projectNotFound}</p>
        </div>
      ) : null}

      <section className="space-y-3">
        <h1 className="text-title">{dictionary.auth.app.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{dictionary.auth.app.lead}</p>
      </section>

      <dl className="grid gap-6 rounded-card border border-subtle bg-surface p-6 sm:grid-cols-2">
        <div className="space-y-1">
          <dt className="text-caption text-tertiary">{dictionary.auth.app.emailLabel}</dt>
          <dd className="font-medium text-primary">{actor.user.email}</dd>
        </div>
        <div className="space-y-1">
          <dt className="text-caption text-tertiary">{dictionary.auth.app.accountLabel}</dt>
          <dd className="font-medium text-primary">{actor.account.name}</dd>
        </div>
        <div className="space-y-1">
          <dt className="text-caption text-tertiary">{dictionary.auth.app.creditsLabel}</dt>
          <dd className="font-medium text-primary">{actor.account.credits}</dd>
        </div>
        <div className="space-y-1">
          <dt className="text-caption text-tertiary">{dictionary.auth.app.roleLabel}</dt>
          <dd className="font-medium text-primary">{actor.user.role}</dd>
        </div>
      </dl>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-item-title">{copy.heading}</h2>
          <Link
            href="/app/projects/new"
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent"
          >
            {copy.addCta}
          </Link>
        </div>

        {rows.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">{copy.empty}</p>
        ) : (
          <ul className="divide-y divide-subtle rounded-card border border-subtle bg-surface">
            {rows.map((row) => {
              const statusKey = row.status in copy.status ? (row.status as keyof typeof copy.status) : 'new';
              return (
                <li
                  key={row.id}
                  className="grid gap-2 px-4 py-3 hover:bg-surface-hover sm:grid-cols-[1fr_auto] sm:items-baseline"
                >
                  <div className="min-w-0 space-y-1">
                    <Link
                      href={`/app/projects/${row.id}`}
                      className="truncate font-medium text-primary underline hover:text-secondary"
                    >
                      {row.name}
                    </Link>
                    <p className="truncate text-caption text-tertiary">{row.url}</p>
                  </div>
                  <span className="text-caption text-tertiary">
                    <span className="sr-only">{copy.statusLabel}: </span>
                    {copy.status[statusKey]}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-4">
        <Link href="/app/settings" className="text-control text-secondary underline hover:text-primary">
          {dictionary.auth.keys.heading}
        </Link>

        <Link href="/app/usage" className="text-control text-secondary underline hover:text-primary">
          {dictionary.auth.app.statisticsLabel}
        </Link>

        {actor.user.role === 'admin' ? (
          <Link href="/admin" className="text-control text-secondary underline hover:text-primary">
            {dictionary.auth.app.adminLabel}
          </Link>
        ) : null}
      </div>
    </>
  );
}
