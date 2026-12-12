/**
 * Шаг `write`: markdown статьи по плану.
 *
 * Модель получает план разделов, тезисы источников, профиль бренда и язык
 * статьи. Правила формата (без H1, H2/H3, списки, таблица, язык) заданы
 * в промпте, но полагаться только на промпт нельзя — поэтому после ответа:
 *
 * - снимается возможное обрамление ```markdown …``` и вырезается H1, если
 *   модель всё-таки его написала (заголовок хранится отдельным полем);
 * - проверяется, что план выдержан: если пропало больше половины разделов,
 *   шаг считается неудачным — такую статью нечем править, её надо переписать;
 * - считается число слов: оно входит в артефакт и в `readingTime` на шаге `meta`.
 *
 * Потолок длины ответа (`max_tokens`) задаём явно — `LLM_MAX_OUTPUT_TOKENS.write`:
 * без него шлюз ограничивает ответ своим значением по умолчанию, статья приходит
 * обрывком, и шаг падает на проверке схемы вместо того чтобы написать статью.
 */

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import {
  writeArtifactSchema,
  type OutlineArtifact,
  type ResearchArtifact,
  type WriteArtifact,
} from '../artifacts';
import { buildWritePrompt } from '../prompts';
import { collapseInline, countWords } from '../text';
import { STEP_DEFAULT_MODEL, defineStep, type PipelineDeps, type StepResult } from '../types';
import type { ModelAlias } from '../../llm';

/** Минимальный объём статьи: меньше — это не статья, а заготовка. */
export const WRITE_MIN_WORDS = 200;

export interface WriteInput {
  readonly language: string;
  readonly outline: OutlineArtifact;
  readonly research: ResearchArtifact;
  readonly brandSummary: string;
  readonly model?: ModelAlias;
  readonly temperature?: number;
  /** Потолок длины ответа: по умолчанию `LLM_MAX_OUTPUT_TOKENS.write`. */
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

/** Модель иногда оборачивает ответ в ```markdown: снимаем обрамление. */
const FENCE_WRAP_RE = /^\s*```(?:markdown|md)?\s*\n([\s\S]*?)\n?```\s*$/i;

/**
 * Прибрать ответ модели к чистому markdown: без обрамления, без H1
 * и без трёх пустых строк подряд.
 */
export function normalizeArticleMarkdown(text: string): string {
  const unwrapped = FENCE_WRAP_RE.exec(text)?.[1] ?? text;
  const withoutH1 = unwrapped
    .split('\n')
    .filter((line) => !/^#\s/.test(line))
    .join('\n');
  return withoutH1.replace(/\n{3,}/g, '\n\n').trim();
}

function headingKey(text: string): string {
  return collapseInline(text).toLocaleLowerCase('ru-RU').replace(/[«»"']/g, '');
}

/** Заголовки markdown статьи (H1–H6) — по ним сверяем план. */
export function markdownHeadings(markdown: string): string[] {
  const headings: string[] = [];
  for (const match of markdown.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    headings.push(headingKey(match[1] ?? ''));
  }
  return headings;
}

/**
 * Разделы плана, которых нет в статье. Сравнение по нормализованному
 * тексту заголовка, с допуском на окончание: заголовок раздела считается
 * присутствующим, если он начинается с найденного заголовка статьи или наоборот.
 */
export function missingSections(outline: OutlineArtifact, markdown: string): string[] {
  const found = markdownHeadings(markdown);
  const missing: string[] = [];
  for (const section of outline.sections) {
    const wanted = headingKey(section.heading);
    const present = found.some(
      (heading) => heading === wanted || heading.startsWith(wanted) || wanted.startsWith(heading),
    );
    if (!present) {
      missing.push(section.heading);
    }
  }
  return missing;
}

export async function runWrite(
  input: WriteInput,
  deps: PipelineDeps,
): Promise<StepResult<WriteArtifact>> {
  const prompt = buildWritePrompt({
    language: input.language,
    outline: input.outline,
    research: input.research,
    brandSummary: input.brandSummary,
  });

  const answer = await deps.llm.generate({
    prompt: prompt.prompt,
    system: prompt.system,
    model: input.model ?? STEP_DEFAULT_MODEL.write,
    temperature: input.temperature ?? 0.7,
    maxTokens: input.maxTokens ?? LLM_MAX_OUTPUT_TOKENS.write,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });

  const markdown = normalizeArticleMarkdown(answer.text);
  const words = countWords(markdown);
  if (words < WRITE_MIN_WORDS) {
    throw new AppError('external_service_error', 'Модель вернула слишком короткий текст', {
      details: { reason: 'short_article', words, min: WRITE_MIN_WORDS },
    });
  }

  const missing = missingSections(input.outline, markdown);
  const allowedMissing = Math.floor(input.outline.sections.length / 2);
  if (missing.length > allowedMissing) {
    throw new AppError('external_service_error', 'Статья не следует плану', {
      details: { reason: 'outline_not_followed', missing },
    });
  }

  const artifact: WriteArtifact = { markdown, words };
  return { artifact: writeArtifactSchema.parse(artifact), usage: [answer.usage] };
}

export const writeStep = defineStep<WriteInput, WriteArtifact>({
  name: 'write',
  model: STEP_DEFAULT_MODEL.write,
  output: writeArtifactSchema,
  run: runWrite,
});
