'use client';

/**
 * Клиентская форма инструмента: React state, без внешних библиотек.
 * Все 10 инструментов — через этот компонент: конфиг `fields` + `run` из
 * `lib/tools`. Broken Link Checker — единственный, кто ходит в API.
 *
 * Строки вывода не хардкодим: `run` получает `output` — локализованный кусок
 * словаря `lib/tools-copy` (подписи + тексты по кодам) и подставляет в шаблоны
 * данные. Сами данные (href, HTTP-статусы, JSON-LD, URL) не переводим.
 */

import { useState } from 'react';

import { checkCanonical } from '@/lib/tools/canonical';
import { generateMetaDescriptions, generateTitles, TITLE_MAX, DESCRIPTION_MAX } from '@/lib/tools/meta';
import { generateRobots, validateRobots } from '@/lib/tools/robots';
import { extractSitemapUrls } from '@/lib/tools/sitemap';
import { estimateKeywordDifficulty } from '@/lib/tools/keyword';
import { generateArticleSchema, generateFaqSchema, generateQaSchema, scriptTag } from '@/lib/tools/schema';
import type { ToolErrorCode, ToolOutputCopy } from '@/lib/tools-copy';

export interface ToolRunResult {
  /** Текст результата (для textarea) — для текстовых инструментов. */
  readonly text?: string;
  /** Список строк (для списков). */
  readonly lines?: string[];
  /** Код ошибки: наружу уходит текст из `output.errors.run[code]`, не сам код. */
  readonly error?: ToolErrorCode;
  /** Значения для шаблона сообщения об ошибке (`{detail}`, `{status}`). */
  readonly errorValues?: Readonly<Record<string, string | number>>;
}

export interface ToolConfig {
  readonly slug: string;
  /** Сколько полей в форме. */
  readonly fieldCount: number;
  /**
   * Вычислить результат по значениям полей (в порядке `fields`) и подписям
   * локализованного вывода. Может быть async.
   */
  readonly run: ToolRunFn;
}

/** run может быть sync или async: тип на обеих позициях. */
export type ToolRunFn = (values: string[], output: ToolOutputCopy) => ToolRunResult | Promise<ToolRunResult>;

/** Подставить данные в шаблон словаря: `'Найдено URL: {count}'` → `'Найдено URL: 3'`. */
function fill(template: string, values?: Readonly<Record<string, string | number>>): string {
  if (values === undefined) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

/**
 * Подпись по коду из словаря, когда тип источника — широкая `string`
 * (`checkCanonical().issues`, `detail` из API). Неизвестный код оставляем как
 * есть: сочинять текст за словарём честнее, чем показать пустую строку.
 */
function labelByCode(codes: Readonly<Record<string, string>>, code: string): string {
  return Object.entries(codes).find(([key]) => key === code)?.[1] ?? code;
}

/** `ToolResult.error` из schema.ts наружу — `string`; приводим к нашему союзу кодов. */
function schemaErrorCode(code: string): ToolErrorCode {
  switch (code) {
    case 'invalid_pairs':
    case 'expected_single_pair':
    case 'empty_title':
    case 'title_too_long':
    case 'bad_date':
      return code;
    default:
      return 'unknown_error';
  }
}

/** Ошибка /api/tools/broken-links: её коды → коды и значения для словаря. */
function brokenLinkError(
  status: number,
  body: { readonly error?: string; readonly detail?: string },
  output: ToolOutputCopy,
): ToolRunResult {
  if (status === 401 || body.error === 'unauthorized') {
    return { error: 'unauthorized' };
  }
  if (body.error === 'invalid_url') {
    return { error: 'invalid_url', errorValues: { detail: localizeUrlDetail(body.detail, output) } };
  }
  if (body.error === 'empty' || body.error === 'too_many') {
    return { error: body.error };
  }
  return { error: 'http_status', errorValues: { status } };
}

/** `detail` API — это «URL: причина» (или одна причина). Причину — словарём отказов URL. */
function localizeUrlDetail(detail: string | undefined, output: ToolOutputCopy): string {
  if (detail === undefined || detail === '') {
    return '';
  }
  const separator = detail.lastIndexOf(': ');
  if (separator === -1) {
    return labelByCode(output.errors.url, detail);
  }
  return `${detail.slice(0, separator)}: ${labelByCode(output.errors.url, detail.slice(separator + 2))}`;
}

/** Конфиги всех 10 инструментов: slug → run. */
export const TOOL_CONFIGS: Record<string, ToolConfig> = {
  'faq-schema-generator': {
    slug: 'faq-schema-generator',
    fieldCount: 1,
    run: (values) => {
      const result = generateFaqSchema(values[0] ?? '');
      if (!result.ok) {
        return { error: schemaErrorCode(result.error) };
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
        return { error: schemaErrorCode(result.error) };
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
        return { error: schemaErrorCode(result.error) };
      }
      return { text: scriptTag(result.value) };
    },
  },
  'canonical-checker': {
    slug: 'canonical-checker',
    fieldCount: 1,
    run: (values, output) => {
      const html = values[0] ?? '';
      const result = checkCanonical(html);
      const lines: string[] = [fill(output.result.canonicalFound, { count: result.count })];
      for (const item of result.values) {
        lines.push(`  href="${item.href}" absolute=${item.absolute}`);
      }
      if (result.issues.length === 0) {
        lines.push(output.result.canonicalStatusOk);
        return { lines };
      }
      lines.push(output.result.issues);
      for (const issue of result.issues) {
        lines.push(`  - ${labelByCode(output.errors.canonical, issue)}`);
      }
      return { lines };
    },
  },
  'robots-txt-generator': {
    slug: 'robots-txt-generator',
    fieldCount: 3,
    run: (values, output) => {
      const userAgents = (values[0] ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
      const disallowPath = (values[1] ?? '').trim();
      const sitemap = (values[2] ?? '').trim();
      const generated = generateRobots({ userAgents, disallowPath, sitemap });

      // Также валидируем сгенерированный файл: честная самопроверка.
      const issues = validateRobots(generated);
      if (issues.length === 0) {
        return { lines: [generated, '', output.result.validationOk] };
      }
      const codes = issues.map((issue) => output.errors.robots[issue.code]).join(', ');
      return { lines: [generated, '', fill(output.result.validationIssues, { codes })] };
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
    run: (values, output) => {
      const xml = values[0] ?? '';
      const urls = extractSitemapUrls(xml);
      if (urls.length === 0) {
        return { error: 'no_urls_found' };
      }
      return { lines: [fill(output.result.foundUrls, { count: urls.length }), ...urls] };
    },
  },
  'broken-link-checker': {
    slug: 'broken-link-checker',
    fieldCount: 1,
    run: async (values, output) => {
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
        return brokenLinkError(res.status, body, output);
      }
      const data = (await res.json()) as { results: Array<{ url: string; status: number; ok: boolean; error?: 'timeout' | 'network' | 'blocked' }> };
      const lines = data.results.map((item) => {
        const statusText =
          item.status === -1
            ? `${output.result.linkError}: ${item.error === 'timeout' ? output.result.timeout : item.error === 'blocked' ? output.result.blocked : output.result.network}`
            : `HTTP ${item.status}`;
        return `${item.ok ? 'OK  ' : 'FAIL'}  ${statusText}  ${item.url}`;
      });
      return { lines };
    },
  },
  'keyword-difficulty-checker': {
    slug: 'keyword-difficulty-checker',
    fieldCount: 1,
    run: (values, output) => {
      const keyword = (values[0] ?? '').trim();
      if (keyword === '') {
        return { error: 'empty_keyword' };
      }
      const result = estimateKeywordDifficulty(keyword);
      const level = output.result.level[result.level];
      const lines = [
        fill(output.result.score, { score: result.score, level }),
        ...(result.reasons.length === 0 ? [] : [output.result.reasons]),
        ...result.reasons.map((reason) => `  - ${output.errors.keyword[reason]}`),
        '',
        output.result.keywordNote,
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
  /** Подписи вывода и тексты ошибок для текущей локали (`toolsCopy[locale].output`). */
  readonly output: ToolOutputCopy;
}

/** Ошибка в состоянии компонента: код + значения для шаблона сообщения. */
interface ActiveError {
  readonly code: ToolErrorCode;
  readonly values?: Readonly<Record<string, string | number>>;
}

export function ToolClient({ slug, fields, runLabel, resultLabel, disclaimer, output }: ToolClientProps) {
  const config = TOOL_CONFIGS[slug];
  const [values, setValues] = useState<string[]>(() => fields.map(() => ''));
  const [result, setResult] = useState<ToolRunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<ActiveError | null>(null);

  if (config === undefined) {
    return <p>{fill(output.result.unknownTool, { slug })}</p>;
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
      const outcome = await config.run(values, output);
      setResult(outcome);
      if (outcome.error !== undefined) {
        setError({ code: outcome.error, values: outcome.errorValues });
      }
    } catch (err) {
      // Сообщение исключения — техническое и на английском: в UI идёт только код.
      console.error(`tool ${slug} failed`, err);
      setError({ code: 'unknown_error' });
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
        <p className="rounded-card border border-danger-border bg-danger-bg px-4 py-3 text-item-body text-danger">
          {fill(output.errors.run[error.code], error.values)}
        </p>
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
