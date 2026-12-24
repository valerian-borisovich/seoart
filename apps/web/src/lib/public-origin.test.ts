import { afterEach, describe, expect, it, vi } from 'vitest';
import * as shared from '@seoart/shared';

import { publicOrigin } from './public-origin';

let envSpy: ReturnType<typeof vi.spyOn> | undefined;

/**
 * `getEnv` кэширует результат первого вызова, а тестам нужны разные значения
 * `PUBLIC_URL`/`APP_URL` — шпигуем `getEnv`, чтобы `public-origin.ts` видел
 * нужный env. Сбрасываем после каждого теста.
 */
function setEnv(APP_URL: string, PUBLIC_URL?: string) {
  envSpy?.mockRestore();
  envSpy = vi
    .spyOn(shared, 'getEnv')
    .mockReturnValue({ APP_URL, PUBLIC_URL } as unknown as ReturnType<typeof shared.getEnv>);
}

/**
 * Фейк запроса: раньше сюда клали поддельные `host`/`x-forwarded-*`. Теперь
 * параметр нужен только чтобы проверить — его содержимое не влияет на ответ.
 */
function makeRequest(headers: Record<string, string>): {
  headers: { get(name: string): string | null };
} {
  return { headers: { get: (name: string) => headers[name.toLowerCase()] ?? null } };
}

describe('publicOrigin', () => {
  afterEach(() => {
    envSpy?.mockRestore();
    envSpy = undefined;
  });

  it('берёт PUBLIC_URL, если он задан', () => {
    setEnv('http://localhost:3000', 'https://e9c2-aaaa.ngrok-free.app');

    expect(publicOrigin()).toBe('https://e9c2-aaaa.ngrok-free.app');
  });

  it('без PUBLIC_URL берёт APP_URL', () => {
    setEnv('http://144.31.227.96');

    expect(publicOrigin()).toBe('http://144.31.227.96');
  });

  it('завершающий слэш срезает, чтобы не выходило «//verify»', () => {
    setEnv('http://144.31.227.96/', 'https://app.example.com/');

    expect(publicOrigin()).toBe('https://app.example.com');
  });

  it('подменённый Host игнорируется: ссылка ведёт на настроенный адрес', () => {
    setEnv('http://144.31.227.96');

    const request = makeRequest({ host: 'attacker.example' });

    expect(publicOrigin(request)).toBe('http://144.31.227.96');
  });

  it('подменённые x-forwarded-host и x-forwarded-proto игнорируются', () => {
    setEnv('http://144.31.227.96', 'https://app.example.com');

    const request = makeRequest({
      host: 'localhost:3000',
      'x-forwarded-host': 'attacker.example, app.example.com',
      'x-forwarded-proto': 'https',
    });

    expect(publicOrigin(request)).toBe('https://app.example.com');
  });

  it('кривые значения в заголовках не влияют и не роняют функцию', () => {
    setEnv('http://144.31.227.96');

    for (const host of ['', 'user@app.com', 'app.com/verify?token=abc', 'app com.com', 'app.com:0']) {
      expect(publicOrigin(makeRequest({ host, 'x-forwarded-proto': 'ftp' }))).toBe(
        'http://144.31.227.96',
      );
    }
  });
});
