/**
 * Человекочитаемое описание ошибки для журналов и поля `articles.error`.
 *
 * Правило: наружу (в БД и в лог) уходит код ошибки и текст, а не стек и не
 * содержимое ответа провайдера — там бывают ключи доступа. Для `AppError`
 * добавляем код: по нему в админке видно, провайдер лёг или у нас кривая
 * конфигурация.
 */

import { AppError } from '@seoart/shared';

/** Максимум символов в `articles.error`: текст может быть из ответа API. */
export const ERROR_MESSAGE_MAX_LENGTH = 500;

/** Хвост у обрезанного сообщения: видно, что текст был длиннее. */
const TRUNCATION_SUFFIX = '…';

/** Обрезать строку до `maxLength` символов, оставив многоточие. */
export function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  const budget = Math.max(0, maxLength - TRUNCATION_SUFFIX.length);
  return `${value.slice(0, budget)}${TRUNCATION_SUFFIX}`;
}

/**
 * Текст ошибки для журнала: `[код] сообщение[: причина]`.
 *
 * `cause` добавляем, когда он есть и не совпадает с сообщением: у ошибки
 * провайдера верхний уровень говорит «внешний сервис», а поле `cause` — что
 * именно он ответил.
 */
export function describeError(error: unknown): string {
  if (error instanceof AppError) {
    const cause = causeText(error.cause);
    const head = `[${error.code}] ${error.message}`;
    return truncate(cause === '' ? head : `${head}: ${cause}`, ERROR_MESSAGE_MAX_LENGTH);
  }
  if (error instanceof Error) {
    return truncate(error.message, ERROR_MESSAGE_MAX_LENGTH);
  }
  return truncate(String(error), ERROR_MESSAGE_MAX_LENGTH);
}

/** Текст `cause` — если он есть, это Error и текст не повторяет сообщение. */
function causeText(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.message;
  }
  if (typeof cause === 'string') {
    return cause;
  }
  return '';
}
