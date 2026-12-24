'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState, type FormEvent, type MouseEvent } from 'react';

interface KeysFormProps {
  /** Текст для кнопки submit. */
  submitLabel: string;
  /** Подпись поля имени. */
  nameLabel: string;
  /** Подсказка под полем имени. */
  nameHint: string;
  /** Заголовок формы. */
  heading: string;
  /** Введение под заголовком. */
  lead: string;
  /** Кнопка проверки соединения: подписать/состояния. */
  check: {
    button: string;
    busy: string;
    okPrefix: string;
    badPrefix: string;
  };
  /**
   * Тексты состояния «ключ создан» — живут в модалке, не в inline-блоке.
   * createdHeading/createdLead/createdWarning/copyHint/hideCta.
   */
  created: {
    heading: string;
    lead: string;
    warning: string;
    copyHint: string;
    hideCta: string;
  };
}

/**
 * Клиентская форма создания ключа.
 *
 * После успешного POST полный ключ показывается во всплывающем окне (модалка)
 * один раз. Ключ не сохраняется в localStorage/cookie — только в состоянии
 * React. При возврате на страницу из router cache (Back, переходы) состояние
 * восстанавливается, поэтому полный ключ сбрасываем при монтировании.
 */
export function KeysForm({
  submitLabel,
  nameLabel,
  nameHint,
  heading,
  lead,
  check,
  created,
}: KeysFormProps) {
  const pathname = usePathname();

  const [name, setName] = useState('');
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Полный ключ живёт только в памяти React. Router cache восстанавливает
  // состояние компонента при возврате на страницу, поэтому при монтировании
  // сбрасываем его — пользователь «увидел» ключ в прошлом визите, а не в этом.
  useEffect(() => {
    setCreatedKey(null);
    setCheckResult(null);
    setName('');
  }, [pathname]);

  // Esc закрывает модалку.
  useEffect(() => {
    if (createdKey === null) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        handleHide();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createdKey]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);

    try {
      const response = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });

      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        setError(data.error ?? 'name');
        return;
      }

      const data = (await response.json()) as { key: string };
      setCreatedKey(data.key);
      setName('');
      setCheckResult(null);
    } catch {
      setError('name');
    } finally {
      setBusy(false);
    }
  }

  async function handleCheck() {
    if (createdKey === null) {
      return;
    }
    setCheckBusy(true);
    setCheckResult(null);
    try {
      // Ключ уходит только заголовком x-api-key — ни в теле, ни в URL.
      const response = await fetch('/api/keys/check', {
        method: 'POST',
        headers: { 'x-api-key': createdKey },
      });
      const data = (await response.json()) as {
        ok?: boolean;
        articles?: number;
        error?: string;
      };
      if (response.ok && data.ok === true) {
        setCheckResult({ ok: true, message: `${data.articles ?? 0}` });
      } else {
        setCheckResult({ ok: false, message: data.error ?? 'unknown' });
      }
    } catch {
      setCheckResult({ ok: false, message: 'network' });
    } finally {
      setCheckBusy(false);
    }
  }

  function handleHide() {
    setCreatedKey(null);
    setName('');
    setCheckResult(null);
  }

  function handleBackdropClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) {
      handleHide();
    }
  }

  return (
    <>
      <form onSubmit={handleSubmit} className="space-y-3">
        <h3 className="text-item-body font-semibold text-primary">{heading}</h3>
        <p className="text-item-body text-secondary">{lead}</p>
        <div className="space-y-1">
          <label htmlFor="key-name" className="text-control text-secondary">
            {nameLabel}
          </label>
          <input
            name="key_name"
            id="key-name"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={nameHint}
            className="h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
          <p className="text-meta text-tertiary">{nameHint}</p>
        </div>
        {error !== null ? (
          <p className="text-item-body text-danger" role="alert">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
        >
          {submitLabel}
        </button>
      </form>

      {createdKey !== null ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={created.heading}
          onClick={handleBackdropClick}
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-band/60 p-4 overscroll-contain"
        >
          <div className="w-full max-w-md space-y-4 rounded-card bg-surface p-6 shadow-overlay">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <h3 className="text-body font-semibold text-primary">
                  {created.heading}
                </h3>
                <p className="text-item-body text-secondary">{created.lead}</p>
              </div>
              <button
                type="button"
                onClick={handleHide}
                aria-label={created.hideCta}
                className="rounded-card p-1 text-tertiary hover:bg-surface-sunken hover:text-primary"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  fill="none"
                  viewBox="0 0 24 24"
                  strokeWidth={2}
                  stroke="currentColor"
                  className="h-5 w-5"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M6 18 18 6M6 6l12 12"
                  />
                </svg>
              </button>
            </div>

            <div className="space-y-2">
              <code className="block select-all break-all rounded-card bg-surface-sunken px-3 py-2 font-mono text-item-body text-primary">
                {createdKey}
              </code>
              <p className="text-meta text-tertiary">{created.copyHint}</p>
            </div>

            <p className="rounded-card border border-warning-border bg-warning-bg px-3 py-2 text-meta text-warning">
              {created.warning}
            </p>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={() => {
                  void handleCheck();
                }}
                disabled={checkBusy}
                className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
              >
                {checkBusy ? check.busy : check.button}
              </button>
              <button
                type="button"
                onClick={handleHide}
                className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
              >
                {created.hideCta}
              </button>
            </div>

            {checkResult !== null ? (
              <p
                role="status"
                className={
                  checkResult.ok
                    ? 'text-item-body text-success'
                    : 'text-item-body text-danger'
                }
              >
                {checkResult.ok
                  ? `${check.okPrefix} ${checkResult.message}`
                  : `${check.badPrefix} ${checkResult.message}`}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
