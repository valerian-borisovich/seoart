'use client';

import { useCallback, useEffect, useState } from 'react';

import { parseRows, type PseoPageKind } from '@/lib/pseo';
import { pseoCopy, type PseoLocale } from '@/lib/pseo-copy';

interface Project {
  readonly id: string;
  readonly name: string;
}

interface Template {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly template: string;
  readonly rows: Array<Record<string, string>>;
  readonly createdAt: string;
}

/** Класс поля по §6.3: высота 40 px, `border-field`, кольцо фокуса акцентом. */
const FIELD =
  'h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2';

/** Кнопка-призрак (§6.1): акцент — одна на экран, поэтому действия в списке тихие. */
const BTN_GHOST =
  'inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled';

/** Компактный селектор типа на карточке: та же высота, что у кнопок, чтобы строка не разъезжалась. */
const SELECT_KIND =
  'h-10 rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2';

export function PseoClient({ locale, projects }: { locale: PseoLocale; projects: Project[] }) {
  const copy = pseoCopy[locale];

  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [template, setTemplate] = useState('');
  const [rowsText, setRowsText] = useState('');

  // Выбор типа «статья/новость» хранится по шаблону: по умолчанию 'article',
  // запись появляется только когда пользователь меняет селектор.
  const [kinds, setKinds] = useState<Record<string, PseoPageKind>>({});
  const setKind = (id: string, kind: PseoPageKind) =>
    setKinds((prev) => ({ ...prev, [id]: kind }));

  const load = useCallback(async () => {
    const res = await fetch('/api/pseo/templates');
    if (!res.ok) {
      setError(copy.list.error);
      return;
    }
    const data = (await res.json()) as { templates: Template[] };
    setTemplates(data.templates);
  }, [copy.list.error]);

  useEffect(() => {
    void load();
  }, [load]);

  const createTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    const rows = parseRows(rowsText) ?? [];
    const res = await fetch('/api/pseo/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, name, template, rows }),
    });
    setBusy(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? copy.list.error);
      return;
    }
    setName('');
    setTemplate('');
    setRowsText('');
    setMessage(copy.fields.created);
    await load();
  };

  const generate = async (id: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    const res = await fetch(`/api/pseo/templates/${id}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Сервер трактует отсутствующий kind как 'article', но отправляем явно:
      // выбранный на карточке тип не должен зависеть от догадок бэкенда.
      body: JSON.stringify({ kind: kinds[id] ?? 'article' }),
    });
    setBusy(false);
    if (!res.ok) {
      // Нехватка кредитов — отдельная, понятная причина (402), а не общий
      // сбой: её надо прочитать и пополнить баланс, а не ретраить.
      setError(res.status === 402 ? copy.list.noCredits : copy.list.error);
      return;
    }
    const data = (await res.json()) as { created: number };
    setMessage(copy.list.generated(data.created));
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    const res = await fetch(`/api/pseo/templates/${id}`, { method: 'DELETE' });
    setBusy(false);
    if (!res.ok) {
      setError(copy.list.error);
      return;
    }
    setMessage(copy.list.deleted);
    await load();
  };

  return (
    <div className="space-y-8">
      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-2xl text-lede text-secondary">{copy.subheading}</p>
      </header>

      {error !== null ? (
        <p role="alert" className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger">
          {error}
        </p>
      ) : null}
      {message !== null ? (
        <p role="status" className="rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success">
          {message}
        </p>
      ) : null}

      <section className="max-w-2xl space-y-4 rounded-card border border-subtle p-6">
        <h2 className="text-item-title">{copy.newTemplate}</h2>
        <form onSubmit={createTemplate} className="space-y-4">
          <label className="block space-y-1">
            <span className="text-caption text-secondary">{copy.fields.name}</span>
            <input
              name="template_name"
              className={FIELD}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={copy.fields.namePlaceholder}
              required
            />
          </label>

          <label className="block space-y-1">
            <span className="text-caption text-secondary">{copy.fields.project}</span>
            <select
              name="project"
              className={FIELD}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-caption text-secondary">{copy.fields.template}</span>
            <textarea
              name="template"
              className="min-h-32 w-full rounded-field border border-field bg-surface px-3 py-2 font-mono text-control hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              placeholder={copy.fields.templatePlaceholder}
              required
            />
            <span className="text-caption text-tertiary">{copy.hints.placeholders}</span>
          </label>

          <label className="block space-y-1">
            <span className="text-caption text-secondary">{copy.fields.rows}</span>
            <textarea
              name="rows"
              className="min-h-24 w-full rounded-field border border-field bg-surface px-3 py-2 font-mono text-control hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
              value={rowsText}
              onChange={(e) => setRowsText(e.target.value)}
              placeholder={copy.fields.rowsPlaceholder}
            />
            <span className="text-caption text-tertiary">{copy.hints.rowsFormat}</span>
          </label>

          <button
            type="submit"
            disabled={busy || projectId === ''}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-5 text-control text-accent-contrast transition hover:bg-accent-hover active:bg-accent-active focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-disabled"
          >
            {copy.fields.create}
          </button>
        </form>
      </section>

      <section className="space-y-4">
        {templates === null ? (
          <p className="text-item-body text-secondary">…</p>
        ) : templates.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">{copy.list.empty}</p>
        ) : (
          <ul className="space-y-4">
            {templates.map((t) => (
              <li key={t.id} className="rounded-card border border-subtle p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-item-title">{t.name}</p>
                    <p className="text-caption text-tertiary">{copy.list.rows(t.rows.length)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2">
                      <span className="text-caption text-tertiary">{copy.list.kind}</span>
                      <select
                        name={`kind-${t.id}`}
                        className={SELECT_KIND}
                        value={kinds[t.id] ?? 'article'}
                        onChange={(e) =>
                          setKind(t.id, e.target.value === 'news' ? 'news' : 'article')
                        }
                      >
                        <option value="article">{copy.list.kindArticle}</option>
                        <option value="news">{copy.list.kindNews}</option>
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => generate(t.id)}
                      className={BTN_GHOST}
                    >
                      {copy.list.generate}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => remove(t.id)}
                      className={BTN_GHOST}
                    >
                      {copy.list.delete}
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
