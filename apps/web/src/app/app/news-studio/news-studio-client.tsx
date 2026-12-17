'use client';

import { useState } from 'react';

import type { NewsStudioCopy } from '@/lib/news-copy';

interface NewsArticleItem {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly status: string;
  readonly createdAt: string;
}

interface ProjectItem {
  readonly id: string;
  readonly name: string;
}

interface QueuedResult {
  readonly id: string;
  readonly title: string;
  readonly storyUrl: string;
}

interface Props {
  readonly initial: NewsArticleItem[];
  readonly projects: ProjectItem[];
  readonly copy: NewsStudioCopy;
}

export function NewsStudioClient({ initial, projects, copy }: Props) {
  const [articles] = useState<NewsArticleItem[]>(initial);
  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState<QueuedResult | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setQueued(null);
    if (projectId === '') {
      setError(copy.errors.project);
      setBusy(false);
      return;
    }
    try {
      const res = await fetch('/api/news', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          query: query.trim() === '' ? undefined : query.trim(),
        }),
      });
      const data: { id?: string; title?: string; storyUrl?: string; error?: string } =
        await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(errorTextFor(data.error ?? 'invalid_body', copy));
        return;
      }
      if (data.id !== undefined && data.title !== undefined && data.storyUrl !== undefined) {
        setQueued({ id: data.id, title: data.title, storyUrl: data.storyUrl });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 rounded-card border border-subtle bg-surface p-5">
        <label className="block space-y-1 text-item-body text-secondary">
          <span className="font-medium text-primary">{copy.projectLabel}</span>
          <select
            name="projectId"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            required
            className="mt-1 block h-10 w-full rounded-card border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>

        <label className="block space-y-1 text-item-body text-secondary">
          <span className="font-medium text-primary">{copy.queryLabel}</span>
          <input
            type="text"
            name="query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={copy.queryPlaceholder}
            maxLength={500}
            className="mt-1 block h-10 w-full rounded-card border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        {error !== null ? (
          <div role="alert" className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger">
            {error}
          </div>
        ) : null}

        {queued !== null ? (
          <div className="rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success space-y-1">
            <p>
              {copy.queuedTitle}{' '}
              <span className="font-medium">{queued.title}</span>
            </p>
            <a className="break-all text-success underline" href={queued.storyUrl} target="_blank" rel="noreferrer">
              {queued.storyUrl}
            </a>
            <p className="text-success">{copy.queuedHint}</p>
          </div>
        ) : null}

        <div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            {busy ? copy.findingCta : copy.findCta}
          </button>
        </div>
      </form>

      <section className="space-y-3">
        <h2 className="text-lede font-semibold text-primary">{copy.newsListTitle}</h2>

        {articles.length === 0 ? (
          <p className="text-item-body text-tertiary">{copy.newsEmpty}</p>
        ) : (
          <ul className="space-y-2">
            {articles.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 rounded-card border border-subtle bg-surface p-4">
                <div className="min-w-0 space-y-1">
                  <p className="break-words text-item-body font-medium text-primary">{a.title}</p>
                  <p className="text-meta text-tertiary">
                    <span className="rounded-card bg-surface-sunken px-1.5 py-0.5 text-secondary">{a.status}</span>
                    {' · '}
                    <time dateTime={a.createdAt}>{a.createdAt}</time>
                  </p>
                </div>
                <a
                  className="inline-flex shrink-0 min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
                  href={`/app/articles/${a.id}`}
                >
                  {copy.editorLink}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Код ошибки API → текст из словаря. */
function errorTextFor(code: string, copy: NewsStudioCopy): string {
  if (code in copy.errors) {
    return copy.errors[code as keyof NewsStudioCopy['errors']];
  }
  return copy.errorBanner;
}
