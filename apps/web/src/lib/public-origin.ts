/**
 * Публичный origin для ссылок в письмах и редиректов оплаты.
 *
 * Раньше адрес брали из заголовков запроса (`x-forwarded-host` / `host`), чтобы
 * под туннелем (ngrok) ссылка из письма открывалась на публичном хосте. Цена у
 * этого была прямо противоположная: заголовок подделывает кто угодно, и в письмо
 * подтверждения email или смены пароля попадал чужой адрес — человек уходил на
 * чужую страницу вместе со своим токеном.
 *
 * Поэтому заголовкам больше не верим: адрес только тот, который настроили, —
 * `PUBLIC_URL`, иначе `APP_URL`. Оба значения уже проверены zod-схемой
 * окружения, своего разбора хоста здесь больше нет.
 */

import { getEnv } from '@seoart/shared';

/** Убирает завершающий слэш, чтобы не получалось «//verify». */
function trimSlash(url: string): string {
  return url.trim().replace(/\/$/, '');
}

/**
 * Настроенный origin: `PUBLIC_URL` → `APP_URL`. Заголовки запроса не читаются
 * вовсе.
 *
 * `request` остался необязательным и не используется только затем, чтобы
 * вызывающий код (`billingBaseUrl` в `./billing.ts`) не требовал правки в этом
 * изменении. Возвращаемый тип оставлен `string | undefined` по той же причине:
 * `billingBaseUrl` проверяет `!== undefined` и обязан компилироваться как есть.
 */
export function publicOrigin(
  _request?: { headers: { get(name: string): string | null } },
): string | undefined {
  const env = getEnv();
  if (env.PUBLIC_URL !== undefined) {
    return trimSlash(env.PUBLIC_URL);
  }
  return trimSlash(env.APP_URL);
}
