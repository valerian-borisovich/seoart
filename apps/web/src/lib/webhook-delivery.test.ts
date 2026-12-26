import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ARTICLE_PUBLISHED_EVENT,
  buildPayload,
  deliverWebhook,
  isPrivateHost,
  signatureHeader,
  validateWebhookUrl,
} from './webhook-delivery';
import { KNOWN_EVENTS, parseWebhookCreateBody } from './webhook-copy';
import { SafeFetchError, type SafeFetch } from './safe-fetch';
import { sealWebhookSecret } from './webhook-secret';

describe('signatureHeader', () => {
  it('формат: sha256=<64 hex>', () => {
    expect(signatureHeader('secret', 'body')).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  it('детерминирован: тот же секрет + тело → та же подпись', () => {
    expect(signatureHeader('s', 'b')).toBe(signatureHeader('s', 'b'));
  });

  it('разный секрет → разная подпись', () => {
    expect(signatureHeader('s1', 'b')).not.toBe(signatureHeader('s2', 'b'));
  });

  it('разное тело → разная подпись', () => {
    expect(signatureHeader('s', 'b1')).not.toBe(signatureHeader('s', 'b2'));
  });
});

describe('buildPayload', () => {
  it('содержит event, article.slug/title/publishedAt и sentAt', () => {
    const body = buildPayload({
      slug: 'my-slug',
      title: 'My title',
      publishedAt: '2026-11-24T00:00:00.000Z',
      sentAt: '2026-11-24T00:00:01.000Z',
    });
    const parsed = JSON.parse(body) as Record<string, unknown>;
    expect(parsed.event).toBe(ARTICLE_PUBLISHED_EVENT);
    expect(parsed.article).toEqual({
      slug: 'my-slug',
      title: 'My title',
      publishedAt: '2026-11-24T00:00:00.000Z',
    });
    expect(parsed.sentAt).toBe('2026-11-24T00:00:01.000Z');
  });

  it('детерминирован: те же аргументы → те же байты', () => {
    const args = {
      slug: 'a',
      title: 'b',
      publishedAt: 'p',
      sentAt: 's',
    };
    expect(buildPayload(args)).toBe(buildPayload(args));
  });
});

describe('isPrivateHost', () => {
  it('отклоняет localhost и пустой хост', () => {
    expect(isPrivateHost('localhost')).toBe(true);
    expect(isPrivateHost('')).toBe(true);
  });

  it('отклоняет RFC1918 и link-local IPv4', () => {
    expect(isPrivateHost('127.0.0.1')).toBe(true);
    expect(isPrivateHost('10.0.0.1')).toBe(true);
    expect(isPrivateHost('172.16.0.1')).toBe(true);
    expect(isPrivateHost('172.31.255.255')).toBe(true);
    expect(isPrivateHost('169.254.1.1')).toBe(true);
    expect(isPrivateHost('0.0.0.0')).toBe(true);
  });

  it('отклоняет .local / .internal / .lan суффиксы', () => {
    expect(isPrivateHost('foo.local')).toBe(true);
    expect(isPrivateHost('db.internal')).toBe(true);
    expect(isPrivateHost('nas.lan')).toBe(true);
  });

  it('принимает публичные хосты', () => {
    expect(isPrivateHost('example.com')).toBe(false);
    expect(isPrivateHost('api.seobotai.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('1.1.1.1')).toBe(false);
  });

  it('отклоняет 192.168/16, 100.64/10 и отображённые IPv6', () => {
    expect(isPrivateHost('192.168.1.1')).toBe(true);
    expect(isPrivateHost('100.64.0.1')).toBe(true);
    expect(isPrivateHost('::ffff:10.0.0.1')).toBe(true);
    expect(isPrivateHost('::ffff:192.168.0.1')).toBe(true);
  });
});

describe('validateWebhookUrl', () => {
  it('принимает https-URL', () => {
    expect(validateWebhookUrl('https://example.com/hooks')).toBeNull();
  });

  it('отклоняет ftp:// и file://', () => {
    expect(validateWebhookUrl('ftp://example.com')).toBe('url_scheme');
    expect(validateWebhookUrl('file:///etc/passwd')).toBe('url_scheme');
  });

  it('отклоняет localhost', () => {
    expect(validateWebhookUrl('http://localhost:3000/x')).toBe('url_private_host');
  });

  it('отклоняет битые URL', () => {
    expect(validateWebhookUrl('not a url')).toBe('url_parse');
    expect(validateWebhookUrl('')).toBe('url_length');
  });

  it('отклоняет 192.168 литерал', () => {
    expect(validateWebhookUrl('https://192.168.1.1/h')).toBe('url_private_host');
  });
});

describe('parseWebhookCreateBody', () => {
  it('принимает валидное тело', () => {
    const result = parseWebhookCreateBody({
      url: 'https://example.com/h',
      events: ['article.published'],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.events).toEqual(KNOWN_EVENTS);
    }
  });

  it('отклоняет пустой events', () => {
    const result = parseWebhookCreateBody({ url: 'https://example.com', events: [] });
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.code).toBe('events_empty');
    }
  });

  it('отклоняет неизвестное событие', () => {
    const result = parseWebhookCreateBody({
      url: 'https://example.com',
      events: ['article.deleted'],
    });
    expect(result.ok).toBe(false);
    if (result.ok === false) {
      expect(result.code).toBe('events_unknown');
    }
  });

  it('убирает дубли в events', () => {
    const result = parseWebhookCreateBody({
      url: 'https://example.com',
      events: ['article.published', 'article.published'],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.events).toEqual(['article.published']);
    }
  });
});

/**
 * deliverWebhook с подменённым `fetchImpl` (SafeFetch) и поддельным db:
 * `upsertDelivery` уходит в tagged-template `db.$client`, поэтому стаб
 * просто собирает SQL и значения. Сеть не нужна.
 */
describe('deliverWebhook', () => {
  const baseInput = {
    webhookId: 'wh-1',
    articleId: 'art-1',
    url: 'https://example.com/hook',
    secret: 's',
    slug: 'my-slug',
    title: 'My title',
    publishedAt: '2026-11-24T00:00:00.000Z',
  };

  function makeFakeDb(): { db: never; queries: Array<readonly unknown[]> } {
    const queries: Array<readonly unknown[]> = [];
    const client = (_strings: TemplateStringsArray, ...values: readonly unknown[]) => {
      queries.push(values);
      return Promise.resolve([]);
    };
    return { db: { $client: client } as never, queries };
  }

  it('успех 200: один вызов, тело с подписью, ok', async () => {
    const seen: Array<{ url: string; init?: Parameters<SafeFetch>[1] }> = [];
    const fetchImpl: SafeFetch = async (url, init) => {
      seen.push({ url, init });
      return { status: 200, ok: true, headers: { get: () => null }, text: () => Promise.resolve(''), json: () => Promise.resolve(null) };
    };
    const { db, queries } = makeFakeDb();
    const result = await deliverWebhook(db, baseInput, { fetchImpl, sleepImpl: async () => {} });

    expect(result).toEqual({ ok: true, attempts: 1, error: null });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(baseInput.url);
    expect(seen[0]?.init?.method).toBe('POST');
    expect(seen[0]?.init?.body).toContain('"event":"article.published"');
    expect(seen[0]?.init?.headers?.['x-seoart-signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    // Значения INSERT: [webhookId, articleId, event, url, status, ok, error, attempts].
    expect(queries[0]?.[4]).toBe(200);
    expect(queries[0]?.[5]).toBe(true);
    expect(queries[0]?.[6]).toBeNull();
  });

  it('302 — не следует: http_302 после 3 попыток', async () => {
    let calls = 0;
    const fetchImpl: SafeFetch = async () => {
      calls += 1;
      return { status: 302, ok: false, headers: { get: () => null }, text: () => Promise.resolve(''), json: () => Promise.resolve(null) };
    };
    const { db } = makeFakeDb();
    const result = await deliverWebhook(db, baseInput, { fetchImpl, sleepImpl: async () => {} });

    expect(calls).toBe(3);
    expect(result).toEqual({ ok: false, attempts: 3, error: 'http_302' });
  });

  it("SafeFetchError('blocked') → error 'blocked', попыток 3", async () => {
    const fetchImpl: SafeFetch = async () => {
      throw new SafeFetchError('blocked');
    };
    const { db, queries } = makeFakeDb();
    const result = await deliverWebhook(db, baseInput, { fetchImpl, sleepImpl: async () => {} });

    expect(result).toEqual({ ok: false, attempts: 3, error: 'blocked' });
    expect(queries[0]?.[6]).toBe('blocked');
  });

  it('произвольная ошибка транспорта → network_error без сырого текста', async () => {
    const fetchImpl: SafeFetch = async () => {
      throw new TypeError('getaddrinfo ENOTFOUND evil.internal');
    };
    const { db } = makeFakeDb();
    const result = await deliverWebhook(db, baseInput, { fetchImpl, sleepImpl: async () => {} });

    expect(result.error).toBe('network_error');
    expect(JSON.stringify(result)).not.toContain('ENOTFOUND');
  });

  /**
   * В колонке `webhooks.secret` теперь лежит шифротекст `v1:…` (см.
   * `./webhook-secret`), а не open-текст. Ключ — из окружения, поэтому он
   * подставляется стабом только вокруг этих тестов.
   */
  describe('секрет из БД: v1-шифротекст, старый plain и нечитаемое значение', () => {
    const KEY_HEX = '22'.repeat(32);
    const KEY = Buffer.from(KEY_HEX, 'hex');
    const PLAIN = 'a'.repeat(64);

    beforeEach(() => {
      vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', KEY_HEX);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function okResponse(): Response {
      return new Response('', { status: 200 });
    }

    function okFetch(seen: Array<Parameters<SafeFetch>[1]>): SafeFetch {
      return async (_url, init) => {
        seen.push(init);
        return okResponse();
      };
    }

    /** Заменить символ в середине шифротекста — значение перестает расшифровываться. */
    function corrupt(stored: string): string {
      const parts = stored.split(':');
      const cipher = parts[3] ?? '';
      const index = Math.floor(cipher.length / 2);
      parts[3] = `${cipher.slice(0, index)}${cipher[index] === 'A' ? 'B' : 'A'}${cipher.slice(index + 1)}`;
      return parts.join(':');
    }

    it('v1-значение: подпись считается по расшифрованному секрету', async () => {
      const seen: Array<Parameters<SafeFetch>[1]> = [];
      const { db } = makeFakeDb();
      const stored = sealWebhookSecret(PLAIN, KEY);

      const result = await deliverWebhook(
        db,
        { ...baseInput, secret: stored },
        { fetchImpl: okFetch(seen), sleepImpl: async () => {} },
      );

      expect(result).toEqual({ ok: true, attempts: 1, error: null });
      const rawBody = String(seen[0]?.body);
      const sent = seen[0]?.headers?.['x-seoart-signature'];
      expect(sent).toBe(signatureHeader(PLAIN, rawBody));
      expect(sent).not.toBe(signatureHeader(stored, rawBody));
    });

    it('старый plain-секрет подписывается как раньше', async () => {
      const seen: Array<Parameters<SafeFetch>[1]> = [];
      const { db } = makeFakeDb();

      const result = await deliverWebhook(db, baseInput, {
        fetchImpl: okFetch(seen),
        sleepImpl: async () => {},
      });

      expect(result).toEqual({ ok: true, attempts: 1, error: null });
      expect(seen[0]?.headers?.['x-seoart-signature']).toBe(
        signatureHeader(baseInput.secret, String(seen[0]?.body)),
      );
    });

    it('испорченный шифротекст: ни одного запроса, attempts 0, короткий код', async () => {
      let calls = 0;
      const fetchImpl: SafeFetch = async () => {
        calls += 1;
        return okResponse();
      };
      const { db, queries } = makeFakeDb();
      const stored = sealWebhookSecret(PLAIN, KEY);

      const result = await deliverWebhook(
        db,
        { ...baseInput, secret: corrupt(stored) },
        { fetchImpl, sleepImpl: async () => {} },
      );

      expect(calls).toBe(0);
      expect(result).toEqual({ ok: false, attempts: 0, error: 'secret_unreadable' });
      // Строка журнала при этом есть: [webhookId, articleId, event, url,
      // status, ok, error, attempts].
      expect(queries[0]?.[6]).toBe('secret_unreadable');
      expect(queries[0]?.[7]).toBe(0);
      const serialized = JSON.stringify([result, queries]);
      expect(serialized).not.toContain(PLAIN);
      expect(serialized).not.toContain(stored.slice(0, 24));
    });

    it('ключ не подошёл: та же ошибка доставки, запрос не уходит', async () => {
      let calls = 0;
      const fetchImpl: SafeFetch = async () => {
        calls += 1;
        return okResponse();
      };
      const { db } = makeFakeDb();
      const stored = sealWebhookSecret(PLAIN, Buffer.alloc(32, 0x77));

      const result = await deliverWebhook(
        db,
        { ...baseInput, secret: stored },
        { fetchImpl, sleepImpl: async () => {} },
      );

      expect(calls).toBe(0);
      expect(result).toEqual({ ok: false, attempts: 0, error: 'secret_unreadable' });
    });

    it('ключа нет в окружении: secret_key_unavailable, а не падение approve', async () => {
      let calls = 0;
      const fetchImpl: SafeFetch = async () => {
        calls += 1;
        return okResponse();
      };
      const { db } = makeFakeDb();
      const stored = sealWebhookSecret(PLAIN, KEY);
      vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', '');
      vi.stubEnv('SESSION_SECRET', '');

      const result = await deliverWebhook(
        db,
        { ...baseInput, secret: stored },
        { fetchImpl, sleepImpl: async () => {} },
      );

      expect(calls).toBe(0);
      expect(result).toEqual({ ok: false, attempts: 0, error: 'secret_key_unavailable' });
    });
  });
});
