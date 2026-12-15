'use client';

import { useCallback, useEffect, useState } from 'react';

import { formatCount, linkHubErrorText, type LinkHubCopy } from '@/lib/linkhub-copy';
import type { LinkHubPage } from '@/lib/linkhub';

export interface ProjectOption {
  readonly id: string;
  readonly name: string;
  readonly url: string;
}

interface Props {
  readonly locale: 'en' | 'ru';
  readonly copy: LinkHubCopy;
  readonly projects: readonly ProjectOption[];
}

interface Notice {
  readonly tone: 'error' | 'info';
  readonly text: string;
}

/**
 * Клиентская часть /app/linkhub: выбор проекта, импорт из краула, таблица
 * страниц с переключателями Enabled / Dofollow / Key, форма добавления,
 * удаление.
 *
 * Всё через fetch: других зависимостей нет, и клиент не зависит от серверных
 * API Next.js. Сообщения показываем баннером над таблицей, а не alert'ом: их
 * видно на скриншоте, и ввод не блокируется. После каждого мутационного
 * запроса список перечитываем — порядок (ключевые первыми) считает сервер.
 */
export function LinkHubClient({ copy, projects }: Props) {
  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [pages, setPages] = useState<LinkHubPage[]>([]);
  const [crawlPages, setCrawlPages] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [isKey, setIsKey] = useState(false);
  const [dofollow, setDofollow] = useState(true);

  const load = useCallback(async (pid: string) => {
    const res = await fetch(`/api/linkhub?project=${encodeURIComponent(pid)}`, {
      cache: 'no-store',
    });
    if (!res.ok) {
      throw { status: res.status };
    }
    const data: { pages: LinkHubPage[]; crawlPages: number } = await res.json();
    setPages(data.pages);
    setCrawlPages(data.crawlPages);
  }, []);

  useEffect(() => {
    if (projectId === '') {
      setPages([]);
      setCrawlPages(0);
      return;
    }
    setNotice(null);
    void load(projectId).catch(() => {
      setNotice({ tone: 'error', text: copy.errors.unauthorized });
    });
  }, [projectId, load, copy]);

  /** Текст отказа API: код из ответа → строка словаря текущей локали. */
  const noticeFromResponse = async (res: Response): Promise<Notice> => {
    const data: { error?: string } = await res.json().catch(() => ({}));
    return { tone: 'error', text: linkHubErrorText(copy, data.error ?? 'notFound') };
  };

  const importFromCrawl = async () => {
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch('/api/linkhub/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ project: projectId }),
      });
      if (!res.ok) {
        setNotice(await noticeFromResponse(res));
        return;
      }
      const data: { found: number; imported: number } = await res.json();
      setNotice({
        tone: 'info',
        text: data.imported > 0 ? formatCount(copy.imported, data.imported) : copy.importedNothing,
      });
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  const addPage = async (event: React.FormEvent) => {
    event.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = { project: projectId, url, isKey, dofollow };
      if (title.trim() !== '') {
        body.title = title.trim();
      }
      if (description.trim() !== '') {
        body.description = description.trim();
      }
      const res = await fetch('/api/linkhub', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        setNotice(await noticeFromResponse(res));
        return;
      }
      setUrl('');
      setTitle('');
      setDescription('');
      setIsKey(false);
      setDofollow(true);
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  const patch = async (page: LinkHubPage, changes: Record<string, unknown>) => {
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/linkhub/${page.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(changes),
      });
      if (!res.ok) {
        setNotice(await noticeFromResponse(res));
        return;
      }
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (page: LinkHubPage) => {
    if (!window.confirm(copy.deleteConfirm)) {
      return;
    }
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/linkhub/${page.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) {
        setNotice(await noticeFromResponse(res));
        return;
      }
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  if (projects.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
        {copy.projectsEmpty}
      </p>
    );
  }

  const switchClass =
    'h-4 w-4 accent-primary disabled:opacity-50';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 max-w-full space-y-1 text-control text-secondary">
          <span>{copy.projectLabel}</span>
          <select
            name="project"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            className="mt-1 block h-10 w-full max-w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2 md:w-auto md:min-w-64"
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name} — {project.url}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={() => void importFromCrawl()}
          disabled={busy || crawlPages === 0}
          className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
        >
          {copy.importCta}
          {crawlPages > 0 ? ` (${crawlPages})` : ''}
        </button>
        <span className="pb-2 text-meta text-tertiary">{copy.importHint}</span>
      </div>

      {notice !== null ? (
        <div
          role="status"
          className={
            notice.tone === 'error'
              ? 'rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger'
              : 'rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success'
          }
        >
          {notice.text}
        </div>
      ) : null}

      <section className="space-y-4">
        <h2 className="text-item-title font-semibold tracking-tight">{copy.listHeading}</h2>
        {pages.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
            {copy.listEmpty}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-card border border-subtle">
            <table className="w-full border-collapse text-item-body">
              <thead className="bg-surface-sunken text-left text-secondary">
                <tr>
                  <th className="px-4 py-3 font-medium">{copy.columns.page}</th>
                  <th className="px-4 py-3 font-medium">{copy.columns.source}</th>
                  <th className="px-4 py-3 font-medium">{copy.columns.key}</th>
                  <th className="px-4 py-3 font-medium">{copy.columns.enabled}</th>
                  <th className="px-4 py-3 font-medium">{copy.columns.dofollow}</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {pages.map((page) => (
                  <tr key={page.id} className="align-top hover:bg-surface-hover">
                    <td className="max-w-md px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-primary">{page.path}</span>
                        {page.isKey ? (
                          <span className="rounded-card bg-accent-tint px-2 py-0.5 text-caption text-accent">
                            {copy.keyBadge}
                          </span>
                        ) : null}
                      </div>
                      {page.title !== null ? (
                        <p className="truncate text-secondary">{page.title}</p>
                      ) : null}
                      <p className="truncate text-meta text-tertiary">{page.url}</p>
                    </td>
                    <td className="px-4 py-3 text-secondary">{copy.sourceLabel[page.source]}</td>
                    <td className="px-4 py-3">
                      <label className="flex items-center gap-2 text-secondary">
                        <input
                          name="page_is_key"
                          type="checkbox"
                          className={switchClass}
                          checked={page.isKey}
                          disabled={busy}
                          onChange={() => void patch(page, { isKey: !page.isKey })}
                        />
                        <span className="text-caption">{page.isKey ? copy.toggleOn : copy.toggleOff}</span>
                      </label>
                    </td>
                    <td className="px-4 py-3">
                      <label className="flex items-center gap-2 text-secondary">
                        <input
                          name="page_enabled"
                          type="checkbox"
                          className={switchClass}
                          checked={page.enabled}
                          disabled={busy}
                          onChange={() => void patch(page, { enabled: !page.enabled })}
                        />
                        <span className="text-caption">
                          {page.enabled ? copy.statusEnabled : copy.statusDisabled}
                        </span>
                      </label>
                    </td>
                    <td className="px-4 py-3">
                      <label className="flex items-center gap-2 text-secondary">
                        <input
                          name="page_dofollow"
                          type="checkbox"
                          className={switchClass}
                          checked={page.dofollow}
                          disabled={busy}
                          onChange={() => void patch(page, { dofollow: !page.dofollow })}
                        />
                        <span className="text-caption">
                          {page.dofollow ? copy.statusDofollow : copy.statusNofollow}
                        </span>
                      </label>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void remove(page)}
                        disabled={busy}
                        className="inline-flex min-h-11 items-center justify-center rounded-card border border-danger-border bg-danger px-4 text-control text-accent-contrast hover:bg-danger-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                      >
                        {copy.deleteCta}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-item-title font-semibold tracking-tight">{copy.formHeading}</h2>
        <form
          onSubmit={(event) => void addPage(event)}
          className="space-y-4 rounded-card border border-subtle p-6"
        >
          <label className="block space-y-1 text-control text-secondary">
            <span>{copy.urlLabel} *</span>
            <input
              name="url"
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              maxLength={2048}
              required
              placeholder={copy.urlPlaceholder}
              className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>

          <label className="block space-y-1 text-control text-secondary">
            <span>{copy.titleLabel}</span>
            <input
              name="title"
              type="text"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={200}
              placeholder={copy.titlePlaceholder}
              className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>

          <label className="block space-y-1 text-control text-secondary">
            <span>{copy.descriptionLabel}</span>
            <textarea
              name="description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={500}
              rows={3}
              placeholder={copy.descriptionPlaceholder}
              className="mt-1 block min-h-10 w-full rounded-field border border-field bg-surface px-3 py-2 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>

          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-control text-secondary">
              <input
                name="is_key"
                type="checkbox"
                className={switchClass}
                checked={isKey}
                onChange={(event) => setIsKey(event.target.checked)}
              />
              {copy.isKeyFieldLabel}
            </label>
            <label className="flex items-center gap-2 text-control text-secondary">
              <input
                name="dofollow"
                type="checkbox"
                className={switchClass}
                checked={dofollow}
                onChange={(event) => setDofollow(event.target.checked)}
              />
              {copy.dofollowFieldLabel}
            </label>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            {copy.addCta}
          </button>
        </form>
      </section>
    </div>
  );
}
