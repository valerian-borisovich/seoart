/**
 * Тесты POST/GET /api/webhooks: в базу уходит шифротекст, клиент получает
 * open-текст ровно один раз, список секретов не знает вовсе.
 *
 * Postgres не поднимаем: `getDb` — фейк, который помнит SQL и параметры каждого
 * запроса и отдаёт заранее заготовленные строки (по очереди). Сессия тоже
 * подменена: `getCurrentActor` читает переключатель ниже, чтобы проверить ветку
 * «нет сессии» без Next-контекста.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Ключ шифрования, подставленный в окружение на время тестов. */
const KEY_HEX = '33'.repeat(32);
const KEY = Buffer.from(KEY_HEX, 'hex');

interface CapturedQuery {
  readonly sql: string;
  readonly values: readonly unknown[];
}

const dbStub = vi.hoisted(() => {
  const queries: CapturedQuery[] = [];
  const queuedRows: unknown[][] = [];
  const $client = (strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ sql: strings.join('?'), values });
    return Promise.resolve(queuedRows.shift() ?? []);
  };
  return { queries, queuedRows, $client };
});

const sessionStub = vi.hoisted(() => ({ signedIn: true }));

vi.mock('@seoart/db', () => ({
  getDb: () => ({ $client: dbStub.$client }),
}));

vi.mock('../../../lib/session', () => ({
  getCurrentActor: async () =>
    sessionStub.signedIn ? { account: { id: 'account-test' } } : null,
}));

const { GET, POST } = await import('./route');
const { WEBHOOK_SECRET_PREFIX, openWebhookSecret } = await import('../../../lib/webhook-secret');

/** POST с телом `{ url, events }`. */
function createRequest(payload: Record<string, unknown>): Request {
  return new Request('http://localhost:3000/api/webhooks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function insertQuery(): CapturedQuery | undefined {
  return dbStub.queries.find((query) => query.sql.includes('INSERT INTO webhooks'));
}

beforeEach(() => {
  dbStub.queries.length = 0;
  dbStub.queuedRows.length = 0;
  sessionStub.signedIn = true;
  vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', KEY_HEX);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/webhooks', () => {
  it('в INSERT — v1-шифротекс, в ответе — open-текст, и это разные строки', async () => {
    dbStub.queuedRows.push([{ id: 'project-1' }], [{ id: 'webhook-1' }]);

    const response = await POST(
      createRequest({ url: 'https://example.com/hook', events: ['article.published'] }),
    );

    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string; url: string; secret: string };
    expect(body.id).toBe('webhook-1');
    expect(body.secret).toMatch(/^[0-9a-f]{64}$/);

    const insert = insertQuery();
    expect(insert).toBeDefined();
    // Параметры INSERT: [project_id, url, secret, events].
    const stored = insert?.values[2];
    expect(typeof stored).toBe('string');
    expect(String(stored).startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true);
    expect(stored).not.toBe(body.secret);
    expect(String(stored)).not.toContain(body.secret);
    expect(openWebhookSecret(String(stored), KEY)).toBe(body.secret);
  });

  it('без ключа шифрования — 500, строка в `webhooks` не появляется', async () => {
    vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', '');
    vi.stubEnv('SESSION_SECRET', '');
    dbStub.queuedRows.push([{ id: 'project-1' }]);

    const response = await POST(
      createRequest({ url: 'https://example.com/hook', events: ['article.published'] }),
    );

    expect(response.status).toBe(500);
    expect(insertQuery()).toBeUndefined();
  });

  it('без сессии — 401 и никаких запросов к базе', async () => {
    sessionStub.signedIn = false;

    const response = await POST(
      createRequest({ url: 'https://example.com/hook', events: ['article.published'] }),
    );

    expect(response.status).toBe(401);
    expect(dbStub.queries).toHaveLength(0);
  });
});

describe('GET /api/webhooks', () => {
  it('секрета нет в ответе, даже если строка пришла с колонкой secret', async () => {
    dbStub.queuedRows.push([
      {
        id: 'webhook-1',
        project_id: 'project-1',
        project_name: 'Проект',
        url: 'https://example.com/hook',
        events: ['article.published'],
        is_active: true,
        created_at: '2026-11-24T00:00:00.000Z',
        // Так выглядит значение колонки в БД. В SELECT этой колонки нет, и в
        // ответе быть не может: ответ собирается явным списком полей.
        secret: 'v1:cGl2OQ==:dGFnMTIzNDU2Nzg5MDEyMw==:Y2lwaGVy',
      },
    ]);

    const response = await GET();

    expect(response.status).toBe(200);
    const json = (await response.json()) as { webhooks: Array<Record<string, unknown>> };
    expect(json.webhooks[0]?.id).toBe('webhook-1');
    expect(Object.keys(json.webhooks[0] ?? {})).not.toContain('secret');
    expect(JSON.stringify(json)).not.toContain('v1:');
  });
});
