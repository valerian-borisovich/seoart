/**
 * Статусы статьи и правила перехода между ними.
 *
 * Чистые функции: никаких запросов в базу — воркер получает статус строкой из
 * SQL, проверяет его здесь и по результату решает, генерировать ли статью,
 * какой статус выставить и считать ли попытку последней.
 *
 * Тип статуса выводятся из схемы (`packages/db/src/schema/{articles,projects}.ts`),
 * а не переписываются руками: новое значение в enum заметит компилятор, а не
 * молчаливое `===` в воркере. `import type` — рантайм-импорт не нужен, база
 * при этом не подключается (тесты работают без Postgres).
 */

import type { articles, projects } from '@seoart/db';

/** Жизненный цикл статьи — то же перечисление, что `article_status` в БД. */
export type ArticleStatus = (typeof articles.$inferSelect)['status'];

/** Режим проекта: `review` — ждёт человека, `autopilot` — публикуем сами. */
export type ProjectMode = (typeof projects.$inferSelect)['mode'];

/**
 * Статусы, из которых генерацию не запускают: содержимое уже готово
 * (или статья опубликована), и повторный прогон переписал бы результат
 * без запроса пользователя.
 */
export const TERMINAL_STATUSES: readonly ArticleStatus[] = ['ready', 'published'];

/** Статусы, которые видит публичный API (раздел 10 дизайна). */
export const PUBLIC_STATUSES: readonly ArticleStatus[] = ['ready', 'published'];

const ALL_STATUSES: readonly ArticleStatus[] = [
  'planned',
  'generating',
  'review',
  'ready',
  'published',
  'failed',
];

/**
 * Строка из БД → статус. `undefined` — значения нет в перечислении:
 * миграция из другой ветки или порча данных. Звонящий код обязан отнестись
 * к такому статусу осторожно, а не трактовать его как «можно генерировать».
 */
export function parseArticleStatus(raw: string): ArticleStatus | undefined {
  return ALL_STATUSES.find((status) => status === raw);
}

/** Готово ли содержимое статьи (или она опубликована) — повтор не нужен. */
export function isTerminalStatus(status: ArticleStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** Отдавать ли статью наружу по API (`review` и `failed` — не отдавать). */
export function isPublicStatus(status: ArticleStatus): boolean {
  return PUBLIC_STATUSES.includes(status);
}

/**
 * Статус статьи после успешной генерации: в `review` её одобрняет человек,
 * в `autopilot` мы публикуем сразу (раздел 7 дизайна, режимы проекта).
 */
export function statusAfterGeneration(mode: ProjectMode): ArticleStatus {
  return mode === 'autopilot' ? 'published' : 'review';
}

/**
 * Последняя ли это попытка задачи.
 *
 * `attempt` — номер текущей попытки, начиная с 1 (BullMQ отдаёт `attemptsMade`
 * как число уже сделанных, поэтому в обработчике это `attemptsMade + 1`).
 * Только на последней попытке статья переходит в `failed` и возвращается
 * кредит: раньше — это ещё не провал, а ретрай с паузой.
 */
export function isFinalAttempt(attempt: number, maxAttempts: number): boolean {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(1, Math.trunc(attempt)) : 1;
  const safeMax = Number.isFinite(maxAttempts) ? Math.max(1, Math.trunc(maxAttempts)) : 1;
  return safeAttempt >= safeMax;
}
