'use client';

/**
 * Интерактив `/app/referral`: копирование кода и ссылки + список приглашённых.
 *
 * Данные приносит страница (`page.tsx`), здесь они только показываются:
 * начисления считает `registerAccount` в `@seobot/auth`, и клиенту нечем тут
 * командовать. Кнопки не отключаются, а дают видимый ответ: Clipboard API
 * может быть недоступен (не https, старый браузер, фокус на другой вкладке),
 * и тогда в дело идёт резервный путь — выделение текста и `execCommand`.
 */

import { useRef, useState } from 'react';

import type { Dictionary } from '@/lib/i18n';

type AppCopy = Dictionary['referral']['app'];
type Stat = { readonly label: string; readonly value: string };
type InviteRow = { readonly email: string; readonly registeredAt: string };
type Field = 'code' | 'link';

interface Props {
  readonly code: string;
  readonly link: string;
  readonly stats: readonly Stat[];
  readonly invited: readonly InviteRow[];
  readonly copy: AppCopy;
}

export function ReferralClient({ code, link, stats, invited, copy }: Props) {
  const [copied, setCopied] = useState<Field | null>(null);
  const [failed, setFailed] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const linkRef = useRef<HTMLInputElement>(null);

  /** Копируем код или ссылку: Clipboard API, а если его нет — выделение. */
  async function copyValue(field: Field): Promise<void> {
    const value = field === 'code' ? code : link;
    setCopied(null);
    setFailed(false);

    try {
      await navigator.clipboard.writeText(value);
      setCopied(field);
      return;
    } catch {
      // Clipboard API живёт только в безопасном контексте — пробуем резервный путь.
    }

    const input = field === 'code' ? codeRef.current : linkRef.current;
    if (input === null) {
      setFailed(true);
      return;
    }

    input.select();
    const copiedByCommand = document.execCommand('copy');
    setCopied(copiedByCommand ? field : null);
    setFailed(!copiedByCommand);
  }

  const statusText = failed ? copy.copyFailedText : copied === null ? '' : copy.copiedText;

  return (
    <div className="space-y-8">
      <section className="space-y-5 rounded-card border border-subtle p-6">
        <h2 className="text-subhead">{copy.codeHeading}</h2>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor="referral-own-code">
            {copy.codeHeading}
          </label>
          <input
            id="referral-own-code"
            ref={codeRef}
            type="text"
            readOnly
            value={code}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-field border border-field bg-surface px-3 py-2 font-mono text-lede tracking-widest text-primary"
          />
          <button
            type="button"
            onClick={() => {
              void copyValue('code');
            }}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
          >
            {copy.copyCodeCta}
          </button>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor="referral-own-link">
            {copy.linkHeading}
          </label>
          <input
            id="referral-own-link"
            ref={linkRef}
            type="text"
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-field border border-field bg-surface px-3 py-2 text-item-body text-secondary"
          />
          <button
            type="button"
            onClick={() => {
              void copyValue('link');
            }}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent"
          >
            {copy.copyLinkCta}
          </button>
        </div>

        {/* Живой регион: сообщение о копировании появляется без перезагрузки,
            и скринридер его успевает прочитать. */}
        <p role="status" aria-live="polite" className="min-h-5 text-item-body text-tertiary">
          {statusText}
        </p>
      </section>

      <section className="grid gap-4 sm:grid-cols-3" aria-label={copy.balanceHeading}>
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-card border border-subtle p-5">
            <p className="text-title text-primary">{stat.value}</p>
            <p className="mt-1 text-item-body text-tertiary">{stat.label}</p>
          </div>
        ))}
      </section>

      <section className="space-y-4">
        <h2 className="text-subhead">{copy.listHeading}</h2>

        {invited.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong px-5 py-8 text-center text-item-body text-tertiary">
            {copy.listEmpty}
          </p>
        ) : (
          <div className="overflow-hidden rounded-card border border-subtle">
            <table className="w-full text-left text-item-body">
              <thead className="bg-surface-hover text-tertiary">
                <tr>
                  <th className="px-5 py-3 text-left text-item-body text-secondary" scope="col">
                    {copy.columnEmail}
                  </th>
                  <th className="px-5 py-3 text-left text-item-body text-secondary" scope="col">
                    {copy.columnDate}
                  </th>
                </tr>
              </thead>
              <tbody>
                {invited.map((row) => (
                  <tr key={row.email} className="border-t border-subtle">
                    <td className="px-5 py-3 text-primary">{row.email}</td>
                    <td className="px-5 py-3 text-tertiary">{row.registeredAt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
