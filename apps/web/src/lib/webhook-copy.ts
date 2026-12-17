/**
 * Тексты страницы /app/webhooks (en/ru) и чистая валидация тела POST /api/webhooks.
 *
 * Отдельный словарь, а не общий i18n: страница не тянет общий словарь,
 * и параллельная работа над ним не конфликтует.
 *
 * Валидация: URL (только http/https, публичный хост) + events (массив
 * строк из известного набора событий, минимум 1, максимум 16).
 */

import { validateWebhookUrl } from './webhook-delivery';

/** Разрешённые события; расширение списка — это отдельная фича. */
export const KNOWN_EVENTS = ['article.published'] as const;
export type WebhookEvent = (typeof KNOWN_EVENTS)[number];

export const WEBHOOK_EVENT_MAX = 16;

export type WebhookErrorCode =
  | 'url_parse'
  | 'url_scheme'
  | 'url_private_host'
  | 'url_length'
  | 'events_empty'
  | 'events_unknown'
  | 'events_too_many'
  | 'events_not_array';

export type WebhookParseResult =
  | { readonly ok: true; readonly url: string; readonly events: readonly WebhookEvent[] }
  | { readonly ok: false; readonly code: WebhookErrorCode };

/**
 * Тело POST /api/webhooks: `{ url: string, events: string[] }`.
 *
 * `events` — массив строк из KNOWN_EVENTS, без дублей, порядок сохраняется.
 * Один и тот же webhook с разными events — это разные подписки, поэтому
 * дубли внутри одного списка лишние.
 */
export function parseWebhookCreateBody(
  input: Record<string, unknown>,
): WebhookParseResult {
  const urlRaw = input.url;
  if (typeof urlRaw !== 'string') {
    return { ok: false, code: 'url_parse' };
  }
  const urlError = validateWebhookUrl(urlRaw);
  if (urlError !== null) {
    const code = urlError as WebhookErrorCode;
    return { ok: false, code };
  }

  const eventsRaw = input.events;
  if (!Array.isArray(eventsRaw)) {
    return { ok: false, code: 'events_not_array' };
  }
  if (eventsRaw.length === 0) {
    return { ok: false, code: 'events_empty' };
  }
  if (eventsRaw.length > WEBHOOK_EVENT_MAX) {
    return { ok: false, code: 'events_too_many' };
  }

  const seen = new Set<string>();
  const events: string[] = [];
  for (const item of eventsRaw) {
    if (typeof item !== 'string') {
      return { ok: false, code: 'events_unknown' };
    }
    if (!(KNOWN_EVENTS as readonly string[]).includes(item)) {
      return { ok: false, code: 'events_unknown' };
    }
    if (seen.has(item)) {
      continue;
    }
    seen.add(item);
    events.push(item);
  }
  if (events.length === 0) {
    return { ok: false, code: 'events_empty' };
  }

  return {
    ok: true,
    url: urlRaw,
    events: events as readonly WebhookEvent[],
  };
}

export interface WebhookCopy {
  readonly heading: string;
  readonly lead: string;
  readonly createTitle: string;
  readonly urlLabel: string;
  readonly urlPlaceholder: string;
  readonly eventsLabel: string;
  readonly eventsHint: string;
  readonly createCta: string;
  readonly creatingCta: string;
  readonly secretTitle: string;
  readonly secretOneTime: string;
  readonly deleteCta: string;
  readonly deleteConfirm: string;
  readonly emptyList: string;
  readonly deliveriesTitle: string;
  readonly deliveryOk: string;
  readonly deliveryFailed: string;
  readonly deliveryAttempts: string;
  readonly deliveryNoData: string;
  readonly errorBanner: string;
  /** Создан, но список не перечитался: баннер не должен звучать как отказ. */
  readonly refreshFailed: string;
  readonly errors: {
    readonly url: string;
    readonly events: string;
    readonly unauthorized: string;
    readonly notFound: string;
  };
}

const en: WebhookCopy = {
  heading: 'Webhooks',
  lead: 'A webhook posts an HTTP call to your server whenever a matching event happens. Use the secret to verify the signature of the payload.',
  createTitle: 'New webhook',
  urlLabel: 'Endpoint URL',
  urlPlaceholder: 'https://example.com/hooks/seobot',
  eventsLabel: 'Events',
  eventsHint: 'Select at least one event. The endpoint is called once per event.',
  createCta: 'Create webhook',
  creatingCta: 'Creating…',
  secretTitle: 'Secret',
  secretOneTime: 'Copy it now — it is shown only once.',
  deleteCta: 'Delete',
  deleteConfirm: 'Delete this webhook?',
  emptyList: 'No webhooks yet.',
  deliveriesTitle: 'Deliveries',
  deliveryOk: 'Delivered',
  deliveryFailed: 'Failed',
  deliveryAttempts: 'attempts',
  deliveryNoData: 'No deliveries yet. Approve an article and a row will appear here.',
  errorBanner: 'Request failed.',
  refreshFailed: 'The webhook is created, but the list could not be refreshed. Reload the page.',
  errors: {
    url: 'The URL must be http(s) and point at a public host.',
    events: 'Pick at least one known event (e.g. article.published).',
    unauthorized: 'Sign in again.',
    notFound: 'This webhook is not in your account.',
  },
};

const ru: WebhookCopy = {
  heading: 'Webhook-и',
  lead: 'Webhook — это HTTP-вызов на ваш сервер, когда происходит подписанное событие. Секрет нужен, чтобы проверить подпись полезной нагрузки.',
  createTitle: 'Новый webhook',
  urlLabel: 'URL-адрес',
  urlPlaceholder: 'https://example.com/hooks/seobot',
  eventsLabel: 'События',
  eventsHint: 'Выберите хотя бы одно событие. Каждый вызов — отдельная доставка.',
  createCta: 'Создать webhook',
  creatingCta: 'Создаём…',
  secretTitle: 'Секрет',
  secretOneTime: 'Скопируйте сейчас — он показывается только один раз.',
  deleteCta: 'Удалить',
  deleteConfirm: 'Удалить этот вебхук?',
  emptyList: 'Webhook-ов пока нет.',
  deliveriesTitle: 'Доставки',
  deliveryOk: 'Доставлено',
  deliveryFailed: 'Сбой',
  deliveryAttempts: 'попыток',
  deliveryNoData: 'Доставок пока нет. Одобрите статью — здесь появится строка.',
  errorBanner: 'Запрос не выполнен.',
  refreshFailed: 'Webhook создан, но список не обновился. Перезагрузите страницу.',
  errors: {
    url: 'URL должен быть http(s) и указывать на публичный хост.',
    events: 'Выберите хотя бы одно известное событие (например, article.published).',
    unauthorized: 'Войдите снова.',
    notFound: 'Этот webhook не в вашем аккаунте.',
  },
};

export function getWebhookCopy(locale: 'en' | 'ru'): WebhookCopy {
  return locale === 'ru' ? ru : en;
}
