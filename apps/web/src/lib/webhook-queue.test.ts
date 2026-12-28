import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  WEBHOOK_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_MS,
  enqueueWebhookDeliveries,
  webhookJobId,
  webhookRetryDelayMs,
  type AddWebhookJob,
  type WebhookJobData,
} from './webhook-queue';

/**
 * Тесты обвязки очереди: расписание пауз, детерминированный id задачи и
 * постановка. Настоящие Redis/Queue/Worker не поднимаем — `addJob` подменён,
 * поэтому модуль в этих тестах никто не коннектится.
 */
describe('webhookRetryDelayMs', () => {
  it('1 мин → 5 мин → 30 мин → 2 ч → 6 ч', () => {
    expect(webhookRetryDelayMs(1)).toBe(60_000);
    expect(webhookRetryDelayMs(2)).toBe(300_000);
    expect(webhookRetryDelayMs(3)).toBe(1_800_000);
    expect(webhookRetryDelayMs(4)).toBe(7_200_000);
    expect(webhookRetryDelayMs(5)).toBe(21_600_000);
  });

  it('после конца расписания держимся последней паузы, а не растём в бесконечность', () => {
    expect(webhookRetryDelayMs(6)).toBe(21_600_000);
    expect(webhookRetryDelayMs(99)).toBe(21_600_000);
  });

  it('нулевые и отрицательные попытки не выводят за край массива', () => {
    expect(webhookRetryDelayMs(0)).toBe(60_000);
    expect(webhookRetryDelayMs(-5)).toBe(60_000);
  });

  it('у каждой повторной попытки есть своя пауза: attempts = попыток + 1', () => {
    expect(WEBHOOK_RETRY_DELAYS_MS).toHaveLength(5);
    expect(WEBHOOK_ATTEMPTS).toBe(6);
    expect(WEBHOOK_ATTEMPTS).toBe(WEBHOOK_RETRY_DELAYS_MS.length + 1);
  });
});

describe('webhookJobId', () => {
  const DELIVERY_ID = 'd1111111-1111-4111-8111-111111111111';

  it('детерминирован и содержит id доставки', () => {
    expect(webhookJobId(DELIVERY_ID)).toBe(webhookJobId(DELIVERY_ID));
    expect(webhookJobId(DELIVERY_ID)).toContain(DELIVERY_ID);
  });

  it('разные доставки — разные jobId: две строки журнала не схлопнутся в одну задачу', () => {
    expect(webhookJobId(DELIVERY_ID)).not.toBe(webhookJobId(`${DELIVERY_ID.slice(0, -1)}2`));
  });
});

/* -------------------------------------------------------------------------- */
/*                         enqueueWebhookDeliveries                           */
/* -------------------------------------------------------------------------- */

interface FakeQuery {
  readonly text: string;
  readonly values: readonly unknown[];
}

/** Поддельный db: tagged template, который по тексту запроса решает, что вернуть. */
function makeFakeDb(respond: (text: string) => readonly unknown[] = () => []): {
  db: never;
  queries: FakeQuery[];
} {
  const queries: FakeQuery[] = [];
  const client = (strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.raw.join('?'), values });
    return Promise.resolve(respond(strings.raw.join('?')));
  };
  return { db: { $client: client } as never, queries };
}

function queryWith(queries: readonly FakeQuery[], needle: string): FakeQuery | undefined {
  return queries.find((query) => query.text.includes(needle));
}

/** База с двумя активными webhook'ами статьи: INSERT отдаёт новый id строки журнала. */
function dbWithTwoWebhooks(): { db: never; queries: FakeQuery[] } {
  let next = 0;
  return makeFakeDb((text) => {
    if (text.includes('INSERT INTO webhook_deliveries')) {
      next += 1;
      return [{ id: `del-${next}` }];
    }
    if (text.includes('FROM webhooks w')) {
      return [
        { id: 'wh-1', url: 'https://example.com/hook' },
        { id: 'wh-2', url: 'https://example.org/hook' },
      ];
    }
    return [];
  });
}

describe('enqueueWebhookDeliveries', () => {
  // Постановка задачи падает громко: ловим лог, чтобы он не мешал выводу теста.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('одна задача на каждую созданную строку, счётчик — число поставленных', async () => {
    const fake = dbWithTwoWebhooks();
    const jobs: WebhookJobData[] = [];
    const addJob: AddWebhookJob = async (data) => {
      jobs.push(data);
      return { id: webhookJobId(data.deliveryId) };
    };

    const enqueued = await enqueueWebhookDeliveries(fake.db, 'art-1', { addJob });

    expect(jobs).toEqual([{ deliveryId: 'del-1' }, { deliveryId: 'del-2' }]);
    expect(enqueued).toBe(2);
    // Успешные строки не помечаем ошибкой: `error` остаётся NULL из INSERT.
    expect(queryWith(fake.queries, 'UPDATE webhook_deliveries')).toBeUndefined();
  });

  it('Redis упал на первой задаче: строку помечили, остальные поставили', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = dbWithTwoWebhooks();
    const jobs: WebhookJobData[] = [];
    const addJob: AddWebhookJob = async (data) => {
      if (data.deliveryId === 'del-1') {
        throw new Error('Connection is closed.');
      }
      jobs.push(data);
    };

    const enqueued = await enqueueWebhookDeliveries(fake.db, 'art-1', { addJob });

    expect(jobs).toEqual([{ deliveryId: 'del-2' }]);
    expect(enqueued).toBe(1);
    expect(queryWith(fake.queries, "SET error = 'enqueue_failed'")?.values).toEqual(['del-1']);
    expect(log).toHaveBeenCalledTimes(1);
    // Ни секрета, ни тела в логе: только id доставки и сообщение Redis'а.
    expect(log.mock.calls[0]?.[1]).toBe('del-1');
  });

  it("ни одного webhook'а — ни задач, ни помеченных строк", async () => {
    const fake = makeFakeDb();
    const addJob = vi.fn<AddWebhookJob>();

    await expect(enqueueWebhookDeliveries(fake.db, 'art-1', { addJob })).resolves.toBe(0);
    expect(addJob).not.toHaveBeenCalled();
  });
});
