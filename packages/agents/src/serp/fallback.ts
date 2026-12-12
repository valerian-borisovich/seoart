/**
 * Цепочка источников выдачи: основной и запасные.
 *
 * Бесплатные источники живут по своим капризам: Bing отдаёт пустую страницу
 * анонимному боту, DuckDuckGo — капчу со статусом 202. Один источник не
 * гарантирует результат, а шаг `research` без источников падает, поэтому
 * пробуем провайдеров по порядку и берём первого, кто отдал непустую выдачу.
 *
 * Пустая выдача и ошибка источника — одинаково «идём дальше»: для вызывающего
 * кода важен итог. Не терпим только два случая — отмену задачи (зачем бить по
 * следующим источникам, если работу сняли) и `internal_error` (это наш баг,
 * его нельзя прятать за удачным ответом другого источника).
 */

import { AppError, isAppError } from '@seoart/shared';
import { type SerpCallOptions, type SerpProvider, type SerpResult } from './types';

/** Код ошибки провайдера для журнала: сообщения наружу не показываем. */
function failureCode(error: unknown): string {
  if (isAppError(error)) {
    return error.code;
  }
  return error instanceof Error ? error.name : 'unknown';
}

/** Работу сняли (AbortSignal) — цепочку дальше не тянем. */
function isAborted(signal: AbortSignal | undefined, error: unknown): boolean {
  if (signal?.aborted === true) {
    return true;
  }
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/**
 * Обернуть провайдеров в один: `providers[0]` основной, остальные — запасные.
 * Возвращает первый непустой результат; имена провайдеров, которые ничего не
 * дали, попадают в `details` итоговой ошибки — по ним видно, кто сдох.
 *
 * @throws AppError `internal_error`, если список пуст (ошибка сборки deps).
 */
export function createFallbackSerpProvider(providers: readonly SerpProvider[]): SerpProvider {
  if (providers.length === 0) {
    throw new AppError('internal_error', 'Fallback-провайдер собран без источников выдачи');
  }

  return {
    name: providers.map((provider) => provider.name).join('+'),
    async search(query: string, limit: number, callOptions?: SerpCallOptions): Promise<SerpResult[]> {
      const trimmed = query.trim();
      if (trimmed === '') {
        throw new AppError('validation_error', 'Поисковый запрос не может быть пустым');
      }

      const attempts: { provider: string; outcome: string }[] = [];
      for (const provider of providers) {
        try {
          const results = await provider.search(trimmed, limit, callOptions);
          if (results.length > 0) {
            return results;
          }
          attempts.push({ provider: provider.name, outcome: 'empty' });
        } catch (error) {
          if (isAppError(error) && error.code === 'internal_error') {
            throw error;
          }
          if (isAborted(callOptions?.signal, error)) {
            throw error;
          }
          attempts.push({ provider: provider.name, outcome: failureCode(error) });
        }
      }

      throw new AppError('external_service_error', 'Поиск не дал результатов ни у одного источника', {
        details: { reason: 'empty_serp', providers: attempts.map((item) => item.provider), attempts },
      });
    },
  };
}
