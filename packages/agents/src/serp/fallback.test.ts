import { describe, expect, it } from 'vitest';

import { AppError } from '@seoart/shared';

import { createFallbackSerpProvider } from './fallback';
import { type SerpCallOptions, type SerpProvider, type SerpResult } from './types';

const RESULT: SerpResult = {
  url: 'https://example.com/guide',
  title: 'Руководство',
  snippet: 'Как делать SEO',
};

interface Stub {
  readonly provider: SerpProvider;
  readonly calls: { query: string; limit: number; signal?: AbortSignal }[];
}

/** Провайдер-заглушка: фиксирует вызовы и ведёт себя по `handler`. */
function stub(name: string, handler: () => SerpResult[] | Promise<SerpResult[]>): Stub {
  const calls: Stub['calls'] = [];
  return {
    calls,
    provider: {
      name,
      async search(query: string, limit: number, callOptions?: SerpCallOptions) {
        calls.push({ query, limit, ...(callOptions?.signal ? { signal: callOptions.signal } : {}) });
        return handler();
      },
    },
  };
}

/** Заглушка, которая всегда отдаёт пустую выдачу. */
function emptyStub(name: string): Stub {
  return stub(name, () => []);
}

describe('createFallbackSerpProvider', () => {
  it('берёт первого непустого и прекращает обход', async () => {
    const primary = stub('bing', () => [RESULT]);
    const backup = stub('duckduckgo', () => [RESULT]);

    const composite = createFallbackSerpProvider([primary.provider, backup.provider]);
    const results = await composite.search('seo blog guide', 5);

    expect(composite.name).toBe('bing+duckduckgo');
    expect(results).toEqual([RESULT]);
    expect(primary.calls).toHaveLength(1);
    expect(backup.calls).toHaveLength(0);
  });

  it('при пустой выдаче основного идёт к запасному', async () => {
    const primary = stub('bing', () => []);
    const backup = stub('duckduckgo', () => [RESULT]);

    const results = await createFallbackSerpProvider([primary.provider, backup.provider]).search(
      '  seo blog guide  ',
      5,
    );

    expect(results).toEqual([RESULT]);
    expect(primary.calls[0]).toMatchObject({ query: 'seo blog guide', limit: 5 });
    expect(backup.calls).toHaveLength(1);
  });

  it('при ошибке основного берёт запасного', async () => {
    const primary = stub('bing', () => {
      throw new AppError('rate_limited', 'Bing: слишком много запросов');
    });
    const backup = stub('duckduckgo', () => [RESULT]);

    await expect(
      createFallbackSerpProvider([primary.provider, backup.provider]).search('запрос', 3),
    ).resolves.toEqual([RESULT]);
    expect(backup.calls).toHaveLength(1);
  });

  it('все пустые — external_service_error с поимённым списком источников', async () => {
    const primary = stub('bing', () => []);
    const backup = stub('duckduckgo', () => []);

    await expect(
      createFallbackSerpProvider([primary.provider, backup.provider]).search('запрос', 5),
    ).rejects.toMatchObject({
      code: 'external_service_error',
      message: 'Поиск не дал результатов ни у одного источника',
      details: {
        reason: 'empty_serp',
        providers: ['bing', 'duckduckgo'],
        attempts: [
          { provider: 'bing', outcome: 'empty' },
          { provider: 'duckduckgo', outcome: 'empty' },
        ],
      },
    });
  });

  it('все упали — в детали идут коды ошибок, а не чужие сообщения', async () => {
    const primary = stub('bing', () => {
      throw new AppError('forbidden', 'Bing: отказал в доступе');
    });
    const backup = stub('duckduckgo', () => {
      throw new Error('socket hang up');
    });

    const error = await createFallbackSerpProvider([primary.provider, backup.provider])
      .search('запрос', 5)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AppError);
    const details = (error as AppError).details as {
      attempts: { provider: string; outcome: string }[];
    };
    expect(details.attempts).toEqual([
      { provider: 'bing', outcome: 'forbidden' },
      { provider: 'duckduckgo', outcome: 'Error' },
    ]);
  });

  it('internal_error не прячет за удачным запасным: это наш баг', async () => {
    const primary = stub('bing', () => {
      throw new AppError('internal_error', 'Что-то сломалось в коде');
    });
    const backup = stub('duckduckgo', () => [RESULT]);

    await expect(
      createFallbackSerpProvider([primary.provider, backup.provider]).search('запрос', 5),
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect(backup.calls).toHaveLength(0);
  });

  it('отменённый запрос дальше не ходит по источникам', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    const primary = stub('bing', () => {
      throw abortError;
    });
    const backup = stub('duckduckgo', () => [RESULT]);

    await expect(
      createFallbackSerpProvider([primary.provider, backup.provider]).search('запрос', 5, {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toBe(abortError);
    expect(backup.calls).toHaveLength(0);
  });

  it('пробрасывает сигнал и лимит каждому источнику', async () => {
    const controller = new AbortController();
    const primary = stub('bing', () => []);
    const backup = stub('duckduckgo', () => [RESULT]);

    await createFallbackSerpProvider([primary.provider, backup.provider]).search('запрос', 7, {
      signal: controller.signal,
    });

    expect(primary.calls[0]?.signal).toBe(controller.signal);
    expect(backup.calls[0]).toMatchObject({ limit: 7, signal: controller.signal });
  });

  it('пустой запрос — ошибка валидации, источники не трогает', async () => {
    const primary = emptyStub('bing');

    await expect(createFallbackSerpProvider([primary.provider]).search('   ', 5)).rejects.toMatchObject({
      code: 'validation_error',
    });
    expect(primary.calls).toHaveLength(0);
  });

  it('цепочка без источников — ошибка сборки зависимостей', () => {
    expect(() => createFallbackSerpProvider([])).toThrowError(
      expect.objectContaining({ code: 'internal_error' }),
    );
  });
});
