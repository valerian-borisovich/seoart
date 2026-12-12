/**
 * Общая HTTP-обвязка провайдеров выдачи.
 *
 * Правила одинаковые для DuckDuckGo, Suggest и sitemap: короткий таймаут,
 * ответ читаем текстом, любую неудачу превращаем в `AppError` — вызывающий
 * код ловит один тип и по `code` решает, повторять ли попытку.
 */

import { AppError } from '@seoart/shared';
import {
  DEFAULT_SERP_TIMEOUT_MS,
  SERP_USER_AGENT,
  type SerpFetch,
  type SerpFetchInit,
} from './types';

/** Фрагмент чужого ответа для `cause`: в лог помещаем, клиенту не показываем. */
function excerpt(value: string, max = 200): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max)}…`;
}

/**
 * Число результатов в разумные границы: запрос из UI может прийти и с
 * `limit: 100000`, а бесплатный источник за такой запрос забанит наш IP.
 */
export function clampLimit(value: number, max: number): number {
  if (!Number.isFinite(value) || value < 1) {
    return 1;
  }
  return Math.min(Math.floor(value), max);
}

/** Статус ответа → код нашей ошибки. */
export function mapSerpHttpError(label: string, status: number, body: string): AppError {
  if (status === 429) {
    return new AppError('rate_limited', `${label}: слишком много запросов`, {
      details: { status },
      cause: excerpt(body),
    });
  }
  if (status === 401 || status === 403) {
    return new AppError('forbidden', `${label}: отказал в доступе`, {
      details: { status },
      cause: excerpt(body),
    });
  }
  return new AppError('external_service_error', `${label}: недоступен`, {
    details: { status },
    cause: excerpt(body),
  });
}

/**
 * GET с таймаутом и разбором текста. Свой AbortSignal (или отменённую задачу
 * очереди) можно передать через `signal`, иначе сработает `timeoutMs`.
 *
 * @throws AppError `external_service_error` (обрыв, таймаут, 5xx),
 * `rate_limited`, `forbidden`.
 */
export async function fetchSerpText(
  fetchImpl: SerpFetch,
  url: string,
  options: {
    readonly label: string;
    readonly headers?: Record<string, string>;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  },
): Promise<string> {
  const init: SerpFetchInit = {
    method: 'GET',
    headers: {
      accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'user-agent': SERP_USER_AGENT,
      ...options.headers,
    },
    signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? DEFAULT_SERP_TIMEOUT_MS),
  };

  let response: Awaited<ReturnType<SerpFetch>>;
  try {
    response = await fetchImpl(url, init);
  } catch (cause) {
    const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    throw new AppError('external_service_error', `${options.label}: недоступен`, { cause: reason });
  }

  const body = await response.text();
  if (!response.ok) {
    throw mapSerpHttpError(options.label, response.status, body);
  }
  return body;
}
