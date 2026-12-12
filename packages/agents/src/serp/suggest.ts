/**
 * Google Suggest — подсказки ввода: формулировки, которыми люди реально
 * ищут тему. Это не выдача со ссылками, а источник вопросов для шага
 * `research` (из них получаются подзаголовки и FAQ-блоки).
 *
 * Ответ — JSON вида `["кофемолка", ["кофемолка для дома", ...]]` без
 * `Content-Type: application/json` (иногда `text/javascript`), поэтому
 * разбираем текст сами и не доверяем заголовкам.
 */

import { AppError } from '@seoart/shared';
import { fetchSerpText } from './http';
import { type SerpFetch, type SuggestProvider } from './types';

/** Публичный эндпоинт подсказок; `client=firefox` — самый «чистый» формат ответа. */
export const GOOGLE_SUGGEST_ENDPOINT = 'https://suggestqueries.google.com/complete/search';

/**
 * Разобрать ответ подсказок в список фраз.
 * Чистая функция: строка ответа на входе, отфильтрованные фразы на выходе.
 *
 * @throws AppError `external_service_error`, если это не JSON или вместо
 * второго элемента массива пришлют не список.
 */
export function parseSuggestPayload(text: string): string[] {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AppError('external_service_error', 'Google Suggest вернул не JSON', {
      cause: text.replace(/\s+/g, ' ').trim().slice(0, 120),
    });
  }

  const raw = Array.isArray(payload) ? payload[1] : undefined;
  if (!Array.isArray(raw)) {
    throw new AppError('external_service_error', 'Google Suggest вернул неожиданную структуру');
  }

  const suggestions: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue;
    }
    const phrase = item.replace(/\s+/g, ' ').trim();
    if (phrase === '' || suggestions.includes(phrase)) {
      continue;
    }
    suggestions.push(phrase);
  }
  return suggestions;
}

export interface GoogleSuggestOptions {
  readonly endpoint?: string;
  /** Язык подсказок: `ru`, `en`. Не задан — язык по умолчанию у Google. */
  readonly language?: string;
  readonly fetchImpl?: SerpFetch;
  readonly timeoutMs?: number;
}

export function createGoogleSuggestProvider(options: GoogleSuggestOptions = {}): SuggestProvider {
  const fetchImpl: SerpFetch = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? GOOGLE_SUGGEST_ENDPOINT;

  return {
    name: 'google-suggest',
    async suggestions(query: string, limit: number, callOptions?: { readonly signal?: AbortSignal }) {
      const trimmed = query.trim();
      if (trimmed === '') {
        throw new AppError('validation_error', 'Поисковый запрос не может быть пустым');
      }
      const max = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 1;

      const params = new URLSearchParams({ client: 'firefox', q: trimmed });
      if (options.language !== undefined && options.language !== '') {
        params.set('hl', options.language);
      }
      const text = await fetchSerpText(fetchImpl, `${endpoint}?${params.toString()}`, {
        label: 'Google Suggest',
        timeoutMs: options.timeoutMs,
        signal: callOptions?.signal,
      });

      return parseSuggestPayload(text).slice(0, max);
    },
  };
}
