/**
 * Шаг `meta`: поисковые метаданные, время чтения и безопасный HTML.
 *
 * Поля `metaTitle`/`metaDescription`/`tags` модель умеет писать лучше человека,
 * но обязана уложиться в лимиты сниппета (60 и 155 символов) — поэтому после
 * модели идёт детерминированная доводка: обрезка по границе слова, ключевик в
 * списке ключевых слов, slug из алфавита `SLUG_PATTERN`.
 *
 * Если модель недоступна или вернула мусор, все поля собираются из самого
 * текста: заголовок — первый заголовок markdown, описание — первый абзац,
 * теги — заголовки разделов. Статья не должна падать из-за мета-шага.
 *
 * `html` — результат `markdownToHtml`: там всё сырое экранировано, а теги
 * добавлены только наши (см. `../markdownToHtml`).
 */

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import { slugify } from '../../storage';
import { metaArtifactSchema, type MetaArtifact } from '../artifacts';
import { buildMetaPrompt } from '../prompts';
import { markdownToHtml } from '../markdownToHtml';
import { arraySchema, objectSchema, optionalSchema, stringSchema, type Output } from '../schema';
import { collapseInline, countWords, dedupe, firstParagraph, headlineOf, readingTimeMinutes, truncate } from '../text';
import { markdownHeadings } from './write';
import { STEP_DEFAULT_MODEL, defineStep, type PipelineDeps, type StepResult } from '../types';
import type { LlmUsage, ModelAlias } from '../../llm';

/** Лимиты сниппета: длиннее браузер обрежет, и обрезок выглядит хуже короткого текста. */
export const META_TITLE_MAX = 60;
export const META_DESCRIPTION_MAX = 155;
export const META_KEYWORDS_MAX = 8;
export const META_TAGS_MAX = 5;

export interface MetaInput {
  readonly language: string;
  readonly markdown: string;
  /** Подсказка заголовка из идеи или плана: она точнее, чем первый H2. */
  readonly headlineHint?: string;
  readonly keyword?: string;
  readonly brandName: string;
  readonly model?: ModelAlias;
  readonly wordsPerMinute?: number;
  /** Потолок длины ответа: по умолчанию `LLM_MAX_OUTPUT_TOKENS.meta`. */
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

/** Ответ модели: всё опционально, недосказанное достраиваем из текста. */
export const rawMetaSchema = objectSchema({
  headline: optionalSchema(stringSchema({ maxLength: 300 })),
  metaTitle: optionalSchema(stringSchema({ maxLength: 400 })),
  metaDescription: optionalSchema(stringSchema({ maxLength: 1000 })),
  metaKeywords: optionalSchema(arraySchema(stringSchema({ maxLength: 120 }))),
  tags: optionalSchema(arraySchema(stringSchema({ maxLength: 60 }))),
  slug: optionalSchema(stringSchema({ maxLength: 200 })),
});

export type RawMeta = Output<typeof rawMetaSchema>;

/** Заполнить поле: значение модели → значение по умолчанию, и обрезка по лимиту. */
function fill(value: string | undefined, fallback: string, maxLength: number): string {
  const candidate = collapseInline(value ?? '');
  return truncate(candidate === '' ? fallback : candidate, maxLength);
}

/** Slug из строки; если транслитерация не дала ничего — предсказуемая заглушка. */
export function metaSlug(value: string, fallback = 'article'): string {
  return slugify(value, 80) || fallback;
}

/** Теги из текста: первые заголовки разделов — они и есть темы статьи. */
function tagsFromMarkdown(markdown: string): string[] {
  return markdownHeadings(markdown).slice(0, META_TAGS_MAX).map((heading) => truncate(heading, 60));
}

export async function runMeta(
  input: MetaInput,
  deps: PipelineDeps,
): Promise<StepResult<MetaArtifact>> {
  const words = countWords(input.markdown);
  if (words === 0) {
    throw new AppError('validation_error', 'Невозможно собрать мета по пустому тексту');
  }

  const fallbackHeadline =
    collapseInline(input.headlineHint ?? '') || headlineOf(input.markdown) || input.brandName;
  const fallbackDescription =
    firstParagraph(input.markdown) || `${fallbackHeadline}: практический разбор от ${input.brandName}`;

  let raw: RawMeta;
  const usage: LlmUsage[] = [];
  try {
    const prompt = buildMetaPrompt({
      language: input.language,
      headline: fallbackHeadline,
      markdown: input.markdown,
      ...(input.keyword === undefined ? {} : { keyword: input.keyword }),
      brandName: input.brandName,
    });
    const answer = await deps.llm.generateStructured(
      {
        prompt: prompt.prompt,
        system: prompt.system,
        model: input.model ?? STEP_DEFAULT_MODEL.meta,
        temperature: 0.3,
        maxTokens: input.maxTokens ?? LLM_MAX_OUTPUT_TOKENS.meta,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      },
      rawMetaSchema,
    );
    raw = answer.object;
    usage.push(answer.usage);
  } catch (error) {
    if (error instanceof AppError && error.code === 'internal_error') {
      const details = error.details as { readonly reason?: unknown } | undefined;
      if (details?.reason === 'aborted') {
        throw error;
      }
    }
    // Мета — последний штрих: без неё статья готова, просто хуже индексируется.
    raw = {};
  }

  const headline = fill(raw.headline, fallbackHeadline, 120);
  const keywords = dedupe([
    ...(input.keyword === undefined ? [] : [collapseInline(input.keyword)]),
    ...(raw.metaKeywords ?? []).map(collapseInline),
    headline,
  ]).slice(0, META_KEYWORDS_MAX);
  const tags = dedupe((raw.tags ?? []).map(collapseInline).filter((tag) => tag !== ''));

  const artifact: MetaArtifact = {
    headline,
    metaTitle: fill(raw.metaTitle, `${headline} — ${input.brandName}`, META_TITLE_MAX),
    metaDescription: fill(raw.metaDescription, fallbackDescription, META_DESCRIPTION_MAX),
    metaKeywords: keywords,
    tags: (tags.length > 0 ? tags : tagsFromMarkdown(input.markdown)).slice(0, META_TAGS_MAX),
    slug: metaSlug(raw.slug ?? headline),
    readingTimeMin: readingTimeMinutes(words, input.wordsPerMinute),
    words,
    html: markdownToHtml(input.markdown),
  };

  return { artifact: metaArtifactSchema.parse(artifact), usage };
}

export const metaStep = defineStep<MetaInput, MetaArtifact>({
  name: 'meta',
  model: STEP_DEFAULT_MODEL.meta,
  output: metaArtifactSchema,
  run: runMeta,
});
