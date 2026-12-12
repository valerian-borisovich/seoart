/**
 * Шаг `fact-check`: сверка статьи с источниками.
 *
 * Модель НЕ возвращает исправленную статью: на слабых и бесплатных моделях
 * длинный ответ обрезается, и вместе с обрезком терялся весь текст. Вместо
 * этого модель возвращает только список правок и цитаты, а правки к исходному
 * markdown применяем сами, детерминированно:
 *
 * 1. `original` правки — точная подстрока исходного текста; не нашли её —
 *    правку игнорируем, статью не трогаем.
 * 2. Заменяем **первое** вхождение: правка минимальна и предсказуема,
 *    повторения той же фразы в других местах остаются как есть.
 * 3. Правка — короткая фраза, а не абзац: не больше
 *    `FACT_CHECK_MAX_CORRECTIONS` штук, `original` и `replacement` — не длиннее
 *    `FACT_CHECK_MAX_EDIT_CHARS` символов. Пустой `replacement` — удаление
 *    фрагмента. Если применённые правки съедают больше половины слов
 *    (`FACT_CHECK_MIN_KEEP_RATIO`), они откатываются целиком.
 * 4. Пустой ответ, битый JSON или ответ не по схеме — шаг всё равно успешен:
 *    markdown остаётся исходным, правок и цитат нет. Ошибки «стало слишком
 *    мало текста» больше нет: текст модели в статью не попадает физически.
 *    Ошибки другого рода (лимит запросов, отмена, настройка модели) — наружу.
 * 5. Цитаты только из нашего списка источников: ссылка, которой нет в
 *    `research`, — галлюцинация модели, такая цитата отбрасывается.
 */

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import {
  factCheckArtifactSchema,
  type Citation,
  type FactCheckArtifact,
  type ResearchSource,
} from '../artifacts';
import { buildFactCheckPrompt } from '../prompts';
import { defineSchema, objectSchema, optionalSchema, type Output, type Schema } from '../schema';
import { collapseInline, countWords, dedupe, truncate } from '../text';
import { STEP_DEFAULT_MODEL, defineStep, type PipelineDeps, type StepResult } from '../types';
import { normalizeArticleMarkdown } from './write';
import type { LlmUsage, ModelAlias } from '../../llm';

/** Доля слов, ниже которой правки считаются «съеданием статьи»: откатываем их все. */
export const FACT_CHECK_MIN_KEEP_RATIO = 0.5;

/** Сколько правок модель имеет право прислать: лишние отбрасываются. */
export const FACT_CHECK_MAX_CORRECTIONS = 25;

/** `original` короче этого — правка слишком общая («не» → «ни»), игнорируем. */
export const FACT_CHECK_MIN_ORIGINAL_CHARS = 3;

/** Потолок длины `original` и `replacement`: правим фразы, а не абзацы. */
export const FACT_CHECK_MAX_EDIT_CHARS = 2000;

export interface FactCheckInput {
  readonly language: string;
  readonly markdown: string;
  readonly sources: readonly ResearchSource[];
  readonly model?: ModelAlias;
  /** Потолок длины ответа: по умолчанию `LLM_MAX_OUTPUT_TOKENS['fact-check']`. */
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

/** Одна правка из ответа модели. */
export interface RawCorrection {
  readonly original: string;
  readonly replacement: string;
  readonly reason?: string;
}

/** Одна цитата из ответа модели: адрес проверим напринадлежность источникам. */
interface RawCitation {
  readonly url: string;
  readonly quote?: string;
}

/** Массив «как придётся»: не-массив пустой, кривые записи пропускаются. */
function tolerantArraySchema<T>(item: Schema<T | undefined>): Schema<T[]> {
  return defineSchema((data, path) => {
    if (!Array.isArray(data)) {
      return [];
    }
    const result: T[] = [];
    for (const [index, entry] of data.entries()) {
      const parsed = item.validate(entry, `${path}[${String(index)}]`);
      if (parsed !== undefined) {
        result.push(parsed);
      }
    }
    return result;
  });
}

const rawCorrectionSchema: Schema<RawCorrection | undefined> = defineSchema((data) => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return undefined;
  }
  const record = data as Record<string, unknown>;
  const original = typeof record.original === 'string' ? record.original.trim() : '';
  const replacement = typeof record.replacement === 'string' ? record.replacement.trim() : '';
  if (
    original === '' ||
    original.length > FACT_CHECK_MAX_EDIT_CHARS ||
    replacement.length > FACT_CHECK_MAX_EDIT_CHARS
  ) {
    return undefined;
  }
  const reason = typeof record.reason === 'string' ? collapseInline(record.reason) : undefined;
  return reason === undefined ? { original, replacement } : { original, replacement, reason };
});

const rawCitationSchema: Schema<RawCitation | undefined> = defineSchema((data) => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return undefined;
  }
  const record = data as Record<string, unknown>;
  const url = typeof record.url === 'string' ? record.url.trim() : '';
  if (url === '' || url.length > 2048) {
    return undefined;
  }
  const quote = typeof record.quote === 'string' ? record.quote : undefined;
  return quote === undefined ? { url } : { url, quote };
});

/**
 * Ответ модели: `{corrections, citations}` — текста статьи здесь нет намеренно.
 * Схема терпимая: отсутствие полей означает пустые списки, кривая запись внутри
 * списка пропускается, а не роняет шаг из-за чужой опечатки в JSON.
 */
export const rawFactCheckSchema = objectSchema({
  corrections: optionalSchema(tolerantArraySchema(rawCorrectionSchema)),
  citations: optionalSchema(tolerantArraySchema(rawCitationSchema)),
});

/**
 * Оставить только цитаты по адресам из `sources` и только непротиворечивые.
 * Возвращает также адреса, которые модель придумала, — их видно в журнале.
 */
export function keepKnownCitations(
  citations: readonly { readonly url: string; readonly quote?: string }[],
  sources: readonly ResearchSource[],
): { readonly citations: Citation[]; readonly rejected: string[] } {
  const known = new Set(sources.map((source) => source.url));
  const accepted: Citation[] = [];
  const seen = new Set<string>();
  const rejected: string[] = [];

  for (const citation of citations) {
    if (!known.has(citation.url)) {
      rejected.push(citation.url);
      continue;
    }
    if (seen.has(citation.url)) {
      continue;
    }
    seen.add(citation.url);
    // 600 символов — потолок `quote` в артефакте: цитата длиннее не должна
    // ронять шаг, поэтому обрезаем здесь, а не ловим ошибку схемы на выходе.
    accepted.push({ url: citation.url, quote: truncate(citation.quote ?? '', 600) });
  }

  return { citations: accepted, rejected };
}

/** Правка, готовая к применению: точная подстрока и замена. */
export interface CorrectionEdit {
  readonly original: string;
  readonly replacement: string;
}

export interface AppliedCorrections<E extends CorrectionEdit> {
  readonly markdown: string;
  /** Правки, реально применённые, в порядке применения. */
  readonly applied: readonly E[];
  /** `original` правок, которые не применились (не нашли, слишком короткие, сверх лимита). */
  readonly ignored: readonly string[];
  /** `true`, если правки съедали слишком много текста и были откачены целиком. */
  readonly rolledBack: boolean;
}

/**
 * Применить правки к markdown детерминированно: только точные вхождения
 * `original`, заменяется всегда первое из них. Правки применяются по порядку
 * массива, каждая — к результату предыдущих. Никакого «исправленного текста
 * от модели» здесь нет и быть не может: трогается только то, что совпало.
 */
export function applyCorrections<E extends CorrectionEdit>(
  markdown: string,
  corrections: readonly E[],
): AppliedCorrections<E> {
  const applied: E[] = [];
  const ignored: string[] = [];
  let current = markdown;

  for (const [index, correction] of corrections.entries()) {
    if (index >= FACT_CHECK_MAX_CORRECTIONS) {
      ignored.push(correction.original);
      continue;
    }
    const { original } = correction;
    if (
      original.length < FACT_CHECK_MIN_ORIGINAL_CHARS ||
      original.length > FACT_CHECK_MAX_EDIT_CHARS
    ) {
      ignored.push(original);
      continue;
    }
    const at = current.indexOf(original);
    if (at === -1) {
      ignored.push(original);
      continue;
    }
    current =
      current.slice(0, at) + correction.replacement + current.slice(at + original.length);
    applied.push(correction);
  }

  const wordsBefore = countWords(markdown);
  if (wordsBefore > 0 && countWords(current) < wordsBefore * FACT_CHECK_MIN_KEEP_RATIO) {
    return { markdown, applied: [], ignored: corrections.map((c) => c.original), rolledBack: true };
  }
  return { markdown: current, applied, ignored, rolledBack: false };
}

function describeEdit(edit: RawCorrection): string {
  const replacement = edit.replacement === '' ? '(фрагмент удалён)' : edit.replacement;
  const reason = edit.reason === undefined || edit.reason === '' ? '' : ` — ${edit.reason}`;
  return truncate(`«${collapseInline(edit.original)}» → «${collapseInline(replacement)}»${reason}`, 400);
}

function describeIgnored(ignored: readonly string[]): string {
  const shown = ignored.slice(0, 3).map((original) => `«${collapseInline(original)}»`);
  const suffix = ignored.length > shown.length ? ` и ещё ${String(ignored.length - shown.length)}` : '';
  return truncate(
    `Правки не применены (фрагмент не найден в тексте, слишком короткий или сверх лимита): ${shown.join(', ')}${suffix}`,
    400,
  );
}

export async function runFactCheck(
  input: FactCheckInput,
  deps: PipelineDeps,
): Promise<StepResult<FactCheckArtifact>> {
  const prompt = buildFactCheckPrompt({
    language: input.language,
    markdown: input.markdown,
    sources: input.sources,
  });

  let answer: Output<typeof rawFactCheckSchema> | undefined;
  const usage: LlmUsage[] = [];
  try {
    const response = await deps.llm.generateStructured(
      {
        prompt: prompt.prompt,
        system: prompt.system,
        model: input.model ?? STEP_DEFAULT_MODEL['fact-check'],
        temperature: 0.2,
        maxTokens: input.maxTokens ?? LLM_MAX_OUTPUT_TOKENS['fact-check'],
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      },
      rawFactCheckSchema,
    );
    answer = response.object;
    usage.push(response.usage);
  } catch (error) {
    // Пустой ответ, битый JSON или ответ не по схеме — слабая модель, а не
    // поломка генерации: оставляем статью без правок. Лимит запросов, отмена
    // и кривые настройки — наружу, их должен видеть воркер.
    if (!(error instanceof AppError) || error.code !== 'external_service_error') {
      throw error;
    }
  }

  const edits = applyCorrections<RawCorrection>(input.markdown, answer?.corrections ?? []);
  const markdown = normalizeArticleMarkdown(edits.markdown);

  const { citations, rejected } = keepKnownCitations(answer?.citations ?? [], input.sources);

  const notes: string[] = [];
  if (edits.rolledBack) {
    notes.push('Правки модели съедали больше половины статьи — статья оставлена без изменений');
  } else {
    for (const edit of edits.applied) {
      notes.push(describeEdit(edit));
    }
    if (edits.ignored.length > 0) {
      notes.push(describeIgnored(edits.ignored));
    }
  }
  if (rejected.length > 0) {
    notes.push(`Отброшены цитаты по неизвестным адресам: ${rejected.join(', ')}`);
  }
  const corrections = dedupe(notes).slice(0, FACT_CHECK_MAX_CORRECTIONS);

  const artifact: FactCheckArtifact = { markdown, citations, corrections };
  return { artifact: factCheckArtifactSchema.parse(artifact), usage };
}

export const factCheckStep = defineStep<FactCheckInput, FactCheckArtifact>({
  name: 'fact-check',
  model: STEP_DEFAULT_MODEL['fact-check'],
  output: factCheckArtifactSchema,
  run: runFactCheck,
});
