/**
 * Ссылки в письмах. Маршруты знает только это место: письмо, проверка токена
 * и будущие тесты ссылаются на одну и ту же сборку URL, иначе «ссылка из
 * письма» и «обработчик ссылки» разъедутся.
 *
 * Порядок выбора адреса — один для всех ссылок:
 *   1) origin, который передал вызывающий (публичный хост запроса);
 *   2) PUBLIC_URL, если задан в окружении;
 *   3) APP_URL — локальный адрес по умолчанию.
 */

import { getEnv } from '@seoart/shared';

/** Убирает завершающий слэш, чтобы не получалось «//verify». */
function trimSlash(url: string): string {
  return url.replace(/\/$/, '');
}

/**
 * Базовый адрес ссылки: origin запроса → PUBLIC_URL → APP_URL.
 * Каждый уровень валиден: origin проверяет `publicOrigin`, PUBLIC_URL и
 * APP_URL — zod-схема окружения.
 */
function baseFor(origin?: string): string {
  if (origin !== undefined && origin !== '') {
    return trimSlash(origin);
  }
  const env = getEnv();
  if (env.PUBLIC_URL !== undefined) {
    return trimSlash(env.PUBLIC_URL);
  }
  return trimSlash(env.APP_URL);
}

/** Ссылка подтверждения email. */
export function verificationLink(token: string, origin?: string): string {
  return `${baseFor(origin)}/verify?token=${token}`;
}

/** Ссылка сброса пароля. */
export function passwordResetLink(token: string, origin?: string): string {
  return `${baseFor(origin)}/reset-password?token=${token}`;
}
