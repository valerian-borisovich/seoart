import type { Metadata } from 'next';
import Link from 'next/link';

import { getDb } from '@seoart/db';
import { getDictionary } from '@/lib/i18n';
import { requireActor } from '@/lib/session';
import { formatDate } from '@/lib/project-view';
import { KeysForm } from './keys-form';

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return { title: `${dictionary.auth.keys.heading} · ${dictionary.product.name}` };
}

// Данные зависят от cookie: страница за каждый запрос.
export const instant = false;

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/**
 * Страница настроек: список ключей API, форма создания, отзыв.
 *
 * Полный ключ показывается один раз — в клиентской форме после POST.
 * В списке только `prefix` (первые 12 символов).
 *
 * Отзыв идёт обычной HTML-формой на `/api/keys/[id]`: роут отвечает редиректом
 * 303 со флагом (`?revoked=1`, `?error=key_not_found`), а флаг здесь
 * превращается в баннер. JSON в ответ на форму браузер показал бы вместо
 * страницы.
 */
export default async function SettingsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requireActor();
  const dictionary = await getDictionary();
  const copy = dictionary.auth.keys;

  const query = await searchParams;
  const first = (key: string): string | undefined => {
    const value = query[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const errorFlag = first('error');
  const banner =
    errorFlag === 'key_not_found'
      ? { tone: 'warn' as const, text: copy.revokeNotFoundBanner }
      : first('revoked') === '1'
        ? { tone: 'ok' as const, text: copy.revokedBanner }
        : null;

  const rows: KeyRow[] = await getDb().$client`
    SELECT id, name, prefix, last_used_at, revoked_at
    FROM api_keys
    WHERE account_id = ${actor.account.id}
    ORDER BY created_at DESC
  `;

  return (
    <>
      <div>
        <Link href="/app" className="text-control text-secondary underline hover:text-primary">
          {dictionary.auth.project.back}
        </Link>
      </div>

      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{copy.lead}</p>
      </header>

      {banner !== null ? (
        <div
          role="status"
          className={
            banner.tone === 'ok'
              ? 'rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success'
              : 'rounded-card border border-warning-border bg-warning-bg p-4 text-item-body text-warning'
          }
        >
          {banner.text}
        </div>
      ) : null}

      <section className="space-y-4">
        <h2 className="text-item-title">{copy.createHeading}</h2>
        <KeysForm
          heading={copy.createHeading}
          lead={copy.createLead}
          nameLabel={copy.createNameLabel}
          nameHint={copy.createNameHint}
          submitLabel={copy.createSubmit}
          created={{
            heading: copy.createdHeading,
            lead: copy.createdLead,
            warning: copy.createdWarning,
            copyHint: copy.copyHint,
            hideCta: copy.hideCta,
          }}
          check={{
            button: copy.checkButton,
            busy: copy.checkBusy,
            okPrefix: copy.checkOkPrefix,
            badPrefix: copy.checkBadPrefix,
          }}
        />
      </section>

      <section className="space-y-4">
        <h2 className="text-item-title">{copy.nameLabel}</h2>
        {rows.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
            {copy.empty}
          </p>
        ) : (
          <ul className="divide-y divide-subtle rounded-card border border-subtle bg-surface">
            {rows.map((row) => {
              const revoked = row.revoked_at !== null;
              return (
                <li
                  key={row.id}
                  className="grid gap-2 px-4 py-3 hover:bg-surface-hover sm:grid-cols-[1fr_auto_auto_auto_auto] sm:items-baseline"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-medium text-primary">{row.name}</p>
                    <p className="truncate font-mono text-meta text-tertiary">{row.prefix}…</p>
                  </div>
                  <span className="text-caption text-tertiary">
                    <span className="sr-only">{copy.lastUsedLabel}: </span>
                    {row.last_used_at === null ? copy.neverUsed : formatDate(row.last_used_at)}
                  </span>
                  <span
                    className={
                      revoked
                        ? 'text-caption text-danger'
                        : 'text-caption text-success'
                    }
                  >
                    <span className="sr-only">{copy.statusLabel}: </span>
                    {revoked ? copy.status.revoked : copy.status.active}
                  </span>
                  {!revoked ? (
                    <form method="post" action={`/api/keys/${row.id}`}>
                      {/* DELETE нельзя отправить из HTML-формы; используем POST
                          как прокси и обрабатываем в роуте. */}
                      <input type="hidden" name="_method" value="DELETE" />
                      <button
                        type="submit"
                        className="inline-flex min-h-11 items-center justify-center rounded-card bg-danger px-4 text-control text-accent-contrast hover:bg-danger-hover focus-visible:outline-accent"
                      >
                        {copy.revokeCta}
                      </button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
