'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  ARTICLE_STATUSES,
  pageWindow,
  VIEW_QUERY_KEYS,
  viewQueryString,
  type ArticleListItem,
  type ArticleStatus,
  type ArticlesViewState,
} from '@/lib/all-articles';
import { articleListErrorText, fill, type ArticleListCopy } from '@/lib/article-list-copy';
import { formatDate } from '@/lib/project-view';

export interface ProjectOption {
  readonly id: string;
  readonly name: string;
  readonly url: string;
}

interface Props {
  readonly copy: ArticleListCopy;
  readonly projects: readonly ProjectOption[];
  /** Фильтры из адресной строки: с них список стартует. */
  readonly initial: ArticlesViewState;
}

/** Ответ GET /api/all-articles. */
interface ArticlePage {
  readonly articles: ArticleListItem[];
  readonly total: number;
  readonly page: number;
  readonly limit: number;
  readonly pages: number;
}

interface Notice {
  readonly tone: 'error' | 'info';
  readonly text: string;
}

type StatusFilter = ArticleStatus | 'all';
type ProjectFilter = string; // 'all' или uuid проекта

const EMPTY_PAGE: ArticlePage = { articles: [], total: 0, page: 1, limit: 20, pages: 1 };

const inputClass =
  'mt-1 block h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2';

/**
 * Клиентская часть /app/articles: поиск, фильтры по проекту и статусу,
 * пагинация, создание ручной статьи («+ Empty article») и её удаление.
 *
 * Всё через fetch к `/api/all-articles*` — состояние списка живёт на сервере,
 * клиент только переспрашивает его после мутаций. Сообщения показываем
 * баннером (не alert'ом): их видно на скриншоте, и ввод не блокируется.
 */
export function AllArticlesClient({ copy, projects, initial }: Props) {
  const router = useRouter();
  const pathname = usePathname();

  const [search, setSearch] = useState(() => initial.search);
  const [appliedSearch, setAppliedSearch] = useState(() => initial.search);
  const [project, setProject] = useState<ProjectFilter>(initial.project);
  const [status, setStatus] = useState<StatusFilter>(initial.status);
  const [page, setPage] = useState(initial.page);

  const [data, setData] = useState<ArticlePage>(EMPTY_PAGE);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [formProject, setFormProject] = useState(projects[0]?.id ?? '');
  const [formTitle, setFormTitle] = useState('');
  const [formSlug, setFormSlug] = useState('');

  const filtersActive = appliedSearch !== '' || project !== 'all' || status !== 'all';

  /**
   * Тексты список читает через ref, а не через замыкание.
   *
   * Синхронизация фильтров с адресной строкой — это мягкая навигация
   * (`router.replace`): серверная страница перерендеривается, и `copy` приходит
   * новым объектом с тем же содержимым. Если бы `copy` входил в зависимости
   * `fetchList`, каждый `replace` пересоздавал бы callback, а эффект за ним
   * делал бы второй лишний GET `/api/all-articles` на одно действие.
   */
  const copyRef = useRef(copy);
  copyRef.current = copy;

  /**
   * Перечитать список.
   *
   * `pageOverride` нужен после мутации: состояние `page` обновляется асинхронно,
   * а статью хочется увидеть первой сразу, не дожидаясь эффекта.
   *
   * В зависимостях только примитивы фильтров и страница (`setNotice`/`setData`/
   * `setLoading` — стабильные сеттеры React), поэтому запрос уходит ровно на
   * реальную смену вида, а не на перерендер.
   */
  const fetchList = useCallback(
    async (pageOverride?: number) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        params.set('project', project);
        params.set('status', status);
        if (appliedSearch !== '') {
          params.set('q', appliedSearch);
        }
        params.set('page', String(pageOverride ?? page));

        const res = await fetch(`/api/all-articles?${params.toString()}`, { cache: 'no-store' });
        if (!res.ok) {
          const body: { error?: string } = await res.json().catch(() => ({}));
          setNotice({
            tone: 'error',
            text: articleListErrorText(copyRef.current, body.error ?? 'notFound'),
          });
          setData(EMPTY_PAGE);
          return;
        }
        setData(await res.json());
      } catch {
        setNotice({ tone: 'error', text: copyRef.current.errors.network });
        setData(EMPTY_PAGE);
      } finally {
        setLoading(false);
      }
    },
    [appliedSearch, page, project, status],
  );

  useEffect(() => {
    void fetchList();
  }, [fetchList]);

  /**
   * Фильтры и страница видны в адресной строке.
   *
   * `replace`, а не `push`: история не забывается промежуточными состояниями
   * списка, а ссылку на текущий вид можно скопировать сразу. Значения по
   * умолчанию в URL не пишутся, поэтому «Сбросить» очищает строку. Состояние
   * из URL обратно не читается — цикла между этими двумя направлениями нет.
   *
   * Посторонние параметры сохраняются: берём текущую строку из
   * `window.location.search` (не `useSearchParams` — намеренно), вычищаем из
   * неё только свои ключи (`VIEW_QUERY_KEYS`) и вписываем актуальные. Поэтому
   * `?lang=ru` или `utm_*` переживают смену фильтра, а не затираются.
   * `window.location.search` читается внутри эффекта: к моменту следующего
   * запуска здесь уже лежит URL, записанный предыдущим `replace`.
   *
   * Свою работу эффект завершает и без навигации, если строка уже ровно
   * такая: лишний `replace` — это мягкая навигация, серверная страница
   * перерендеривается, а список отвечает на неё вторым GET. Сравниваются
   * нормализованные `URLSearchParams.toString()` (без ведущего `?`), иначе
   * `%20` и `+` в одном и том же значении выглядели бы разными строками.
   */
  useEffect(() => {
    const raw = window.location.search;
    const params = new URLSearchParams(raw);
    for (const key of VIEW_QUERY_KEYS) {
      params.delete(key);
    }
    const own = new URLSearchParams(
      viewQueryString({ search: appliedSearch, project, status, page }),
    );
    for (const [key, value] of own) {
      params.set(key, value);
    }
    const qs = params.toString();
    if (qs === new URLSearchParams(raw).toString()) {
      return;
    }
    router.replace(qs === '' ? pathname : `${pathname}?${qs}`, { scroll: false });
  }, [appliedSearch, page, pathname, project, router, status]);

  const resetFilters = () => {
    setSearch('');
    setAppliedSearch('');
    setProject('all');
    setStatus('all');
    setPage(1);
    setNotice(null);
  };

  const applySearch = (event: React.FormEvent) => {
    event.preventDefault();
    setNotice(null);
    setPage(1);
    setAppliedSearch(search.trim());
  };

  const openForm = () => {
    setFormOpen(true);
    setNotice(null);
    if (project !== 'all') {
      setFormProject(project);
    }
  };

  const createArticle = async (event: React.FormEvent) => {
    event.preventDefault();
    setNotice(null);
    setBusy(true);
    try {
      const body: Record<string, string> = { project: formProject, title: formTitle };
      if (formSlug.trim() !== '') {
        body['slug'] = formSlug.trim();
      }
      const res = await fetch('/api/all-articles', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const failure: { error?: string } = await res.json().catch(() => ({}));
        setNotice({ tone: 'error', text: articleListErrorText(copy, failure.error ?? 'notFound') });
        return;
      }
      const created: { title: string } = await res.json();
      setNotice({ tone: 'info', text: fill(copy.created, { title: created.title }) });
      setFormTitle('');
      setFormSlug('');
      setFormOpen(false);
      setPage(1);
      await fetchList(1);
    } catch {
      setNotice({ tone: 'error', text: copy.errors.network });
    } finally {
      setBusy(false);
    }
  };

  const removeArticle = async (article: ArticleListItem) => {
    if (!window.confirm(copy.deleteConfirm)) {
      return;
    }
    setNotice(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/all-articles/${article.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 204) {
        const body: { error?: string } = await res.json().catch(() => ({}));
        setNotice({ tone: 'error', text: articleListErrorText(copy, body.error ?? 'notFound') });
        return;
      }
      setNotice({ tone: 'info', text: fill(copy.deleted, { title: article.title }) });
      await fetchList();
    } catch {
      setNotice({ tone: 'error', text: copy.errors.network });
    } finally {
      setBusy(false);
    }
  };

  if (projects.length === 0) {
    return (
      <div className="space-y-4 rounded-card border border-dashed border-strong p-8">
        <p className="text-item-body text-secondary">{copy.projectsEmpty}</p>
        <Link
          href="/app/projects/new"
          className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent"
        >
          {copy.projectsCta}
        </Link>
      </div>
    );
  }

  const from = data.total === 0 ? 0 : (data.page - 1) * data.limit + 1;
  const to = Math.min(data.total, (data.page - 1) * data.limit + data.articles.length);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <form onSubmit={applySearch} className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-item-body text-secondary">
            <span>{copy.searchLabel}</span>
            <input
              name="query"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchLabel}
              className="mt-1 block h-10 w-64 rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>
          <button
            type="submit"
            className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
          >
            {copy.searchCta}
          </button>
        </form>

        <label className="space-y-1 text-item-body text-secondary">
          <span>{copy.projectLabel}</span>
          <select
            value={project}
            aria-label={copy.projectLabel}
            onChange={(event) => {
              setProject(event.target.value);
              setPage(1);
              setNotice(null);
            }}
            className="mt-1 block h-10 min-w-56 max-w-full rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          >
            <option value="all">{copy.projectAll}</option>
            {projects.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-item-body text-secondary">
          <span>{copy.statusLabel}</span>
          <select
            value={status}
            aria-label={copy.statusLabel}
            onChange={(event) => {
              setStatus(event.target.value as StatusFilter);
              setPage(1);
              setNotice(null);
            }}
            className="mt-1 block h-10 min-w-40 rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          >
            <option value="all">{copy.statusAll}</option>
            {ARTICLE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {copy.status[value]}
              </option>
            ))}
          </select>
        </label>

        {filtersActive ? (
          <button
            type="button"
            onClick={resetFilters}
            className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
          >
            {copy.clearFilters}
          </button>
        ) : null}

        <button
          type="button"
          onClick={openForm}
          disabled={formOpen}
          className="ml-auto inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
        >
          {copy.createCta}
        </button>
      </div>

      {notice !== null ? (
        <div
          role="status"
          className={
            notice.tone === 'error'
              ? 'rounded-card border border-warning-border bg-warning-bg p-4 text-item-body text-warning'
              : 'rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success'
          }
        >
          {notice.text}
        </div>
      ) : null}

      {formOpen ? (
        <section className="space-y-4 rounded-card border border-subtle bg-surface p-6">
          <h2 className="text-item-title text-primary">{copy.createHeading}</h2>
          <p className="text-caption text-tertiary">{copy.createHint}</p>
          <form onSubmit={(event) => void createArticle(event)} className="space-y-4">
            <label className="block space-y-1 text-item-body text-secondary">
              <span>{copy.formProjectLabel}</span>
              <select
                name="project"
                value={formProject}
                onChange={(event) => setFormProject(event.target.value)}
                className={inputClass}
              >
                {projects.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name} — {option.url}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1 text-item-body text-secondary">
              <span>{copy.formTitleLabel} *</span>
              <input
                name="title"
                type="text"
                value={formTitle}
                onChange={(event) => setFormTitle(event.target.value)}
                minLength={3}
                maxLength={200}
                required
                placeholder={copy.formTitlePlaceholder}
                className={inputClass}
              />
            </label>

            <label className="block space-y-1 text-item-body text-secondary">
              <span>{copy.formSlugLabel}</span>
              <input
                name="slug"
                type="text"
                value={formSlug}
                onChange={(event) => setFormSlug(event.target.value)}
                maxLength={80}
                placeholder={copy.formSlugPlaceholder}
                className={inputClass}
              />
            </label>

            <div className="flex flex-wrap gap-3">
              <button
                type="submit"
                disabled={busy}
                className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
              >
                {copy.formSubmit}
              </button>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
              >
                {copy.cancelCta}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-item-title text-primary">
            {copy.heading}
            <span className="ml-2 text-body font-normal text-tertiary">({data.total})</span>
          </h2>
          <span className="text-caption text-tertiary">
            {loading ? copy.loading : fill(copy.summary, { from, to, total: data.total })}
          </span>
        </div>

        {data.articles.length === 0 && !loading ? (
          <div className="space-y-3 rounded-card border border-dashed border-strong p-8">
            <p className="text-item-body text-secondary">
              {filtersActive ? copy.listEmptyFiltered : copy.listEmpty}
            </p>
            {filtersActive ? (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
              >
                {copy.clearFilters}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-card border border-subtle">
            <table className="w-full border-collapse text-caption">
              <thead className="bg-surface-sunken text-left text-secondary">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">{copy.columns.article}</th>
                  <th scope="col" className="px-4 py-3 font-medium">{copy.columns.project}</th>
                  <th scope="col" className="px-4 py-3 font-medium">{copy.columns.status}</th>
                  <th scope="col" className="px-4 py-3 font-medium">{copy.columns.created}</th>
                  <th scope="col" className="px-4 py-3 font-medium">{copy.columns.published}</th>
                  <th scope="col" className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {data.articles.map((article) => (
                  <tr key={article.id} className="align-top hover:bg-surface-hover">
                    <td className="max-w-md px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/app/projects/${article.projectId}/articles/${article.id}`}
                          className="font-medium text-primary underline decoration-strong underline-offset-2 hover:text-secondary"
                          title={copy.openArticle}
                        >
                          {article.title}
                        </Link>
                        {article.isManual ? (
                          <span className="rounded-card bg-accent-tint px-2 py-0.5 text-meta text-accent">
                            {copy.manualBadge}
                          </span>
                        ) : null}
                      </div>
                      <p className="truncate text-meta text-tertiary">/{article.slug}</p>
                    </td>
                    <td className="px-4 py-3 text-secondary">{article.projectName}</td>
                    <td className="px-4 py-3 text-secondary">{copy.status[article.status]}</td>
                    <td className="px-4 py-3 text-secondary">{formatDate(article.createdAt)}</td>
                    <td className="px-4 py-3 text-secondary">
                      {formatDate(article.publishedAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {article.isManual ? (
                        <button
                          type="button"
                          onClick={() => void removeArticle(article)}
                          disabled={busy}
                          className="inline-flex min-h-11 items-center justify-center rounded-card border border-danger-border bg-surface px-4 text-control text-danger hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                        >
                          {copy.deleteCta}
                        </button>
                      ) : (
                        <span className="text-meta text-tertiary">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data.pages > 1 ? (
          <nav className="flex flex-wrap items-center gap-2" aria-label={copy.heading}>
            <button
              type="button"
              onClick={() => setPage(Math.max(1, data.page - 1))}
              disabled={data.page <= 1 || busy}
              className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
            >
              {copy.prevPage}
            </button>
            {pageWindow(data.page, data.pages).map((slot, index) =>
              slot === 'gap' ? (
                <span key={`gap-${String(index)}`} className="px-1 text-caption text-tertiary">
                  …
                </span>
              ) : (
                <button
                  key={slot}
                  type="button"
                  onClick={() => setPage(slot)}
                  aria-label={fill(copy.pageLabel, { page: slot })}
                  aria-current={slot === data.page ? 'page' : undefined}
                  className={
                    slot === data.page
                      ? 'inline-flex min-h-11 items-center justify-center rounded-card border border-subtle bg-surface-key px-3 text-control text-primary shadow-[inset_0_2px_0_var(--color-accent)] focus-visible:outline-accent'
                      : 'inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-3 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent'
                  }
                >
                  {slot}
                </button>
              ),
            )}
            <button
              type="button"
              onClick={() => setPage(Math.min(data.pages, data.page + 1))}
              disabled={data.page >= data.pages || busy}
              className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
            >
              {copy.nextPage}
            </button>
          </nav>
        ) : null}

        <p className="text-caption text-tertiary">{copy.deleteHint}</p>
      </section>
    </div>
  );
}
