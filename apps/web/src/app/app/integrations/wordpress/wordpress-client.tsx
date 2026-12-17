'use client';

import { useState } from 'react';

import type { CmsCopy } from '@/lib/cms-copy';

interface ArticleOption {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
}

interface CredentialOption {
  readonly id: string;
  readonly name: string;
}

interface Props {
  readonly articles: ArticleOption[];
  readonly credentials: CredentialOption[];
  readonly copy: CmsCopy;
}

interface PublishSuccess {
  readonly ok: true;
  readonly remoteId: number;
  readonly link: string;
}

interface PublishError {
  readonly ok: false;
  readonly code: string;
}

type PublishState = PublishSuccess | PublishError | null;

function errorText(code: string, copy: CmsCopy): string {
  const key = code as keyof CmsCopy['errors'];
  if (key in copy.errors) {
    return copy.errors[key];
  }
  return copy.errors.other;
}

export function WordPressClient({ articles, credentials, copy }: Props) {
  const [articleId, setArticleId] = useState('');
  const [credentialId, setCredentialId] = useState('');
  const [siteUrl, setSiteUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PublishState>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (articleId === '' || credentialId === '' || siteUrl.trim() === '') {
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch('/api/integrations/wordpress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          articleId,
          credentialId,
          siteUrl: siteUrl.trim(),
        }),
      });
      const data: {
        ok?: boolean;
        remoteId?: number;
        link?: string;
        error?: string;
      } = await res.json().catch(() => ({}));

      if (res.ok && data.ok === true) {
        setResult({
          ok: true,
          remoteId: data.remoteId ?? 0,
          link: data.link ?? '',
        });
        setSiteUrl('');
        return;
      }

      setResult({ ok: false, code: data.error ?? 'other' });
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = articleId !== '' && credentialId !== '' && siteUrl.trim() !== '';

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5">
      <div className="space-y-4">
        {/* Статья */}
        <label className="block space-y-1 text-item-body text-secondary">
          <span className="text-item-title">{copy.articleLabel}</span>
          <select
            name="articleId"
            value={articleId}
            onChange={(e) => setArticleId(e.target.value)}
            disabled={busy}
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            <option value="">{copy.articlePlaceholder}</option>
            {articles.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title} ({a.slug})
              </option>
            ))}
          </select>
          {articles.length === 0 ? (
            <p className="text-caption text-warning">{copy.errors.notFound}</p>
          ) : null}
        </label>

        {/* Credential */}
        <label className="block space-y-1 text-item-body text-secondary">
          <span className="text-item-title">{copy.credentialLabel}</span>
          <select
            name="credentialId"
            value={credentialId}
            onChange={(e) => setCredentialId(e.target.value)}
            disabled={busy}
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            <option value="">{copy.credentialPlaceholder}</option>
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {credentials.length === 0 ? (
            <p className="text-caption text-warning">
              {copy.errors.badProvider}{' '}
              <a href="/app/credentials" className="underline">
                /app/credentials
              </a>
            </p>
          ) : null}
        </label>

        {/* Site URL */}
        <label className="block space-y-1 text-item-body text-secondary">
          <span className="text-item-title">{copy.siteUrlLabel}</span>
          <input
            type="url"
            name="siteUrl"
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
            disabled={busy}
            placeholder="https://yourblog.com"
            required
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          />
        </label>
      </div>

      {/* Result */}
      {result !== null && result.ok ? (
        <div role="status" className="rounded-card border border-success-border bg-success-bg p-4 space-y-1">
          <p className="text-item-body text-success">{copy.successTitle}</p>
          {result.link !== '' ? (
            <a
              href={result.link}
              target="_blank"
              rel="noopener noreferrer"
              className="text-item-body text-success underline"
            >
              {copy.successLinkLabel}
            </a>
          ) : null}
        </div>
      ) : null}

      {result !== null && !result.ok ? (
        <div
          role="alert"
          className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger"
        >
          {errorText(result.code, copy)}
        </div>
      ) : null}

      <div>
        <button
          type="submit"
          disabled={busy || !canSubmit}
          className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
        >
          {busy ? copy.publishingCta : copy.publishCta}
        </button>
      </div>
    </form>
  );
}
