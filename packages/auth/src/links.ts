/**
 * Ссылки в письмах. Маршруты знает только это место: письмо, проверка токена
 * и будущие тесты ссылаются на одну и ту же сборку URL, иначе «ссылка из
 * письма» и «обработчик ссылки» разъедутся.
 *
 * Origin запроса больше не принимается: `host` и `x-forwarded-host` подделывает
 * кто угодно, и в письмо попадал чужой адрес. Порядок выбора адреса один для
 * всех ссылок и берётся только из окружения:
 *   1) PUBLIC_URL, если задан;
 *   2) APP_URL — адрес по умолчанию.
 */

import { getEnv } from '@seoart/shared';

/** Убирает завершающий слэш, чтобы не получалось «//verify». */
function trimSlash(url: string): string {
  return url.replace(/\/$/, '');
}

/**
 * Базовый адрес ссылки: PUBLIC_URL → APP_URL. Оба уровня проверяет zod-схема
 * окружения (`getEnv`), своего разбора здесь нет.
 */
function baseFor(): string {
  const env = getEnv();
  if (env.PUBLIC_URL !== undefined) {
    return trimSlash(env.PUBLIC_URL);
  }
  return trimSlash(env.APP_URL);
}

/** Ссылка подтверждения email. */
export function verificationLink(token: string): string {
  return `${baseFor()}/verify?token=${token}`;
}

/** Ссылка сброса пароля. */
export function passwordResetLink(token: string): string {
  return `${baseFor()}/reset-password?token=${token}`;
}
