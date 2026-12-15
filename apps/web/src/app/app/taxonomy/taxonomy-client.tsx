'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { formatPriority, type TaxonomyCopy } from '@/lib/taxonomy-copy';
import { priorityLabel, type TaxonomyCategory } from '@/lib/taxonomy';

export interface ProjectOption {
  readonly id: string;
  readonly name: string;
  readonly url: string;
}

interface Props {
  readonly locale: 'en' | 'ru';
  readonly copy: TaxonomyCopy;
  readonly projects: readonly ProjectOption[];
}

interface ErrorState {
  readonly code: string;
  readonly text: string;
}

/**
 * Клиентская часть /app/taxonomy: выбор проекта, список категорий, форма
 * добавления, кнопки вкл/выкл и удаления.
 *
 * Всё через fetch: нет других зависимостей, и клиент не зависит от серверных
 * API Next.js. Ошибки показываем баннером вверху списка, а не alert'ом: так
 * их видно при скриншоте и не блокируется ввод.
 */
export function TaxonomyClient({ copy, projects }: Props) {
  const [projectId, setProjectId] = useState<string>(projects[0]?.id ?? '');
  const [categories, setCategories] = useState<TaxonomyCategory[]>([]);
  const [error, setError] = useState<ErrorState | null>(null);
  const [busy, setBusy] = useState(false);

  // Поля формы добавления.
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('0');

  // Редактирование: id категории, чью форму мы сейчас показываем, и её поля.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editPriority, setEditPriority] = useState('0');

  // «Изменение в списке видны сразу»: после любого мутационного запроса
  // перечитываем список. Единая функция — и для toggle, и для delete, и для
  // create, чтобы не дублировать сетку заголовков/колонн.
  const load = useCallback(
    async (pid: string) => {
      const res = await fetch(`/api/taxonomy?project=${encodeURIComponent(pid)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        throw { status: res.status };
      }
      const data: { categories: TaxonomyCategory[] } = await res.json();
      setCategories(data.categories);
    },
    [],
  );

  useEffect(() => {
    if (projectId === '') {
      setCategories([]);
      return;
    }
    setError(null);
    void load(projectId).catch((err) => {
      const status = (err as { status?: number } | null)?.status;
      setError({
        code: status === 404 ? 'notFound' : 'unauthorized',
        text: status === 404 ? copy.errors.notFound : copy.errors.unauthorized,
      });
    });
  }, [projectId, load, copy]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        project: projectId,
        title,
      };
      if (slug.trim() !== '') {
        body.slug = slug.trim();
      }
      if (description.trim() !== '') {
        body.description = description.trim();
      }
      if (priority.trim() !== '' && priority !== '0') {
        body.priority = Number(priority);
      }
      const res = await fetch('/api/taxonomy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data: { error?: string } = await res.json().catch(() => ({}));
        const code = data.error ?? 'title';
        const text = copy.errors[code as keyof typeof copy.errors] ?? copy.errors.title;
        setError({ code, text });
        return;
      }
      setTitle('');
      setSlug('');
      setDescription('');
      setPriority('0');
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (category: TaxonomyCategory) => {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/taxonomy/${category.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: !category.enabled }),
      });
      if (!res.ok) {
        const data: { error?: string } = await res.json().catch(() => ({}));
        const code = data.error ?? 'notFound';
        setError({ code, text: copy.errors[code as keyof typeof copy.errors] ?? copy.errors.notFound });
        return;
      }
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (category: TaxonomyCategory) => {
    setEditingId(category.id);
    setEditTitle(category.title);
    setEditDescription(category.description ?? '');
    setEditPriority(String(category.priority));
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditTitle('');
    setEditDescription('');
    setEditPriority('0');
  };

  const saveEdit = async (category: TaxonomyCategory) => {
    setError(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        title: editTitle,
        description: editDescription.trim() === '' ? null : editDescription.trim(),
        priority: Number(editPriority),
      };
      const res = await fetch(`/api/taxonomy/${category.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data: { error?: string } = await res.json().catch(() => ({}));
        const code = data.error ?? 'notFound';
        setError({ code, text: copy.errors[code as keyof typeof copy.errors] ?? copy.errors.notFound });
        return;
      }
      cancelEdit();
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (category: TaxonomyCategory) => {
    if (!window.confirm(copy.deleteConfirm)) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/taxonomy/${category.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) {
        const data: { error?: string } = await res.json().catch(() => ({}));
        const code = data.error ?? 'notFound';
        setError({ code, text: copy.errors[code as keyof typeof copy.errors] ?? copy.errors.notFound });
        return;
      }
      await load(projectId);
    } finally {
      setBusy(false);
    }
  };

  const projectsList = useMemo(() => projects, [projects]);

  if (projectsList.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
        {copy.projectsEmpty}
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 max-w-full space-y-1 text-item-body text-secondary">
          <span>{copy.projectLabel}</span>
          <select
            name="project"
            value={projectId}
            onChange={(e) => setProjectId(e.target.value)}
            className="mt-1 block h-10 w-full max-w-full rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2 md:w-auto md:min-w-64"
          >
            {projectsList.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.url}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error !== null ? (
        <div role="alert" className="rounded-card border border-warning-border bg-warning-bg p-4 text-item-body text-warning">
          {error.text}
        </div>
      ) : null}

      <section className="space-y-4">
        <h2 className="text-item-title text-primary">{copy.listHeading}</h2>
        {categories.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
            {copy.listEmpty}
          </p>
        ) : (
          <ul className="divide-y divide-subtle rounded-card border border-subtle bg-surface">
            {categories.map((c) =>
              editingId === c.id ? (
                <li key={c.id} className="space-y-4 p-4">
                  <h3 className="text-item-body font-semibold text-primary">
                    {copy.editHeading}: <span className="font-normal text-tertiary">/{c.slug}</span>
                  </h3>
                  <label className="block space-y-1 text-item-body text-secondary">
                    <span>{copy.titleLabel} *</span>
                    <input
                      name="edit_title"
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      minLength={2}
                      maxLength={80}
                      required
                      className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                    />
                  </label>
                  <label className="block space-y-1 text-item-body text-secondary">
                    <span>{copy.descriptionLabel}</span>
                    <textarea
                      name="edit_description"
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      maxLength={500}
                      rows={3}
                      className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                    />
                  </label>
                  <label className="block space-y-1 text-item-body text-secondary">
                    <span>{copy.priorityLabel}</span>
                    <input
                      name="edit_priority"
                      type="number"
                      value={editPriority}
                      onChange={(e) => setEditPriority(e.target.value)}
                      min={-100}
                      max={100}
                      step={1}
                      className="mt-1 block h-10 w-32 rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                    />
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void saveEdit(c)}
                      disabled={busy}
                      className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                    >
                      {copy.editSaveCta}
                    </button>
                    <button
                      type="button"
                      onClick={cancelEdit}
                      disabled={busy}
                      className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                    >
                      {copy.editCancelCta}
                    </button>
                  </div>
                </li>
              ) : (
                <li key={c.id} className="flex flex-wrap items-center gap-3 p-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-primary">{c.title}</span>
                      <span
                        className={
                          c.enabled
                            ? 'rounded-card bg-success-bg px-2 py-0.5 text-meta text-success'
                            : 'rounded-card bg-surface-sunken px-2 py-0.5 text-meta text-secondary'
                        }
                      >
                        {c.enabled ? copy.statusEnabled : copy.statusDisabled}
                      </span>
                    </div>
                    <p className="truncate text-caption text-tertiary">/{c.slug}</p>
                    {c.description !== null ? (
                      <p className="truncate text-caption text-tertiary">{c.description}</p>
                    ) : null}
                  </div>
                  <span className="text-caption text-tertiary">
                    {formatPriority(copy, priorityLabel(c.priority))}
                  </span>
                  <button
                    type="button"
                    onClick={() => startEdit(c)}
                    disabled={busy}
                    className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                  >
                    {copy.editCta}
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleEnabled(c)}
                    disabled={busy}
                    className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                  >
                    {c.enabled ? copy.toggleEnabled : copy.toggleDisabled}
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(c)}
                    disabled={busy}
                    className="inline-flex min-h-11 items-center justify-center rounded-card border border-danger-border bg-surface px-4 text-control text-danger hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                  >
                    {copy.deleteCta}
                  </button>
                </li>
              ),
            )}
          </ul>
        )}
      </section>

      <section className="space-y-4">
        <h2 className="text-item-title text-primary">{copy.formHeading}</h2>
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 rounded-card border border-subtle bg-surface p-6">
          <label className="block space-y-1 text-item-body text-secondary">
            <span>{copy.titleLabel} *</span>
            <input
              name="title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              minLength={2}
              maxLength={80}
              required
              placeholder={copy.titlePlaceholder}
              className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>

          <label className="block space-y-1 text-item-body text-secondary">
            <span>{copy.slugLabel}</span>
            <input
              name="slug"
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              maxLength={64}
              placeholder={copy.slugPlaceholder}
              className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
            <span className="block text-caption text-tertiary">{copy.slugHint}</span>
          </label>

          <label className="block space-y-1 text-item-body text-secondary">
            <span>{copy.descriptionLabel}</span>
            <textarea
              name="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder={copy.descriptionPlaceholder}
              className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>

          <label className="block space-y-1 text-item-body text-secondary">
            <span>{copy.priorityLabel}</span>
            <input
              name="priority"
              type="number"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              min={-100}
              max={100}
              step={1}
              className="mt-1 block h-10 w-32 rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>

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
