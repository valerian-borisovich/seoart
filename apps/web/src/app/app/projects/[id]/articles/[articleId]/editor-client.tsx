'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import {
  editorCopy,
  validateMarkdown,
  validateReason,
  validateVersion,
} from '@/lib/editor-copy';
import { renderMarkdownPreview } from '@/lib/markdown-preview';

interface Version {
  id: string;
  version: number;
  createdAt: string | null;
}

interface EditorClientProps {
  articleId: string;
  projectId: string;
  currentVersion: number;
  initialMarkdown: string;
  initialPreviewHtml: string;
  status: string;
  versions: Version[];
  /** Локаль интерфейса: от неё зависит порядок частей даты. */
  locale: 'en' | 'ru';
  /** Часовой пояс проекта из `projects.timezone` — общий для сервера и браузера. */
  timeZone: string;
}

type Tone = 'idle' | 'busy' | 'ok' | 'error';

async function postJson<T>(
  url: string,
  body: unknown,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as T | null;
  return { ok: res.ok, status: res.status, data };
}

/**
 * Дата версии без расхождения сервер/браузер.
 *
 * `toLocaleString` без `timeZone` берёт зону того, кто рендерит: сервер даёт
 * UTC, браузер — свой пояс. Разный текст ломает гидратацию React и роняет
 * дерево в клиентский пересбор. Поэтому пояс приходит из `projects.timezone`
 * и одинаков на обеих сторонах; локаль — из интерфейса, а не жёстко «ru-RU».
 */
function formatVersionDate(
  value: string | null,
  locale: 'en' | 'ru',
  timeZone: string,
): string {
  if (value === null) return '—';
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return '—';
  try {
    return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    }).format(ms);
  } catch {
    // Невалидный пояс в базе не должен ронять страницу: показываем UTC.
    return new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-GB', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(ms);
  }
}

/**
 * Клиентский редактор: textarea markdown + превью + версии + decline.
 *
 * Превью обновляется на лету (renderMarkdownPreview).
 * Сохранение: POST /api/articles/[id]/edit.
 * Откат: POST /api/articles/[id]/rollback (с подтверждением).
 * Отказ: POST /api/articles/[id]/decline (только если status === 'review').
 */
export default function EditorClient(props: EditorClientProps) {
  const {
    articleId,
    currentVersion,
    initialMarkdown,
    initialPreviewHtml,
    status,
    versions,
    locale,
    timeZone,
  } = props;

  const [markdown, setMarkdown] = useState<string>(initialMarkdown);
  const [previewHtml, setPreviewHtml] = useState<string>(initialPreviewHtml);

  // Превью пересчитываем только при смене текста, не на каждый render.
  useEffect(() => {
    setPreviewHtml(renderMarkdownPreview(markdown));
  }, [markdown]);

  const [saveState, setSaveState] = useState<{
    tone: Tone;
    message: string;
  }>({ tone: 'idle', message: '' });

  const [rollbackState, setRollbackState] = useState<{
    tone: Tone;
    message: string;
  }>({ tone: 'idle', message: '' });

  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [declineState, setDeclineState] = useState<{
    tone: Tone;
    message: string;
  }>({ tone: 'idle', message: '' });

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** Обход beforeunload-guard перед намеренным reload после успешного save/rollback. */
  const bypassRef = useRef(false);

  // Несохранённые правки: браузер спрашивает подтверждение перед уходом/перезагрузкой.
  useEffect(() => {
    if (markdown === initialMarkdown) {
      return;
    }
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (bypassRef.current) {
        return;
      }
      event.preventDefault();
      event.returnValue = '';
    }
    function onClick(event: MouseEvent) {
      if (bypassRef.current || event.defaultPrevented || event.button !== 0) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      if (!(event.target instanceof Element)) {
        return;
      }
      const anchor = event.target.closest('a[href]');
      if (anchor === null) {
        return;
      }
      if (anchor.getAttribute('target') === '_blank' || anchor.hasAttribute('download')) {
        return;
      }
      if (!window.confirm(editorCopy.unsavedConfirm)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [markdown, initialMarkdown]);

  const canSave = useMemo(() => {
    const err = validateMarkdown(markdown);
    if (err !== null) return { ok: false, error: err };
    if (markdown === initialMarkdown) return { ok: false, error: 'no_changes' };
    return { ok: true, error: null };
  }, [markdown, initialMarkdown]);

  async function handleSave() {
    const err = validateMarkdown(markdown);
    if (err !== null) {
      setSaveState({ tone: 'error', message: err });
      return;
    }
    setSaveState({ tone: 'busy', message: editorCopy.savingLabel });
    const res = await postJson<{ version?: number; error?: string }>(
      `/api/articles/${articleId}/edit`,
      { markdown },
    );
    if (res.ok && res.data !== null) {
      setSaveState({
        tone: 'ok',
        message: `${editorCopy.savedLabel} · v${res.data.version}`,
      });
      // Перезагружаем страницу: markdown и превью — текущей версии,
      // список версий — с новой записью.
      bypassRef.current = true;
      window.location.reload();
    } else {
      setSaveState({
        tone: 'error',
        message: `${editorCopy.saveErrorLabel} (${res.status})`,
      });
    }
  }

  async function handleRollback(target: Version) {
    const ok = window.confirm(
      `${editorCopy.rollbackConfirm} v${target.version}`,
    );
    if (!ok) return;
    const err = validateVersion(target.version);
    if (err !== null) {
      setRollbackState({ tone: 'error', message: err });
      return;
    }
    setRollbackState({ tone: 'busy', message: editorCopy.savingLabel });
    const res = await postJson<{ currentVersionId?: string; error?: string }>(
      `/api/articles/${articleId}/rollback`,
      { version: target.version },
    );
    if (res.ok && res.data !== null) {
      setRollbackState({
        tone: 'ok',
        message: `${editorCopy.rolledBackLabel} → v${target.version}`,
      });
      // Перезагружаем страницу, чтобы markdown и превью были текущей версии.
      bypassRef.current = true;
      window.location.reload();
    } else {
      setRollbackState({
        tone: 'error',
        message: `${editorCopy.rollbackErrorLabel} (${res.status})`,
      });
    }
  }

  async function handleDecline() {
    const err = validateReason(declineReason);
    if (err !== null) {
      setDeclineState({ tone: 'error', message: err });
      return;
    }
    setDeclineState({ tone: 'busy', message: '…' });
    const res = await postJson<{ declineReason?: string; error?: string }>(
      `/api/articles/${articleId}/decline`,
      { reason: declineReason.trim() },
    );
    if (res.ok && res.data !== null) {
      setDeclineState({ tone: 'ok', message: editorCopy.declinedLabel });
      setDeclineOpen(false);
    } else {
      setDeclineState({
        tone: 'error',
        message: `${editorCopy.declineErrorLabel} (${res.status})`,
      });
    }
  }

  const toneClass = (tone: Tone): string => {
    if (tone === 'ok')
      return 'border-success-border bg-success-bg text-success';
    if (tone === 'error') return 'border-danger-border bg-danger-bg text-danger';
    if (tone === 'busy') return 'border-subtle bg-surface-hover text-secondary';
    return 'border-transparent bg-transparent text-transparent';
  };

  return (
    <div className="space-y-8">
      {/* Правка markdown */}
      <section className="space-y-3">
        <h2 className="text-item-title text-primary">
          {editorCopy.editHeading}
        </h2>
        <label
          htmlFor="article-markdown"
          className="block text-item-body font-medium text-primary"
        >
          {editorCopy.markdownLabel}
        </label>
        <textarea
          id="article-markdown"
          ref={textareaRef}
          value={markdown}
          onChange={(e) => setMarkdown(e.target.value)}
          placeholder={editorCopy.markdownPlaceholder}
          rows={18}
          spellCheck={false}
          className="block min-h-96 w-full rounded-field border border-field bg-surface p-4 font-mono text-item-body text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
        />

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleSave}
            disabled={saveState.tone === 'busy' || !canSave.ok}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            {saveState.tone === 'busy'
              ? editorCopy.savingLabel
              : editorCopy.saveLabel}
          </button>
          {!canSave.ok && canSave.error === 'no_changes' ? (
            <span className="text-caption text-tertiary">
              нет изменений
            </span>
          ) : null}
        </div>

        <div
          role="status"
          aria-live="polite"
          className={`rounded-card border p-4 text-item-body ${toneClass(saveState.tone)}`}
        >
          {saveState.message}
        </div>
      </section>

      {/* Превью */}
      <section className="space-y-3">
        <h2 className="text-item-title text-primary">
          {editorCopy.previewHeading}
        </h2>
        <div
          className="max-w-none overflow-x-auto rounded-card border border-subtle bg-surface p-6 text-item-body text-primary [&_h1]:mb-3 [&_h1]:text-subhead [&_h2]:mb-2 [&_h2]:text-item-title [&_h3]:mb-2 [&_h3]:text-item-title [&_h3]:text-secondary [&_p]:mb-2 [&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_a]:text-accent [&_a]:underline"
          // Превью собирается только из escapeHtml + собственных тегов
          // (h1–h6, p, ul, li, strong, a), так что это безопасно.
          dangerouslySetInnerHTML={{ __html: previewHtml }}
        />
      </section>

      {/* Версии */}
      <section className="space-y-3">
        <h2 className="text-item-title text-primary">
          {editorCopy.versionsHeading}
        </h2>
        {versions.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
            {editorCopy.noVersions}
          </p>
        ) : (
          <ol className="divide-y divide-subtle rounded-card border border-subtle bg-surface">
            {versions.map((v) => {
              const isCurrent = v.version === currentVersion;
              return (
                <li
                  key={v.id}
                  className="flex items-center justify-between gap-4 p-4"
                >
                  <div className="space-y-1">
                    <p className="font-medium text-primary">
                      v{v.version}{' '}
                      {isCurrent ? (
                        <span className="rounded-card bg-surface-sunken px-2 py-0.5 text-meta font-medium text-secondary">
                          {editorCopy.currentVersionBadge}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-meta text-tertiary">
                      {formatVersionDate(v.createdAt, locale, timeZone)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRollback(v)}
                    disabled={isCurrent || rollbackState.tone === 'busy'}
                    className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                  >
                    {editorCopy.rollbackLabel}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        <div
          role="status"
          aria-live="polite"
          className={`rounded-card border p-4 text-item-body ${toneClass(rollbackState.tone)}`}
        >
          {rollbackState.message}
        </div>
      </section>

      {/* Отказ */}
      <section className="space-y-3">
        <h2 className="text-item-title text-primary">
          {editorCopy.declineHeading}
        </h2>
        {status === 'review' ? (
          <div className="space-y-3">
            <label
              htmlFor="decline-reason"
              className="block text-item-body font-medium text-primary"
            >
              {editorCopy.declineLabel}
            </label>
            <textarea
              id="decline-reason"
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
              placeholder={editorCopy.declinePlaceholder}
              rows={3}
              className="block min-h-24 w-full rounded-field border border-field bg-surface px-3 py-2 text-item-body text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDeclineOpen((v) => !v)}
                className="inline-flex min-h-11 items-center justify-center rounded-card border border-danger-border bg-surface px-4 text-control text-danger hover:bg-surface-hover focus-visible:outline-accent"
              >
                {declineOpen ? 'Скрыть' : 'Показать'}
              </button>
              {declineOpen ? (
                <button
                  type="button"
                  onClick={handleDecline}
                  disabled={declineState.tone === 'busy'}
                  className="inline-flex min-h-11 items-center justify-center rounded-card bg-danger px-4 text-control text-accent-contrast hover:bg-danger-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                >
                  {declineState.tone === 'busy'
                    ? '…'
                    : editorCopy.declineSubmit}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
            отказ доступен только когда статус — review
          </p>
        )}
        <div
          role="status"
          aria-live="polite"
          className={`rounded-card border p-4 text-item-body ${toneClass(declineState.tone)}`}
        >
          {declineState.message}
        </div>
      </section>
    </div>
  );
}
