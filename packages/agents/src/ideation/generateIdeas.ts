/**
 * Генератор идей: `generateIdeas(ctx, deps) → IdeaCandidate[]`.
 *
 * Порядок работы:
 * 1. Собрать кандидатов из `crawl.pages`, Suggest и DDG (collect.ts).
 * 2. Прогнать каждого через `scorePriority` (scoring.ts), отсортировать
 *    по убыванию.
 * 3. Один вызов `llm.generateStructured` с `llmIdeasSchema` и промптом
 *    из `prompt.ts`.
 * 4. Для каждой идеи взять её `keyword`, найти совпадающего кандидата по
 *    нормализованной фразе, взять его `priority` и `source`. Если модель
 *    выдумала фразу — отбрасываем идею (контракт: не выдумывать).
 * 5. Если совпавших идей не меньше `minAcceptedCount(count)` — принимаем
 *    ответ модели.
 * 6. Иначе — НЕ падаем: собираем идеи детерминированно из тех же
 *    отранжированных кандидатов (`deterministicIdeas`). Сюда же ведут
 *    сбои модели: `rate_limited` (429 у бесплатных моделей — штатный
 *    случай), `external_service_error` и `validation_error` ответа.
 *
 * Падает только один случай: кандидатов нет вообще — строить идеи не из
 * чего (`validation_error` из `assertNonEmpty`, до обращения к модели).
 *
 * Модуль ничего не пишет в БД: воркер получает массив `IdeaCandidate[]`
 * и сам решает, что вставлять в `keywords` и `ideas`.
 */

import {
  isAppError,
  IDEATION_TOKENS_PER_IDEA,
  LLM_MAX_OUTPUT_TOKENS,
  type AppErrorCode,
} from '@seoart/shared';
import { collectCandidates, assertNonEmpty, type RawCandidate } from './collect';
import { buildIdeationPrompt } from './prompt';
import { assertIdeaCount, llmIdeasSchema, minAcceptedCount } from './responseSchema';
import { normalizePhrase, phraseWordCount } from './normalize';
import { scorePriority } from './scoring';
import type { IdeationContext, IdeationDeps, IdeaCandidate } from './types';

/** Сколько слов в `keyword` модели — нормальный диапазон. */
const KEYWORD_MIN_WORDS = 2;
const KEYWORD_MAX_WORDS = 8;

/** Кандидат после ранжирования: фраза + посчитанный приоритет. */
interface Ranked {
  readonly candidate: RawCandidate;
  readonly priority: number;
}

/**
 * Ошибки модели, после которых шаг не роняем, а достраиваем идеи сами.
 * `internal_error` и ошибки доступа — наши или конфигурационные: их прятать
 * за детерминированной сборкой нельзя, пусть всплывают.
 */
const RECOVERABLE_LLM_ERROR_CODES: readonly AppErrorCode[] = [
  'rate_limited',
  'external_service_error',
  'validation_error',
];

function isRecoverableLlmError(error: unknown): boolean {
  return isAppError(error) && RECOVERABLE_LLM_ERROR_CODES.includes(error.code);
}

/**
 * Приоритет кандидата: детерминированная функция по его полям.
 * Интент здесь — `informational`, потому что сам кандидат ещё не знает
 * интента; интент придёт от модели в финальной идее и попадёт в
 * `IdeaCandidate.intent`, а в приоритет он уже не входит — только в
 * ранжирование кандидатов перед промптом.
 */
function priorityOf(c: RawCandidate, language: string): number {
  return scorePriority({
    occurrences: c.occurrences,
    inKeyPage: c.inKeyPage,
    wordCount: phraseWordCount(c.phrase, language),
    intent: 'informational',
  });
}

/** Отсортировать кандидатов по убыванию приоритета. */
function rank(candidates: readonly RawCandidate[], language: string): Ranked[] {
  return [...candidates]
    .map((candidate) => ({ candidate, priority: priorityOf(candidate, language) }))
    .sort((a, b) => b.priority - a.priority);
}

/**
 * Заголовок идеи из fallback-шаблона: ru — «Как выбрать: …», остальные
 * языки — английский шаблон. Идея не выдуманная, а служебная, поэтому
 * два аккуратных шаблона вместо матрицы на каждый язык.
 */
function fallbackTitle(language: string, phrase: string): string {
  const code = language.slice(0, 2).toLowerCase();
  const title = code === 'ru' ? `Как выбрать: ${phrase}` : `How to choose: ${phrase}`;
  return title.length > 200 ? `${title.slice(0, 197)}…` : title;
}

/** Пояснение в `angle`: откуда фраза и встречается ли она на ключевой странице. */
function fallbackAngle(language: string, candidate: RawCandidate): string {
  const sources = [...candidate.sources].join(', ');
  const isRu = language.slice(0, 2).toLowerCase() === 'ru';
  if (isRu) {
    const keyNote = candidate.inKeyPage ? ' Встречается на ключевой странице сайта.' : '';
    return `Фраза из источника: ${sources}.${keyNote}`;
  }
  const keyNote = candidate.inKeyPage ? ' Appears on a key site page.' : '';
  return `Phrase from source: ${sources}.${keyNote}`;
}

/**
 * Детерминированные идеи из отранжированных кандидатов — план на случай,
 * когда модель недоступна или вернула слишком мало годных идей.
 *
 * Правила: ровно `min(count, candidates.length)` идей; `keyword` — только
 * существующая фраза-кандидат (не выдумываем); `title` и `angle` — шаблоны
 * по языку; `priority` и `source` — из кандидата; `intent` — `informational`
 * (угадывать интент без модели нечем, приоритет кандидатов уже считался
 * с ним).
 */
function deterministicIdeas(
  ranked: readonly Ranked[],
  language: string,
  count: number,
): IdeaCandidate[] {
  return ranked.slice(0, Math.min(count, ranked.length)).map((r) => ({
    title: fallbackTitle(language, r.candidate.phrase),
    angle: fallbackAngle(language, r.candidate),
    keyword: r.candidate.phrase,
    intent: 'informational',
    priority: r.priority,
    source: [...r.candidate.sources][0] ?? 'sitemap',
  }));
}

/**
 * Идеи от модели; `null` — когда ответ пришёл, но совпавших с кандидатами
 * идей меньше мягкого минимума: вызывающий код уходит на детерминированную
 * сборку. Ошибки модели (`rate_limited` и прочие) здесь не ловятся —
 * их решают наверху.
 */
async function ideasFromModel(
  ctx: IdeationContext,
  deps: IdeationDeps,
  ranked: readonly Ranked[],
  count: number,
): Promise<IdeaCandidate[] | null> {
  // Потолок выхода — явно: на 25 идей это `LLM_MAX_OUTPUT_TOKENS.ideation`,
  // больше идей — пропорционально выше, иначе шлюз оборвёт JSON посередине
  // списка.
  const maxTokens = Math.max(
    LLM_MAX_OUTPUT_TOKENS.ideation,
    count * IDEATION_TOKENS_PER_IDEA,
  );
  const prompt = buildIdeationPrompt(ctx, ranked.map((r) => r.candidate), count);
  const result = await deps.llm.generateStructured(
    {
      prompt: prompt.prompt,
      system: prompt.system,
      model: 'fast',
      temperature: 0.2,
      maxTokens,
    },
    llmIdeasSchema,
  );

  // Контракт мягкий: не меньше `minAcceptedCount(count)` (responseSchema.ts).
  assertIdeaCount(result.object.ideas, count);

  // Каждой идее — приоритет и источник из её `keyword`.
  const byNormalized = new Map<string, Ranked>();
  for (const r of ranked) {
    byNormalized.set(r.candidate.normalized, r);
  }

  const out: IdeaCandidate[] = [];
  for (const idea of result.object.ideas) {
    const match = byNormalized.get(normalizePhrase(idea.keyword, ctx.language));
    if (match === undefined) {
      // Модель выдумала фразу, которой нет в кандидатах: отбрасываем идею.
      // Это нарушение контракта промпта, но не роняем весь шаг — ниже
      // проверяем, сколько идей осталось.
      continue;
    }
    const words = idea.keyword
      .toLowerCase()
      .replace(/[^a-zа-яёіїїєґ\d\s]/gi, ' ')
      .split(/\s+/)
      .filter((w) => w !== '').length;
    if (words < KEYWORD_MIN_WORDS || words > KEYWORD_MAX_WORDS) {
      continue;
    }
    out.push({
      title: idea.title,
      angle: idea.angle,
      keyword: idea.keyword,
      intent: idea.intent,
      priority: match.priority,
      source: [...match.candidate.sources][0] ?? 'sitemap',
    });
  }

  if (out.length < minAcceptedCount(count)) {
    // Схема ответа прошла, но совпавших с кандидатами идей мало.
    return null;
  }
  return out;
}

/**
 * Сгенерировать идеи: сначала модель, при её отказе или недоборе —
 * детерминированная сборка из кандидатов.
 *
 * @throws AppError с кодом `validation_error`, только если кандидатов нет
 *   вообще (collect.ts, `assertNonEmpty`) — тогда идеям неоткуда взяться.
 *   Сбои модели (`rate_limited`, `external_service_error`, кривой ответ)
 *   идею не роняют: контент-план собирается без неё.
 */
export async function generateIdeas(
  ctx: IdeationContext,
  deps: IdeationDeps,
): Promise<IdeaCandidate[]> {
  const count = ctx.count ?? 25;

  // 1. Кандидаты из трёх источников, дедуплицированные и отфильтрованные.
  //    Пусто — единственная фатальная ошибка модуля, и она до вызова модели.
  const rawCandidates = await collectCandidates(ctx, deps);
  assertNonEmpty(rawCandidates);

  // 2. Приоритеты: детерминированная функция, доступна для теста.
  const ranked = rank(rawCandidates, ctx.language);

  // 3–5. Модель; её сбои и недобор уводят на детерминированную сборку.
  try {
    const fromModel = await ideasFromModel(ctx, deps, ranked, count);
    if (fromModel !== null) {
      return fromModel;
    }
  } catch (error: unknown) {
    if (!isRecoverableLlmError(error)) {
      throw error;
    }
  }

  // 6. Модель молчит или не дотянула до минимума — план из кандидатов.
  return deterministicIdeas(ranked, ctx.language, count);
}
