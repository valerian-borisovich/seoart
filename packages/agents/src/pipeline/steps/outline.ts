/**
 * Шаг `outline`: тезисный план статьи.
 *
 * Модель получает идею, профиль бренда, тезисы источников и вопросы людей и
 * возвращает разделы с тезисом и целевым объёмом каждого. План — отдельный
 * артефакт (Outline в CONTEXT.md) по двум причинам: его правит человек в режиме
 * `review`, и по нему можно переписать статью, заново не исследуя тему.
 *
 * Ответ модели проверяется своей «сырой» схемой (часть поле model может не
 * вернуть), а затем приводится к правилам:
 * - разделов 3–8, заголовки без дублей;
 * - объём раздела не меньше `MIN_SECTION_WORDS`;
 * - сумма объёмов не больше полутора средних целевых слов, иначе `write`
 *   упрётся в потолок токенов.
 */

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import {
  outlineArtifactSchema,
  type OutlineArtifact,
  type OutlineSection,
  type WordsTarget,
} from '../artifacts';
import { buildOutlinePrompt } from '../prompts';
import { arraySchema, numberSchema, objectSchema, optionalSchema, stringSchema, type Output } from '../schema';
import { collapseInline, dedupe } from '../text';
import { STEP_DEFAULT_MODEL, defineStep, type PipelineDeps, type StepResult } from '../types';
import type { ModelAlias } from '../../llm';

export const OUTLINE_MIN_SECTIONS = 3;
export const OUTLINE_MAX_SECTIONS = 8;
/** Меньше этого объёма раздел превращается в два предложения. */
export const MIN_SECTION_WORDS = 120;

export interface OutlineInput {
  readonly language: string;
  readonly ideaTitle: string;
  readonly angle?: string;
  readonly keyword?: string;
  readonly brandSummary: string;
  readonly questions: readonly string[];
  readonly sources: readonly { readonly title: string; readonly thesis: string }[];
  readonly wordsTarget: WordsTarget;
  readonly model?: ModelAlias;
  readonly temperature?: number;
  /** Потолок длины ответа: по умолчанию `LLM_MAX_OUTPUT_TOKENS.outline`. */
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

/** Форма ответа модели: всё, кроме разделов, опционально. */
export const rawOutlineSchema = objectSchema({
  title: optionalSchema(stringSchema({ maxLength: 300 })),
  targetWords: optionalSchema(numberSchema({ integer: true, min: 100, max: 20000 })),
  intents: optionalSchema(arraySchema(stringSchema({ maxLength: 200 }))),
  sections: arraySchema(
    objectSchema({
      heading: stringSchema({ minLength: 2, maxLength: 200 }),
      thesis: optionalSchema(stringSchema({ maxLength: 600 })),
      wordsTarget: optionalSchema(numberSchema({ integer: true, min: 1, max: 4000 })),
    }),
    { minItems: 1 },
  ),
});

export type RawOutline = Output<typeof rawOutlineSchema>;

function middleWords(target: WordsTarget): number {
  return Math.round((target.min + target.max) / 2);
}

/** Объём раздела по умолчанию, если модель его не указала: среднее на раздел. */
function fallbackSectionWords(target: WordsTarget, sections: number): number {
  const count = Math.max(OUTLINE_MIN_SECTIONS, sections);
  return Math.max(MIN_SECTION_WORDS, Math.round(middleWords(target) / count));
}

/**
 * Привести ответ модели к артефакту плана.
 *
 * @throws AppError `external_service_error`, если разделов меньше трёх —
 * такой план нельзя отдать `write`, повтор имеет смысл.
 */
export function normalizeOutline(raw: RawOutline, wordsTarget: WordsTarget): OutlineArtifact {
  const fallbackWords = fallbackSectionWords(wordsTarget, raw.sections.length);
  const seen = new Set<string>();
  const sections: OutlineSection[] = [];

  for (const section of raw.sections) {
    const heading = collapseInline(section.heading);
    const key = heading.toLocaleLowerCase('ru-RU');
    if (heading === '' || seen.has(key)) {
      continue;
    }
    seen.add(key);
    sections.push({
      heading,
      thesis: collapseInline(section.thesis ?? ''),
      wordsTarget:
        section.wordsTarget === undefined
          ? fallbackWords
          : Math.max(MIN_SECTION_WORDS, Math.round(section.wordsTarget)),
    });
    if (sections.length >= OUTLINE_MAX_SECTIONS) {
      break;
    }
  }

  if (sections.length < OUTLINE_MIN_SECTIONS) {
    throw new AppError('external_service_error', 'Модель вернула слишком короткий план', {
      details: { reason: 'short_outline', sections: sections.length, min: OUTLINE_MIN_SECTIONS },
    });
  }

  const budget = Math.round(middleWords(wordsTarget) * 1.5);
  const total = sections.reduce((sum, section) => sum + section.wordsTarget, 0);
  const normalized =
    total > budget
      ? sections.map((section) => ({
          ...section,
          wordsTarget: Math.max(
            MIN_SECTION_WORDS,
            Math.round((section.wordsTarget * budget) / Math.max(1, total)),
          ),
        }))
      : sections;

  return {
    title: collapseInline(raw.title ?? '') || collapseInline(sections[0]?.heading ?? ''),
    targetWords: raw.targetWords ?? middleWords(wordsTarget),
    sections: normalized,
    intents: dedupe(raw.intents ?? []).slice(0, 6),
  };
}

export async function runOutline(
  input: OutlineInput,
  deps: PipelineDeps,
): Promise<StepResult<OutlineArtifact>> {
  const prompt = buildOutlinePrompt({
    ideaTitle: input.ideaTitle,
    ...(input.angle === undefined ? {} : { angle: input.angle }),
    ...(input.keyword === undefined ? {} : { keyword: input.keyword }),
    language: input.language,
    brandSummary: input.brandSummary,
    research: { sources: input.sources, questions: input.questions },
    targetWords: middleWords(input.wordsTarget),
  });

  const answer = await deps.llm.generateStructured(
    {
      prompt: prompt.prompt,
      system: prompt.system,
      model: input.model ?? STEP_DEFAULT_MODEL.outline,
      temperature: input.temperature ?? 0.4,
      maxTokens: input.maxTokens ?? LLM_MAX_OUTPUT_TOKENS.outline,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    },
    rawOutlineSchema,
  );

  const artifact = normalizeOutline(answer.object, input.wordsTarget);
  return { artifact: outlineArtifactSchema.parse(artifact), usage: [answer.usage] };
}

export const outlineStep = defineStep<OutlineInput, OutlineArtifact>({
  name: 'outline',
  model: STEP_DEFAULT_MODEL.outline,
  output: outlineArtifactSchema,
  run: runOutline,
});
