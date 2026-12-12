/**
 * Валидатор ответа модели: один JSON-объект `{ "ideas": [...] }`.
 *
 * Схемы из `pipeline/schema.ts` совместимы с `StructuredSchema` из `llm`
 * (имеют `parse(data): T`). Используем их — не дублируем код валидации.
 *
 * При ошибке — `AppError` с кодом `validation_error` и путём до поля.
 * Воркер поймает и решит, повторять ли шаг.
 */

import { AppError } from '@seoart/shared';
import {
  arraySchema,
  enumSchema,
  objectSchema,
  stringSchema,
} from '../pipeline/schema';
import { allowedIntents } from './prompt';
import type { Intent } from './types';

/** Одна идея, которую модель должна вернуть. */
export interface LlmIdea {
  readonly title: string;
  readonly angle: string;
  readonly keyword: string;
  readonly intent: Intent;
}

export const llmIdeaSchema = objectSchema({
  title: stringSchema({ minLength: 3, maxLength: 200 }),
  angle: stringSchema({ minLength: 3, maxLength: 400 }),
  keyword: stringSchema({ minLength: 2, maxLength: 120 }),
  intent: enumSchema(allowedIntents()),
});

/** Корневой объект ответа модели. */
export interface LlmIdeasResponse {
  readonly ideas: LlmIdea[];
}

export const llmIdeasSchema = objectSchema({
  ideas: arraySchema(llmIdeaSchema, { minItems: 1 }),
});

/**
 * Мягкий минимум идей от модели: `max(5, ceil(expected * 0.6))`, но не больше
 * самого `expected`. Ограничение справа нужно малым прогонам: при `expected` 3
 * требовать 5 идей бессмысленно — модель физически не сможет выполнить просьбу,
 * и любой ответ ушёл бы в fallback.
 */
export function minAcceptedCount(expected: number): number {
  return Math.min(expected, Math.max(5, Math.ceil(expected * 0.6)));
}

/**
 * Проверить `count` мягко: принимать не меньше `minAcceptedCount(expected)`,
 * если остальное валидно. Заметный недобор — та же ошибка `validation_error`,
 * но вызывающий код (`generateIdeas`) не роняет шаг, а собирает идеи
 * детерминированно из кандидатов.
 *
 * @throws AppError `validation_error` с `path: $.ideas`.
 */
export function assertIdeaCount(ideas: readonly LlmIdea[], expected: number): void {
  const minimum = minAcceptedCount(expected);
  if (ideas.length < minimum) {
    throw new AppError('validation_error', 'Модель вернула слишком мало идей', {
      details: { expected, min: minimum, got: ideas.length, path: '$.ideas' },
    });
  }
}
