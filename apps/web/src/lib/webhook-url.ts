/**
 * Валидация адреса webhook'а — без сети и без Node-модулей.
 *
 * Модуль отдельный от `./webhook-delivery` намеренно: проверку адреса
 * использует клиентская форма `/app/webhooks` (через `./webhook-copy`), а сама
 * доставка тянет `safe-fetch` с `node:dns/promises`. Один импорт на двоих
 * затаскивал серверный код в клиентский бандл и ронял `next build`
 * (Turbopack: «the chunking context does not support external modules»).
 *
 * Правила те же, что были в `./webhook-delivery`: scheme http/https, hostname
 * не приватный (`isPrivateHost` из `./public-url`), длина в пределах разумного.
 */

import { isPrivateHost } from './public-url';

/**
 * Полная валидация webhook URL: scheme http/https, hostname не приватный,
 * длина в пределах разумного. Возвращает `null` — ок, иначе текстовую причину
 * (её кладём в `error` записи доставки).
 */
export function validateWebhookUrl(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) {
    return 'url_length';
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return 'url_parse';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'url_scheme';
  }
  if (isPrivateHost(parsed.hostname)) {
    return 'url_private_host';
  }
  return null;
}
