'use client';

/**
 * Клиентская форма инструмента: React state, без внешних библиотек.
 * Все 10 инструментов — через этот компонент: конфиг `fields` + `run` из
 * `lib/tools`. Broken Link Checker — единственный, кто ходит в API.
 */

import { useState } from 'react';

import { checkCanonical } from '@/lib/tools/canonical';
import { generateMetaDescriptions, generateTitles, TITLE_MAX, DESCRIPTION_MAX } from '@/lib/tools/meta';
import { generateRobots, validateRobots } from '@/lib/tools/robots';
import { extractSitemapUrls } from '@/lib/tools/sitemap';
import { estimateKeywordDifficulty } from '@/lib/tools/keyword';
import { generateArticleSchema, generateFaqSchema, generateQaSchema, scriptTag } from '@/lib/tools/schema';

export interface ToolRunResult {
  /** Текст результата (для textarea) — для текстовых инструментов. */
  readonly text?: string;
  /** Список строк (для списков). */
  readonly lines?: string[];
  /** Ошибка на русском/английском — как передана. */
  readonly error?: string;
}

export interface ToolConfig {
  readonly slug: string;
  /** Сколько полей в форме. */
  readonly fieldCount: number;
  /** Вычислить результат по значениям полей (в порядке `fields`). Может быть async. */
  readonly run: ToolRunFn;
}

/** run может быть sync или async: тип на обеих позициях. */
export type ToolRunFn = (values: string[]) => ToolRunResult | Promise<ToolRunResult>;

/** Конфиги всех 10 инструментов: slug → run. */
export const TOOL_CONFIGS: Record<string, ToolConfig> = {
  'faq-schema-generator': {
    slug: 'faq-schema-generator',
    fieldCount: 1,
    run: (values) => {
      const result = generateFaqSchema(values[0] ?? '');
      if (!result.ok) {
        return { error: result.error };
      }
      return { text: scriptTag(result.value) };
    },
  },
  'qa-schema-generator': {
    slug: 'qa-schema-generator',
    fieldCount: 1,
    run: (values) => {
      const result = generateQaSchema(values[0] ?? '');
      if (!result.ok) {
        return { error: result.error };
      }
      return { text: scriptTag(result.value) };
    },
  },
  'article-schema-generator': {
    slug: 'article-schema-generator',
    fieldCount: 7,
    run: (values) => {
      const result = generateArticleSchema({
        title: values[0] ?? '',
        description: values[1],
        author: values[2],
        publisher: values[3],
        datePublished: values[4],
        image: values[5],
        url: values[6],
      });
      if (!result.ok) {
        return { error: result.error };
      }
      return { text: scriptTag(result.value) };
    },
  },
  'canonical-checker': {
    slug: 'canonical-checker',
    fieldCount: 1,
    run: (values) => {
      const html = values[0] ?? '';
      const result = checkCanonical(html);
      const lines: string[] = [];
      lines.push(`Canonical tags found: ${result.count}`);
      for (const item of result.values) {
        lines.push(`  href="${item.href}" absolute=${item.absolute}`);
      }
      if (result.issues.length === 0) {
        lines.push('Status: OK — one absolute canonical.');
      } else {
        lines.push('Issues:');
        for (const issue of result.issues) {
          lines.push(`  - ${issue}`);
        }
      }
      return { lines };
    },
  },
  'robots-txt-generator': {
    slug: 'robots-txt-generator',
    fieldCount: 3,
    run: (values) => {
      const userAgents = (values[0] ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
      const disallowPath = (values[1] ?? '').trim();
      const sitemap = (values[2] ?? '').trim();
      const generated = generateRobots({ userAgents, disallowPath, sitemap });

      // Также валидируем сгенерированный файл: честная самопроверка.
      const issues = validateRobots(generated);
      const lines = [generated, '', `Validation issues: ${issues.length === 0 ? 'none' : issues.map((issue) => issue.code).join(', ')}`];
      return { lines };
    },
  },
  'meta-description-generator': {
    slug: 'meta-description-generator',
    fieldCount: 2,
    run: (values) => {
      const keyword = (values[0] ?? '').trim();
      const benefit = (values[1] ?? '').trim();
      if (keyword === '') {
        return { error: 'empty_keyword' };
      }
      const out = generateMetaDescriptions(keyword, benefit);
      const lines = out.map((item) => `${item.text}  [${item.length}/${DESCRIPTION_MAX}]`);
      return { lines };
    },
  },
  'seo-title-generator': {
    slug: 'seo-title-generator',
    fieldCount: 2,
    run: (values) => {
      const keyword = (values[0] ?? '').trim();
      const brand = (values[1] ?? '').trim();
      if (keyword === '') {
        return { error: 'empty_keyword' };
      }
      const out = generateTitles(keyword, brand);
      const lines = out.map((item) => `${item.text}  [${item.length}/${TITLE_MAX}]`);
      return { lines };
    },
  },
  'sitemap-url-extractor': {
    slug: 'sitemap-url-extractor',
    fieldCount: 1,
    run: (values) => {
      const xml = values[0] ?? '';
      const urls = extractSitemapUrls(xml);
      if (urls.length === 0) {
        return { error: 'no_urls_found' };
      }
      return { lines: [`Found ${urls.length} URL(s):`, ...urls] };
    },
  },
  'broken-link-checker': {
    slug: 'broken-link-checker',
    fieldCount: 1,
    run: async (values) => {
      const urls = values[0] ?? '';
      if (urls.trim() === '') {
        return { error: 'empty' };
      }
      const res = await fetch('/api/tools/broken-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
        return { error: body.detail ?? body.error ?? `HTTP ${res.status}` };
      }
      const data = (await res.json()) as { results: Array<{ url: string; status: number; ok: boolean; error?: string }> };
      const lines = data.results.map((item) => {
        const statusText = item.status === -1 ? `error: ${item.error ?? 'network'}` : `HTTP ${item.status}`;
        return `${item.ok ? 'OK  ' : 'FAIL'}  ${statusText}  ${item.url}`;
      });
      return { lines };
    },
  },
  'keyword-difficulty-checker': {
    slug: 'keyword-difficulty-checker',
    fieldCount: 1,
    run: (values) => {
      const keyword = (values[0] ?? '').trim();
      if (keyword === '') {
        return { error: 'empty_keyword' };
      }
      const result = estimateKeywordDifficulty(keyword);
      const lines = [
        `Score: ${result.score}/100 (${result.level})`,
        'Reasons:',
        ...result.reasons.map((reason) => `  - ${reason}`),
        '',
        'Note: heuristic on the word itself, not on SERP/backlink data.',
      ];
      return { lines };
    },
  },
};

export interface ToolClientProps {
  readonly slug: string;
  readonly fields: Array<{ readonly label: string; readonly placeholder: string }>;
  readonly runLabel: string;
  readonly resultLabel: string;
  readonly disclaimer?: string;
}

export function ToolClient({ slug, fields, runLabel, resultLabel, disclaimer }: ToolClientProps) {
  const config = TOOL_CONFIGS[slug];
  const [values, setValues] = useState<string[]>(() => fields.map(() => ''));
  const [result, setResult] = useState<ToolRunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (config === undefined) {
    return <p>Unknown tool: {slug}</p>;
  }

  const onChange = (index: number, value: string) => {
    const next = values.slice();
    next[index] = value;
    setValues(next);
  };

  const onRun = async () => {
    setRunning(true);
    setError(null);
    try {
      const outcome = await config.run(values);
      setResult(outcome);
      if (outcome.error !== undefined) {
        setError(outcome.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'unknown_error');
    } finally {
      setRunning(false);
    }
  };

  const resultText =
    result === null
      ? ''
      : result.lines !== undefined
        ? result.lines.join('\n')
        : result.text ?? '';

  return (
    <div className="space-y-6">
      {disclaimer !== undefined ? (
        <p className="rounded-card border border-warning-border bg-warning-bg px-4 py-3 text-item-body text-warning">
          {disclaimer}
        </p>
      ) : null}

      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void onRun();
        }}
      >
        {fields.map((field, index) => (
          <label key={field.label} className="block space-y-1">
            <span className="text-caption text-secondary">{field.label}</span>
            <textarea
              value={values[index] ?? ''}
              onChange={(event) => onChange(index, event.target.value)}
              placeholder={field.placeholder}
              rows={field.placeholder.includes('\n') ? 5 : 2}
              className="w-full rounded-field border border-field bg-surface px-3 py-2 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
            />
          </label>
        ))}

        <button
          type="submit"
          disabled={running}
          className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-5 text-control text-accent-contrast hover:bg-accent-hover active:bg-accent-active focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-disabled"
        >
          {running ? '…' : runLabel}
        </button>
      </form>

      {error !== null ? (
        <p className="rounded-card border border-danger-border bg-danger-bg px-4 py-3 text-item-body text-danger">{error}</p>
      ) : null}

      {resultText !== '' ? (
        <div className="space-y-2">
          <h2 className="text-caption text-secondary">{resultLabel}</h2>
          <pre className="overflow-auto rounded-card border border-subtle bg-surface-sunken p-4 font-mono text-caption text-primary">
            {resultText}
          </pre>
        </div>
      ) : null}
    </div>
  );
}
