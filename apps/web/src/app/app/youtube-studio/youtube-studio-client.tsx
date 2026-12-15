'use client';

import { useState } from 'react';

import type { YoutubeCopy } from '@/lib/youtube-copy';

interface HeadlineItem {
  readonly id: string;
  readonly projectId: string;
  readonly articleId: string | null;
  readonly title: string;
  readonly angle: string | null;
  readonly source: string;
  readonly scheduledFor: string | null;
  readonly status: string;
  readonly createdAt: string;
}

interface ProjectItem {
  readonly id: string;
  readonly name: string;
}

interface PreparedResult {
  readonly id: string;
  readonly title: string;
  readonly hasTranscript: boolean;
}

interface Props {
  readonly initial: HeadlineItem[];
  readonly projects: ProjectItem[];
  readonly copy: YoutubeCopy;
}

export function YoutubeStudioClient({ initial, projects, copy }: Props) {
  const [headlines, setHeadlines] = useState<HeadlineItem[]>(initial);
  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PreparedResult | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (projectId === '') {
      setError(copy.errors.project);
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/youtube/prepare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, videoUrl: url.trim() }),
      });
      const data: { id?: string; title?: string; hasTranscript?: boolean; error?: string } =
        await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(errorTextFor(data.error ?? 'video_url', copy));
        return;
      }
      if (data.id !== undefined && data.title !== undefined && data.hasTranscript !== undefined) {
        setResult({ id: data.id, title: data.title, hasTranscript: data.hasTranscript });
        // Свежий headline с source='api' — наверх списка.
        setHeadlines((current) => [
          {
            id: data.id!,
            projectId,
            articleId: null,
            title: data.title!,
            angle: null,
            source: 'api',
            scheduledFor: new Date().toISOString(),
            status: 'planned',
            createdAt: new Date().toISOString(),
          },
          ...current,
        ]);
        setUrl('');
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
            name="project"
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
          <span className="font-medium text-primary">{copy.urlLabel}</span>
          <input
            name="url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={copy.urlPlaceholder}
            className="mt-1 block h-10 w-full rounded-card border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        {error !== null ? (
          <div role="alert" className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger">
            {error}
          </div>
        ) : null}

        {result !== null ? (
          <div className="space-y-1 rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success">
            <p>
              {copy.successTitle}
              <span className="font-medium">{result.title}</span>
            </p>
            <p className="text-success">
              {result.hasTranscript ? copy.subtitlesYes : copy.subtitlesNo}
            </p>
          </div>
        ) : null}

        <button
          type="submit"
          disabled={busy || url.trim() === ''}
          className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
        >
          {busy ? copy.queueingCta : copy.queueCta}
        </button>
      </form>

      <section className="space-y-3">
        <h2 className="text-lede font-semibold text-primary">{copy.recentTitle}</h2>
        {headlines.length === 0 ? (
          <p className="text-item-body text-tertiary">{copy.emptyList}</p>
        ) : (
          <ul className="space-y-2">
            {headlines.map((h) => (
              <li key={h.id} className="rounded-card border border-subtle bg-surface p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-item-body font-medium text-primary">{h.title}</span>
                  <span className="shrink-0 rounded-card bg-surface-sunken px-2 py-0.5 text-meta text-secondary">
                    {copy.sourceApi}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function errorTextFor(code: string, copy: YoutubeCopy): string {
  return copy.errors[code as keyof YoutubeCopy['errors']] ?? copy.errors.video_url;
}
