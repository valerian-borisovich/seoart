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

/**
 * Заменить фрагменты, похожие на секреты, на `***`.
 *
 * Причина: в текст ошибки (и в `cause`) попадает фрагмент ответа провайдера,
 * где могут быть ключи, токены и пароли — в лог и в `articles.error` их
 * выводить нельзя. Порядок шаблонов важен: сначала точные (sk-, Bearer,
 * Authorization, параметры), потом длинные hex/base64 как «сборный» вариант.
 * Для текста без секретов строка возвращается как есть.
 */
export function redactSecrets(text: string): string {
  let result = text;
  // Ключи провайдеров: sk-…, sk-or-…, sk-proj-… и т.п.
  result = result.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '***');
  // Токены в заголовке вида `Bearer <token>`.
  result = result.replace(/Bearer\s+\S+/g, '***');
  // Значение заголовка `Authorization:` — целиком до конца строки: схема
  // (`Basic`, `Bearer`) — часть заголовка, а учётные данные идут после неё,
  // поэтому маскируем всё, что стоит правее «Authorization:» в этой строке.
  result = result.replace(/Authorization:[^\r\n]*/gi, 'Authorization: ***');
  // Параметры запроса `api_key=`, `key=`, `token=`, `password=`, `secret=…`.
  result = result.replace(
    /\b(api_key|key|token|password|secret)=\S+/gi,
    (_match, name: string) => `${name}=***`,
  );
  // Длинные hex-строки (32+ символов) — хэши, подписи, токен в hex.
  result = result.replace(/\b[0-9a-fA-F]{32,}\b/g, '***');
  // Длинные base64-подобные токены (32+ символов из base64-алфавита, padding
  // необязателен): токен в query-строке, JWT-подобный фрагмент. `\b` слева не
  // даёт склеивать с путями, которые начинаются со слэша. Маскируем только
  // строки, где есть цифра или заглавная буква: путь вроде
  // `/app/packages/agents/errors/index.ts` и длинное слово из одних строчных —
  // не секрет, их трогать нельзя (слэш сам по себе признаком токена не является).
  result = result.replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g, (match) =>
    /[0-9A-Z]/.test(match) ? '***' : match,
  );
  return result;
}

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
    const cause = redactSecrets(causeText(error.cause));
    const head = redactSecrets(`[${error.code}] ${error.message}`);
    return truncate(cause === '' ? head : `${head}: ${cause}`, ERROR_MESSAGE_MAX_LENGTH);
  }
  if (error instanceof Error) {
    return truncate(redactSecrets(error.message), ERROR_MESSAGE_MAX_LENGTH);
  }
  return truncate(redactSecrets(String(error)), ERROR_MESSAGE_MAX_LENGTH);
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
