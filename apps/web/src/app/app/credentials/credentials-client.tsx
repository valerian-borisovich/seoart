'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';

import type { CredentialCopy } from '@/lib/credential-copy';

interface CredentialItem {
  readonly id: string;
  readonly provider: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

interface Props {
  readonly initial: CredentialItem[];
  readonly copy: CredentialCopy;
}

/**
 * Клиентская часть /app/credentials: форма добавления + список + отзыв.
 *
 * После успешного добавления форма сбрасывается; список перечитывается
 * с сервера. Отзыв — кнопка на строке; отозванные получают бейдж.
 * Сначала диалог подтверждения (`pendingRevokeId`), DELETE уходит только
 * после «Отозвать» в диалоге.
 */
export function CredentialsClient({ initial, copy }: Props) {
  const [credentials, setCredentials] = useState<CredentialItem[]>(initial);
  const [provider, setProvider] = useState('');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [scopes, setScopes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** id секрета, отзыв которого подтверждаем; null — диалог закрыт. */
  const [pendingRevokeId, setPendingRevokeId] = useState<string | null>(null);
  const cancelRevokeRef = useRef<HTMLButtonElement>(null);
  const confirmRevokeRef = useRef<HTMLButtonElement>(null);
  /** Панель диалога: внутри неё циклюем Tab (focus trap). */
  const dialogPanelRef = useRef<HTMLDivElement>(null);
  /** Кнопки «Отозвать» по id строки: на них возвращаем фокус после закрытия. */
  const revokeButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  /** Блок ошибки: на него переводим фокус при появлении сообщения. */
  const errorRef = useRef<HTMLDivElement>(null);

  const parseScopes = (raw: string): string[] =>
    raw
      .split(/[\n,]/)
      .map((item) => item.trim())
      .filter((item) => item !== '');

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/credentials', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: provider.trim(),
          name: name.trim(),
          secret,
          scopes: parseScopes(scopes),
        }),
      });
      const data: { error?: string } = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = data.error ?? 'provider';
        const text =
          code === 'unauthorized'
            ? copy.errors.unauthorized
            : code === 'notFound'
              ? copy.errors.notFound
              : code === 'alreadyRevoked'
                ? copy.errors.alreadyRevoked
                : code === 'provider'
                  ? copy.errors.provider
                  : code === 'name'
                    ? copy.errors.name
                    : copy.errors.secret;
        setError(text);
        return;
      }
      setProvider('');
      setName('');
      setSecret('');
      setScopes('');
      const list = await (await fetch('/api/credentials')).json();
      if (list?.credentials !== undefined) {
        setCredentials(list.credentials);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = useCallback(async (id: string) => {
    setError(null);
    const res = await fetch(`/api/credentials/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const data: { error?: string } = await res.json().catch(() => ({}));
      const code = data.error ?? 'notFound';
      setError(
        code === 'unauthorized'
          ? copy.errors.unauthorized
          : code === 'notFound'
            ? copy.errors.notFound
            : copy.errors.alreadyRevoked,
      );
      return;
    }
    // Обновляем локально: revokedAt = now, не ходим в список повторно.
    setCredentials((current) =>
      current.map((item) =>
        item.id === id ? { ...item, revokedAt: new Date().toISOString() } : item,
      ),
    );
  }, [copy]);

  /** Открыть диалог отзыва: сам запрос ещё не уходит. */
  function openRevokeDialog(id: string): void {
    setError(null);
    setPendingRevokeId(id);
  }

  /** Закрыть диалог и вернуть фокус на кнопку «Отозвать» этой же строки. */
  function closeRevokeDialog(): void {
    const id = pendingRevokeId;
    setPendingRevokeId(null);
    if (id === null) {
      return;
    }
    revokeButtonRefs.current.get(id)?.focus();
  }

  /** Подтверждение в диалоге: вот теперь вызываем существующий handleRevoke. */
  function confirmRevoke(): void {
    const id = pendingRevokeId;
    if (id === null) {
      return;
    }
    setPendingRevokeId(null);
    void handleRevoke(id);
  }

  // Ошибка формы: фокус на блоке role="alert".
  useEffect(() => {
    if (error !== null) {
      errorRef.current?.focus();
    }
  }, [error]);

  // Открытый диалог: фокус на «Отмена», Escape закрывает и возвращает фокус.
  useEffect(() => {
    if (pendingRevokeId === null) {
      return;
    }
    const openId = pendingRevokeId;
    cancelRevokeRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setPendingRevokeId(null);
        revokeButtonRefs.current.get(openId)?.focus();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      // Focus trap: Tab/Shift+Tab циклюют только внутри панели диалога.
      const panel = dialogPanelRef.current;
      if (panel === null) {
        return;
      }
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      const first = focusables[0];
      const last = focusables.at(-1);
      if (first === undefined || last === undefined) {
        return;
      }
      const active = document.activeElement;
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingRevokeId]);

  /** Клик по затемнению вне панели закрывает диалог, клик по панели — нет. */
  function handleRevokeBackdropClick(event: MouseEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget) {
      closeRevokeDialog();
    }
  }

  return (
    <div className="space-y-8">
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
        <h2 className="text-lede font-semibold text-primary">{copy.addTitle}</h2>

        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.providerLabel}</span>
          <input
            name="provider"
            type="text"
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            placeholder={copy.providerPlaceholder}
            required
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.nameLabel}</span>
          <input
            name="credential_name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={copy.namePlaceholder}
            required
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.secretLabel}</span>
          <input
            name="secret"
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={copy.secretPlaceholder}
            required
            autoComplete="new-password"
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.scopesLabel}</span>
          <p className="text-meta text-tertiary">{copy.scopesHint}</p>
          <input
            name="scopes"
            type="text"
            value={scopes}
            onChange={(e) => setScopes(e.target.value)}
            placeholder={copy.scopesPlaceholder}
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        {error !== null ? (
          <div
            role="alert"
            ref={errorRef}
            tabIndex={-1}
            className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger"
          >
            {error}
          </div>
        ) : null}

        <div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            {busy ? copy.addingCta : copy.addCta}
          </button>
        </div>
      </form>

      <section className="space-y-3">
        {credentials.length === 0 ? (
          <p className="text-item-body text-tertiary">{copy.emptyList}</p>
        ) : (
          <ul className="space-y-2">
            {credentials.map((item) => {
              const revoked = item.revokedAt !== null;
              return (
                <li
                  key={item.id}
                  className={`rounded-card border p-4 space-y-2 ${
                    revoked ? 'border-subtle bg-surface-hover' : 'border-subtle bg-surface'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-item-title font-medium text-primary">
                        {item.provider} · {item.name}
                      </p>
                      {item.scopes.length > 0 ? (
                        <p className="text-meta text-tertiary">{item.scopes.join(', ')}</p>
                      ) : null}
                      <p className="text-meta text-tertiary">
                        {new Date(item.createdAt).toISOString().slice(0, 19).replace('T', ' ')}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span
                        className={`rounded-card px-2 py-0.5 text-meta font-medium ${
                          revoked
                            ? 'bg-surface-sunken text-secondary'
                            : 'bg-success-bg text-success'
                        }`}
                      >
                        {revoked ? copy.revokedBadge : copy.activeBadge}
                      </span>
                      {!revoked ? (
                        <button
                          type="button"
                          ref={(node) => {
                            if (node === null) {
                              revokeButtonRefs.current.delete(item.id);
                              return;
                            }
                            revokeButtonRefs.current.set(item.id, node);
                          }}
                          onClick={() => openRevokeDialog(item.id)}
                          className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-danger hover:bg-danger-bg"
                        >
                          {copy.revokeCta}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {pendingRevokeId !== null ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={copy.revokeCta}
          aria-describedby="credential-revoke-confirm"
          onClick={handleRevokeBackdropClick}
          className="fixed inset-0 z-50 flex items-center justify-center bg-band/60 p-4 overscroll-contain"
        >
          <div
            ref={dialogPanelRef}
            className="w-full max-w-md space-y-4 rounded-card border border-subtle bg-surface p-6 shadow-overlay"
          >
            <p id="credential-revoke-confirm" className="text-item-body text-secondary">
              {copy.revokeConfirm}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                ref={confirmRevokeRef}
                onClick={confirmRevoke}
                className="inline-flex min-h-11 items-center justify-center rounded-card bg-danger px-4 text-control text-accent-contrast hover:bg-danger-hover focus-visible:outline-accent"
              >
                {copy.revokeCta}
              </button>
              <button
                type="button"
                ref={cancelRevokeRef}
                onClick={closeRevokeDialog}
                className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
              >
                {copy.cancelCta}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
