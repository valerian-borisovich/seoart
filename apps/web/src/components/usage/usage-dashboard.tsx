'use client';

import { useCallback, useEffect, useState } from 'react';

import Link from 'next/link';

import {
  averagePerArticle,
  barPercent,
  countArticles,
  formatCostUsd,
  formatDay,
  formatTokens,
} from '@/lib/usage-view';

/** Строка «по шагам» / «по моделям» из /api/usage. */
export interface UsageStepRow {
  step?: string;
  model?: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  clientCostUsd: number;
  calls: number;
}

/** Точка «по дням». */
export interface UsageDayRow {
  date: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  clientCostUsd: number;
  articles: number;
}

/** Статья из /api/usage. */
export interface UsageArticleRow {
  id: string;
  projectId: string;
  slug: string;
  title: string;
  projectName: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  clientCostUsd: number;
  publishedAt: string | null;
}

export interface UsageTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  clientCostUsd: number;
  calls: number;
  articles: number;
}

export interface UsageData {
  period: { days: number; from: string; to: string };
  totals: UsageTotals;
  byStep: UsageStepRow[];
  byModel: UsageStepRow[];
  byDay: UsageDayRow[];
  articles: UsageArticleRow[];
}

const PERIODS: Array<7 | 30 | 90> = [7, 30, 90];

interface Props {
  /** Копии интерфейса из i18n: клиент не тянет словарь сам. */
  copy: {
    periodLabel: string;
    periods: Record<'7' | '30' | '90', string>;
    projectLabel: string;
    projectAll: string;
    kpi: {
      totalTokens: string;
      promptTokens: string;
      completionTokens: string;
      cost: string;
      articles: string;
      averagePerArticle: string;
    };
    byDay: { heading: string; tokens: string; cost: string };
    byStep: { heading: string; step: string; promptTokens: string; completionTokens: string; cost: string; calls: string; empty: string };
    byModel: { heading: string; model: string; promptTokens: string; completionTokens: string; cost: string; calls: string; empty: string };
    articles: { heading: string; title: string; project: string; tokens: string; cost: string; date: string; empty: string };
    /** Пояснение под KPI «Стоимость»: откуда берётся цена для клиента. */
    costNote: string;
    empty: string;
  };
  projects: Array<{ id: string; name: string }>;
}

/**
 * Дашборд статистики: переключатели периода (7/30/90) и проекта, KPI,
 * CSS-столбики по дням, таблицы по шагам и моделям, список статей.
 * Данные — из /api/usage; ошибка загрузки не ломает страницу.
 */
export function UsageDashboard({ copy, projects }: Props) {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [project, setProject] = useState<string>('all');
  const [data, setData] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      const response = await fetch(
        `/api/usage?days=${days}&project=${encodeURIComponent(project)}`,
        { cache: 'no-store' },
      );
      if (!response.ok) {
        throw new Error(`status ${response.status}`);
      }
      const parsed = (await response.json()) as UsageData;
      setData(parsed);
    } catch {
      setData(null);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [days, project]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = data?.totals ?? null;
  const maxDayTokens = data !== null ? Math.max(...data.byDay.map((row) => row.promptTokens + row.completionTokens), 0) : 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-6">
        <div className="space-y-1">
          <p className="text-caption text-secondary">{copy.periodLabel}</p>
          <div className="flex gap-1" role="group" aria-label={copy.periodLabel}>
            {PERIODS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setDays(value)}
                aria-pressed={days === value}
                className={
                  days === value
                    ? 'inline-flex min-h-11 items-center justify-center rounded-card border border-subtle bg-surface-key px-4 text-control text-primary shadow-[inset_0_2px_0_var(--color-accent)] focus-visible:outline-accent'
                    : 'inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent'
                }
              >
                {copy.periods[String(value) as '7' | '30' | '90']}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-caption text-secondary" htmlFor="usage-project">
            {copy.projectLabel}
          </label>
          <select
            id="usage-project"
            value={project}
            onChange={(event) => setProject(event.target.value)}
            className="h-10 rounded-field border border-field bg-surface px-3 text-control text-primary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          >
            <option value="all">{copy.projectAll}</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">…</p>
      ) : failed || data === null ? (
        <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">{copy.empty}</p>
      ) : null}

      {data !== null && totals !== null ? (
        <>
          <dl className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <KpiCard label={copy.kpi.totalTokens} value={formatTokens(totals.totalTokens)} />
            <KpiCard label={copy.kpi.promptTokens} value={formatTokens(totals.promptTokens)} />
            <KpiCard label={copy.kpi.completionTokens} value={formatTokens(totals.completionTokens)} />
            <KpiCard label={copy.kpi.cost} value={formatCostUsd(totals.clientCostUsd)} />
            <KpiCard label={copy.kpi.articles} value={String(countArticles(totals.articles))} />
            <KpiCard
              label={copy.kpi.averagePerArticle}
              value={formatTokens(
                averagePerArticle(totals.totalTokens, countArticles(totals.articles)),
              )}
            />
          </dl>
          <p className="-mt-2 text-caption text-secondary">{copy.costNote}</p>

          <section className="space-y-3">
            <h2 className="text-item-title">{copy.byDay.heading}</h2>
            {data.byDay.length === 0 ? (
              <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">—</p>
            ) : (
              <div className="rounded-card border border-subtle p-4">
                <div className="flex h-40 items-end gap-[3px]">
                  {data.byDay.map((row) => {
                    const tokens = row.promptTokens + row.completionTokens;
                    return (
                      <div
                        key={row.date}
                        className="group relative flex-1 rounded-t-card bg-primary"
                        style={{ height: `${Math.max(barPercent(tokens, maxDayTokens), tokens > 0 ? 4 : 0)}%` }}
                        title={`${formatDay(row.date)} — ${formatTokens(tokens)} ${copy.byDay.tokens} · ${formatCostUsd(row.clientCostUsd)}`}
                      />
                    );
                  })}
                </div>
                <div className="mt-2 flex justify-between font-mono text-meta text-tertiary">
                  <span>{formatDay(data.byDay[0]?.date)}</span>
                  <span>{formatDay(data.byDay[data.byDay.length - 1]?.date)}</span>
                </div>
              </div>
            )}
          </section>

          <BreakdownTable
            heading={copy.byStep.heading}
            nameLabel={copy.byStep.step}
            nameOf={(row) => row.step ?? '—'}
            promptLabel={copy.byStep.promptTokens}
            completionLabel={copy.byStep.completionTokens}
            costLabel={copy.byStep.cost}
            callsLabel={copy.byStep.calls}
            rows={data.byStep}
            empty={copy.byStep.empty}
          />

          <BreakdownTable
            heading={copy.byModel.heading}
            nameLabel={copy.byModel.model}
            nameOf={(row) => row.model ?? '—'}
            promptLabel={copy.byModel.promptTokens}
            completionLabel={copy.byModel.completionTokens}
            costLabel={copy.byModel.cost}
            callsLabel={copy.byModel.calls}
            rows={data.byModel}
            empty={copy.byModel.empty}
          />

          <section className="space-y-3">
            <h2 className="text-item-title">{copy.articles.heading}</h2>
            {data.articles.length === 0 ? (
              <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
                {copy.articles.empty}
              </p>
            ) : (
              <ul className="divide-y divide-subtle rounded-card border border-subtle">
                {data.articles.map((article) => (
                  <li key={article.id} className="grid gap-2 p-4 sm:grid-cols-[1fr_auto_auto_auto] sm:items-baseline">
                    <div className="min-w-0 space-y-0.5">
                      <p className="truncate text-item-body text-primary">
                        <Link
                          href={`/app/projects/${article.projectId}/articles/${article.id}`}
                          className="underline decoration-strong underline-offset-2 hover:text-secondary"
                        >
                          {article.title}
                        </Link>
                      </p>
                      <p className="truncate text-caption text-tertiary">{article.projectName}</p>
                    </div>
                    <span className="text-caption text-tertiary">{formatTokens(article.promptTokens + article.completionTokens)}</span>
                    <span className="text-caption text-tertiary">{formatCostUsd(article.clientCostUsd)}</span>
                    <span className="text-caption text-tertiary">{formatDay(article.publishedAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card border border-subtle p-4">
      <dt className="text-caption text-secondary">{label}</dt>
      <dd className="mt-1 text-item-title text-primary">{value}</dd>
    </div>
  );
}

function BreakdownTable({
  heading,
  nameLabel,
  nameOf,
  promptLabel,
  completionLabel,
  costLabel,
  callsLabel,
  rows,
  empty,
}: {
  heading: string;
  nameLabel: string;
  nameOf: (row: UsageStepRow) => string;
  promptLabel: string;
  completionLabel: string;
  costLabel: string;
  callsLabel: string;
  rows: UsageStepRow[];
  empty: string;
}) {
  if (rows.length === 0) {
    return (
      <section className="space-y-3">
        <h2 className="text-item-title">{heading}</h2>
        <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">{empty}</p>
      </section>
    );
  }
  return (
    <section className="space-y-3">
      <h2 className="text-item-title">{heading}</h2>
      <div className="overflow-x-auto rounded-card border border-subtle">
        <table className="w-full text-caption">
          <thead>
            <tr className="border-b border-strong bg-surface-sunken text-left text-secondary">
              <th className="px-4 py-3">{nameLabel}</th>
              <th className="px-4 py-3 text-right">{promptLabel}</th>
              <th className="px-4 py-3 text-right">{completionLabel}</th>
              <th className="px-4 py-3 text-right">{costLabel}</th>
              <th className="px-4 py-3 text-right">{callsLabel}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={`${nameOf(row)}-${index}`} className="border-b border-subtle last:border-0 hover:bg-surface-hover">
                <td className="px-4 py-3 text-primary">{nameOf(row)}</td>
                <td className="px-4 py-3 text-right text-secondary">{formatTokens(row.promptTokens)}</td>
                <td className="px-4 py-3 text-right text-secondary">{formatTokens(row.completionTokens)}</td>
                <td className="px-4 py-3 text-right text-secondary">{formatCostUsd(row.clientCostUsd)}</td>
                <td className="px-4 py-3 text-right text-secondary">{row.calls}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
