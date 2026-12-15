'use client';

/**
 * Интерактив `/referral`: сборка пригласительной ссылки, её копирование и
 * проверка формата кода.
 *
 * Запросов на сервер нет намеренно: страница собирает `…/register?ref=<код>`
 * из того, что набрал человек, и этого довольно — настоящий код аккаунта и
 * его состояние живут в кабинете (`/app/referral`), а начисления считает
 * `registerAccount` в `@seoart/auth`. Здесь только буфер обмена и формат.
 *
 * Кнопки не отключаются, когда код не подошёл: нажатие должно давать видимый
 * ответ («сначала введите код», «не похоже на код»), а не молча не работать.
 */

import Link from 'next/link';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';

import type { Dictionary } from '@/lib/i18n';

/**
 * Формат кода: 4–32 символа, латиница, цифры, дефис и подчёркивание. Тот же
 * набор, что переживает URL без экранирования, — ссылка остаётся читаемой.
 */
const CODE_RE = /^[A-Za-z0-9_-]{4,32}$/;

/** Подходит ли строка под код? Пустая и «с пробелами внутри» — нет. */
function isCode(raw: string): boolean {
  return CODE_RE.test(raw.trim());
}

type CopyState = 'idle' | 'copied' | 'invalid' | 'failed';
type CheckState = 'idle' | 'ok' | 'bad';

interface InvitePanelProps {
  /** `APP_URL/register?ref=` — основу приносит страница, код добавляем здесь. */
  readonly registerUrlPrefix: string;
  /** Код из `?ref=`: пришли по чужой ссылке — поле уже заполнено. */
  readonly initialCode: string;
  readonly copy: Dictionary['referral'];
}

export function InvitePanel({ registerUrlPrefix, initialCode, copy }: InvitePanelProps) {
  const [code, setCode] = useState(initialCode);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [friendCode, setFriendCode] = useState('');
  const [checkState, setCheckState] = useState<CheckState>('idle');
  const linkRef = useRef<HTMLInputElement>(null);

  const trimmed = code.trim();
  const codeOk = isCode(trimmed);
  const link = `${registerUrlPrefix}${encodeURIComponent(trimmed)}`;
  const friendTrimmed = friendCode.trim();
  const checkedCodeOk = checkState === 'ok' && isCode(friendTrimmed);

  /** Копируем ссылку: Clipboard API, а если браузер его не дал — резервный путь. */
  async function copyLink(): Promise<void> {
    if (!codeOk) {
      setCopyState('invalid');
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      setCopyState('copied');
      return;
    } catch {
      // Не https, фокус на другой вкладке, старый браузер: writeText недоступен.
    }
    const field = linkRef.current;
    if (field === null) {
      setCopyState('failed');
      return;
    }
    field.select();
    setCopyState(document.execCommand('copy') ? 'copied' : 'failed');
  }

  function checkFriendCode(): void {
    setCheckState(isCode(friendTrimmed) ? 'ok' : 'bad');
  }

  const copyStatusText =
    copyState === 'copied'
      ? copy.copiedText
      : copyState === 'invalid'
        ? copy.copyInvalidText
        : copyState === 'failed'
          ? copy.copyFailedText
          : '';
  const copyStatusClass =
    copyState === 'copied' ? 'text-success' : copyState === 'idle' ? 'text-tertiary' : 'text-danger';

  const checkStatusText =
    checkState === 'ok' ? copy.checkOkText : checkState === 'bad' ? copy.checkBadText : '';
  const checkStatusClass = checkState === 'ok' ? 'text-success' : checkState === 'bad' ? 'text-danger' : 'text-tertiary';

  return (
    <>
      <section
        className="space-y-5 rounded-card border border-subtle p-6"
        aria-labelledby="referral-share"
      >
        <h2 id="referral-share" className="text-item-title">
          {copy.shareHeading}
        </h2>
        <p className="max-w-2xl text-item-body text-secondary">{copy.shareText}</p>

        <div className="space-y-2">
          <label htmlFor="referral-code" className="block text-caption text-secondary">
            {copy.codeLabel}
          </label>
          <input
            name="code"
            id="referral-code"
            type="text"
            value={code}
            placeholder={copy.codePlaceholder}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="referral-code-hint referral-code-format referral-copy-status"
            aria-invalid={code.trim() !== '' && !codeOk}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setCode(event.currentTarget.value);
              setCopyState('idle');
            }}
            className={
              code.trim() !== '' && !codeOk
                ? 'h-10 w-full rounded-field border border-danger bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2'
                : 'h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2'
            }
          />
          <p id="referral-code-hint" className="text-caption text-secondary">
            {copy.codeHint}
          </p>
          <p id="referral-code-format" className="text-caption text-secondary">
            {copy.codeFormat}
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="sr-only" htmlFor="referral-link">
            {copy.linkLabel}
          </label>
          <input
            name="referral_link"
            id="referral-link"
            ref={linkRef}
            type="text"
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
            className="h-10 w-full rounded-field border border-subtle bg-surface-sunken px-3 text-control text-primary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
          <button
            type="button"
            onClick={() => {
              void copyLink();
            }}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent"
          >
            {copy.copyCta}
          </button>
        </div>

        {/* Живой регион: сообщение о копировании появляется и без перезагрузки,
            и скринридер его успевает прочитать. */}
        <p
          id="referral-copy-status"
          role="status"
          aria-live="polite"
          className={`min-h-5 text-item-body ${copyStatusClass}`}
        >
          {copyStatusText}
        </p>
      </section>

      <section
        className="space-y-5 rounded-card border border-subtle p-6"
        aria-labelledby="referral-check"
      >
        <h2 id="referral-check" className="text-item-title">
          {copy.checkHeading}
        </h2>
        <p className="max-w-2xl text-item-body text-secondary">{copy.checkText}</p>

        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-center"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            checkFriendCode();
          }}
        >
          <label className="sr-only" htmlFor="referral-friend-code">
            {copy.checkLabel}
          </label>
          <input
            name="friend_code"
            id="referral-friend-code"
            type="text"
            value={friendCode}
            placeholder={copy.codePlaceholder}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="referral-check-status"
            aria-invalid={checkState === 'bad'}
            onChange={(event: ChangeEvent<HTMLInputElement>) => {
              setFriendCode(event.currentTarget.value);
              setCheckState('idle');
            }}
            className={
              checkState === 'bad'
                ? 'h-10 w-full rounded-field border border-danger bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2'
                : 'h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2'
            }
          />
          <button
            type="submit"
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
          >
            {copy.checkCta}
          </button>
        </form>

        <p
          id="referral-check-status"
          role="status"
          aria-live="polite"
          className={`min-h-5 text-item-body ${checkStatusClass}`}
        >
          {checkStatusText}
        </p>

        {checkedCodeOk ? (
          <Link
            href={`/register?ref=${encodeURIComponent(friendTrimmed)}`}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent"
          >
            {copy.registerCta}
          </Link>
        ) : null}
      </section>
    </>
  );
}
