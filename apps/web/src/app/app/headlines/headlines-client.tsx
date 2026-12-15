'use client';

import { useCallback, useState } from 'react';

import {
  ANGLE_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  TITLE_MIN_LENGTH,
} from '@/lib/headlines';
import type { HeadlineCopy } from '@/lib/headline-copy';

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

interface Props {
  readonly initial: HeadlineItem[];
  readonly projects: ProjectItem[];
  readonly copy: HeadlineCopy;
}

interface FormState {
  projectId: string;
  title: string;
  angle: string;
  scheduledFor: string;
}

const EMPTY_FORM: FormState = { projectId: '', title: '', angle: '', scheduledFor: '' };

/** Подпись статуса из словаря. */
function statusLabel(copy: HeadlineCopy, status: string): string {
  if (status === 'used') {
    return copy.statusUsed;
  }
  if (status === 'skipped') {
    return copy.statusSkipped;
  }
  return copy.statusPlanned;
}

export function HeadlinesClient({ initial, projects, copy }: Props) {
  const [headlines, setHeadlines] = useState<HeadlineItem[]>(initial);
  const [filterProject, setFilterProject] = useState<string>('all');
  const [form, setForm] = useState<FormState>({
    ...EMPTY_FORM,
    projectId: projects[0]?.id ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editId, setEditId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<FormState>(EMPTY_FORM);
  const [editStatus, setEditStatus] = useState<string>('planned');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const visible =
    filterProject === 'all'
      ? headlines
      : headlines.filter((h) => h.projectId === filterProject);

  const setField = (key: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    if (form.projectId === '') {
      setError(copy.errorBanner);
      setBusy(false);
      return;
    }
    try {
      const res = await fetch('/api/headlines', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId: form.projectId,
          title: form.title.trim(),
          angle: form.angle.trim() === '' ? undefined : form.angle.trim(),
          scheduledFor: form.scheduledFor.trim() === '' ? undefined : form.scheduledFor.trim(),
        }),
      });
      const data: { headline?: HeadlineItem; error?: string } = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = data.error ?? 'title_empty';
        setError(errorTextFor(code, copy));
        return;
      }
      if (data.headline !== undefined) {
        setHeadlines((current) => [data.headline!, ...current]);
      }
      setForm({ ...EMPTY_FORM, projectId: form.projectId });
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (item: HeadlineItem) => {
    setEditId(item.id);
    setEditForm({
      projectId: item.projectId,
      title: item.title,
      angle: item.angle ?? '',
      scheduledFor: item.scheduledFor ?? '',
    });
    setEditStatus(item.status);
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditId(null);
    setEditError(null);
  };

  const handleSaveEdit = async () => {
    if (editId === null) {
      return;
    }
    setEditBusy(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/headlines/${encodeURIComponent(editId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: editForm.title.trim(),
          angle: editForm.angle.trim() === '' ? null : editForm.angle.trim(),
          scheduledFor: editForm.scheduledFor.trim() === '' ? null : editForm.scheduledFor.trim(),
          status: editStatus,
        }),
      });
      const data: { headline?: HeadlineItem; error?: string } = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = data.error ?? 'title';
        setEditError(errorTextFor(code, copy));
        return;
      }
      if (data.headline !== undefined) {
        const updated = data.headline;
        setHeadlines((current) => current.map((h) => (h.id === updated.id ? updated : h)));
      }
      cancelEdit();
    } finally {
      setEditBusy(false);
    }
  };

  const handleDelete = useCallback(async (id: string) => {
    const res = await fetch(`/api/headlines/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      return;
    }
    setHeadlines((current) => current.filter((h) => h.id !== id));
    if (editId === id) {
      setEditId(null);
    }
  }, [editId]);

  return (
    <div className="space-y-8">
      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
        <h2 className="text-lede font-semibold text-primary">{copy.createTitle}</h2>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-item-body text-secondary">
            <span className="font-medium text-primary">{copy.projectLabel}</span>
            <select
              name="project"
              value={form.projectId}
              onChange={(e) => setField('projectId', e.target.value)}
              required
              className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>

          <label className="block space-y-1 text-item-body text-secondary">
            <span className="font-medium text-primary">{copy.scheduledLabel}</span>
            <input
              name="scheduled_for"
              type="datetime-local"
              value={form.scheduledFor}
              onChange={(e) => setField('scheduledFor', e.target.value)}
              className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>
        </div>

        <p className="text-caption text-tertiary">{copy.scheduledHint}</p>

        <label className="block space-y-1 text-item-body text-secondary">
          <span className="font-medium text-primary">{copy.titleLabel}</span>
          <input
            name="title"
            type="text"
            value={form.title}
            onChange={(e) => setField('title', e.target.value)}
            placeholder={copy.titlePlaceholder}
            minLength={TITLE_MIN_LENGTH}
            maxLength={TITLE_MAX_LENGTH}
            required
            className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        <label className="block space-y-1 text-item-body text-secondary">
          <span className="font-medium text-primary">{copy.angleLabel}</span>
          <p className="text-caption text-tertiary">{copy.angleHint}</p>
          <textarea
            name="angle"
            value={form.angle}
            onChange={(e) => setField('angle', e.target.value)}
            placeholder={copy.anglePlaceholder}
            maxLength={ANGLE_MAX_LENGTH}
            rows={3}
            className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        {error !== null ? (
          <div role="alert" className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger">
            {error}
          </div>
        ) : null}

        <div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            {busy ? copy.creatingCta : copy.createCta}
          </button>
        </div>
      </form>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lede font-semibold text-primary">{copy.heading}</h2>
          <label className="flex items-center gap-2 text-item-body text-secondary">
            <span className="font-medium text-primary">{copy.projectLabel}</span>
            <select
              name="filter_project"
              value={filterProject}
              onChange={(e) => setFilterProject(e.target.value)}
              className="h-10 rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            >
              <option value="all">{copy.projectAll}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
        </div>

        {visible.length === 0 ? (
          <p className="text-item-body text-tertiary">{copy.emptyList}</p>
        ) : (
          <ul className="space-y-2">
            {visible.map((h) => (
              <li key={h.id} className="rounded-card border border-subtle bg-surface p-4 space-y-2">
                {editId === h.id ? (
                  <div className="space-y-3">
                    <h3 className="text-item-body font-semibold text-primary">{copy.editTitle}</h3>
                    <label className="block space-y-1 text-item-body text-secondary">
                      <span className="font-medium text-primary">{copy.titleLabel}</span>
                      <input
                        name="edit_title"
                        type="text"
                        value={editForm.title}
                        onChange={(e) => setEditForm((c) => ({ ...c, title: e.target.value }))}
                        minLength={TITLE_MIN_LENGTH}
                        maxLength={TITLE_MAX_LENGTH}
                        required
                        className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                      />
                    </label>
                    <label className="block space-y-1 text-item-body text-secondary">
                      <span className="font-medium text-primary">{copy.angleLabel}</span>
                      <textarea
                        name="edit_angle"
                        value={editForm.angle}
                        onChange={(e) => setEditForm((c) => ({ ...c, angle: e.target.value }))}
                        maxLength={ANGLE_MAX_LENGTH}
                        rows={2}
                        className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                      />
                    </label>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block space-y-1 text-item-body text-secondary">
                        <span className="font-medium text-primary">{copy.scheduledLabel}</span>
                        <input
                          name="edit_scheduled_for"
                          type="datetime-local"
                          value={editForm.scheduledFor}
                          onChange={(e) => setEditForm((c) => ({ ...c, scheduledFor: e.target.value }))}
                          className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                        />
                      </label>
                      <label className="block space-y-1 text-item-body text-secondary">
                        <span className="font-medium text-primary">{copy.statusPlanned}</span>
                        <select
                          name="edit_status"
                          value={editStatus}
                          onChange={(e) => setEditStatus(e.target.value)}
                          className="mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                        >
                          <option value="planned">{copy.statusPlanned}</option>
                          <option value="used">{copy.statusUsed}</option>
                          <option value="skipped">{copy.statusSkipped}</option>
                        </select>
                      </label>
                    </div>

                    {editError !== null ? (
                      <div role="alert" className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger">
                        {editError}
                      </div>
                    ) : null}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleSaveEdit()}
                        disabled={editBusy}
                        className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                      >
                        {editBusy ? copy.savingCta : copy.saveCta}
                      </button>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        disabled={editBusy}
                        className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                      >
                        {copy.deleteCta === 'Delete' ? 'Cancel' : 'Отмена'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <p className="break-words text-item-body font-medium text-primary">{h.title}</p>
                        {h.angle !== null ? (
                          <p className="whitespace-pre-wrap break-words text-caption text-tertiary">{h.angle}</p>
                        ) : null}
                        <p className="text-meta text-tertiary">
                          <span className="rounded-card bg-surface-sunken px-1.5 py-0.5 text-secondary">{statusLabel(copy, h.status)}</span>
                          {' · '}
                          <span className="rounded-card bg-accent-tint px-1.5 py-0.5 text-accent">{h.source}</span>
                          {h.scheduledFor !== null ? (
                            <>
                              {' · '}
                              <time dateTime={h.scheduledFor}>{h.scheduledFor}</time>
                            </>
                          ) : null}
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          onClick={() => startEdit(h)}
                          className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
                        >
                          {copy.editTitle}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(h.id)}
                          className="inline-flex min-h-11 items-center justify-center rounded-card border border-danger-border bg-surface px-4 text-control text-danger hover:bg-surface-hover focus-visible:outline-accent"
                        >
                          {copy.deleteCta}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Код ошибки API → текст из словаря. */
function errorTextFor(code: string, copy: HeadlineCopy): string {
  if (code === 'title_empty' || code === 'title_short' || code === 'title_long') {
    return copy.errors[code];
  }
  if (code === 'angle') {
    return copy.errors.angle;
  }
  if (code === 'scheduled_for_invalid' || code === 'scheduled_for_past') {
    return copy.errors[code];
  }
  if (code === 'status') {
    return copy.errors.status;
  }
  if (code === 'unauthorized') {
    return copy.errors.unauthorized;
  }
  if (code === 'notFound') {
    return copy.errors.notFound;
  }
  return copy.errorBanner;
}
