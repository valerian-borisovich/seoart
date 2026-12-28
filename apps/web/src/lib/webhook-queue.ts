/**
 * Очередь доставки webhook'ов: фоновые повторы вместо ожидания в approve.
 * Approve только заводит строки журнала и ставит задачи, а доставками и
 * паузами занимается воркер внутри процесса web (`instrumentation.ts`).
 * `jobId` детерминирован из id доставки: одна строка не уедет в очередь
 * дважды. Модуль серверный (BullMQ и Redis) — в клиент не импортировать.
 */

import { Queue, UnrecoverableError, Worker, type Processor } from 'bullmq';
import { getDb, type Db } from '@seoart/db';
import { getEnv } from '@seoart/shared';

import type { SafeFetch } from './safe-fetch';
import {
  WebhookDeliveryError,
  createPendingDeliveries,
  processWebhookDelivery,
} from './webhook-delivery';

/** Полное имя очереди: префикс `seoart:` — Redis на машине общий с другими проектами. */
export const WEBHOOK_QUEUE_NAME = 'seoart:webhook.deliver';

/** Имя задачи внутри очереди. */
export const WEBHOOK_JOB_NAME = 'deliver';

/** Попыток на задачу: первая + `WEBHOOK_RETRY_DELAYS_MS.length` повторных. */
export const WEBHOOK_ATTEMPTS = 6;

/** Паузы перед повторами: 1 мин → 5 мин → 30 мин → 2 ч → 6 ч (своя стратегия backoff'а). */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [
  60_000, 300_000, 1_800_000, 7_200_000, 21_600_000,
];

/** Резерв, если расписание пустое: без него тип паузы был бы `number | undefined`. */
const FALLBACK_RETRY_DELAY_MS = 60_000;

/** Имя нестандартной стратегии паузы: по нему BullMQ зовёт нашу функцию. */
const RETRY_BACKOFF_TYPE = 'seoart-webhook-retry';

/** Префикс ключей, если в имени очереди вдруг не оказалось `:`. */
const DEFAULT_KEY_PREFIX = 'bull';

/** Ключ слота в `globalThis`: по нему узнаём, что воркер уже запущен. */
const WORKER_SLOT_KEY = '__seoartWebhookDeliveryWorker';

/** `seoart:webhook.deliver` → prefix `seoart` + name `webhook.deliver` (`:` в имени BullMQ запрещён). */
function queueRef(qualifiedName: string): { prefix: string; name: string } {
  const separator = qualifiedName.indexOf(':');
  if (separator < 0) {
    return { prefix: DEFAULT_KEY_PREFIX, name: qualifiedName };
  }
  return {
    prefix: qualifiedName.slice(0, separator),
    name: qualifiedName.slice(separator + 1),
  };
}

/** Данные задачи: только id доставки; остальное обработчик читает из БД. */
export interface WebhookJobData {
  readonly deliveryId: string;
}

/** Пауза после `attemptsMade` попыток: 1 → 1 мин, … 5 → 6 ч, дальше последняя. */
export function webhookRetryDelayMs(attemptsMade: number): number {
  const lastIndex = WEBHOOK_RETRY_DELAYS_MS.length - 1;
  const index = Math.min(Math.max(attemptsMade - 1, 0), lastIndex);
  return WEBHOOK_RETRY_DELAYS_MS[index] ?? FALLBACK_RETRY_DELAY_MS;
}

/** Детерминированный id задачи: повторная `add` с тем же id — та же задача. */
export function webhookJobId(deliveryId: string): string {
  return `${WEBHOOK_JOB_NAME}-${deliveryId}`;
}

/** Redis из окружения; проверка в момент создания очереди, а не на импорте модуля. */
function webhookRedisUrl(): string {
  const url = getEnv().REDIS_URL;
  if (url === undefined) {
    throw new Error(
      'REDIS_URL не задан: webhook-доставка в очередь невозможна. ' +
        'Значение вида redis://redis:6379 — в .env',
    );
  }
  return url;
}

/** Очередь доставки: attempts и паузы в `defaultJobOptions`; упавшие задачи не удаляем. */
export function createWebhookQueue(): Queue<WebhookJobData, unknown> {
  const ref = queueRef(WEBHOOK_QUEUE_NAME);
  return new Queue<WebhookJobData, unknown>(ref.name, {
    connection: { url: webhookRedisUrl() },
    prefix: ref.prefix,
    defaultJobOptions: {
      attempts: WEBHOOK_ATTEMPTS,
      backoff: { type: RETRY_BACKOFF_TYPE, delay: webhookRetryDelayMs(1) },
      removeOnComplete: true,
      removeOnFail: false,
    },
  });
}

/** Ссылка на очередь процесса: создаётся лениво и переиспользуется. */
let sharedQueue: Queue<WebhookJobData, unknown> | undefined;

function sharedWebhookQueue(): Queue<WebhookJobData, unknown> {
  sharedQueue ??= createWebhookQueue();
  return sharedQueue;
}

/** Постановка одной задачи; подменяется в тестах, чтобы не поднимать Redis. */
export type AddWebhookJob = (data: WebhookJobData) => Promise<unknown>;

async function addJobToQueue(data: WebhookJobData): Promise<unknown> {
  return sharedWebhookQueue().add(WEBHOOK_JOB_NAME, data, {
    jobId: webhookJobId(data.deliveryId),
  });
}

/** Поставить одну задачу; `false` — Redis упал, строку помечаем и идём дальше. */
async function enqueueOne(
  db: Db,
  deliveryId: string,
  addJob: AddWebhookJob,
): Promise<boolean> {
  try {
    await addJob({ deliveryId });
    return true;
  } catch (err) {
    console.error('webhook-enqueue-failed', deliveryId, err instanceof Error ? err.message : err);
  }

  try {
    await db.$client`
      UPDATE webhook_deliveries
      SET error = 'enqueue_failed', updated_at = NOW()
      WHERE id = ${deliveryId}
    `;
  } catch (markErr) {
    // База тоже недоступна: пометить нечем, но остальные доставки не трогаем.
    console.error(
      'webhook-enqueue-mark-failed',
      deliveryId,
      markErr instanceof Error ? markErr.message : markErr,
    );
  }
  return false;
}

/** Завести строки журнала и поставить по задаче на каждую; вернуть число поставленных. */
export async function enqueueWebhookDeliveries(
  db: Db,
  articleId: string,
  options: { readonly addJob?: AddWebhookJob } = {},
): Promise<number> {
  const deliveryIds = await createPendingDeliveries(db, articleId);
  const addJob = options.addJob ?? addJobToQueue;

  let enqueued = 0;
  for (const deliveryId of deliveryIds) {
    if (await enqueueOne(db, deliveryId, addJob)) {
      enqueued += 1;
    }
  }
  return enqueued;
}

/**
 * Обработчик: одна попытка доставки. Неретраимую ошибку (`retryable: false`,
 * нечитаемый секрет) превращаем в `UnrecoverableError`: иначе BullMQ крутил бы
 * бесполезные повторы до исчерпания attempts.
 */
export function createWebhookProcessor(
  db: Db,
  options: { readonly fetchImpl?: SafeFetch } = {},
): Processor<WebhookJobData, unknown> {
  return async (job) => {
    try {
      return await processWebhookDelivery(db, job.data, options);
    } catch (err) {
      if (err instanceof WebhookDeliveryError && !err.retryable) {
        throw new UnrecoverableError(err.code);
      }
      throw err;
    }
  };
}

/** Воркер очереди (внутри процесса web); `concurrency: 1`, в логах только id и коды. */
export function createWebhookWorker(
  db: Db,
  options: { readonly fetchImpl?: SafeFetch } = {},
): Worker<WebhookJobData, unknown> {
  const ref = queueRef(WEBHOOK_QUEUE_NAME);
  const worker = new Worker<WebhookJobData, unknown>(
    ref.name,
    createWebhookProcessor(db, options),
    {
      connection: { url: webhookRedisUrl() },
      prefix: ref.prefix,
      concurrency: 1,
      settings: { backoffStrategy: webhookRetryDelayMs },
    },
  );

  worker.on('ready', () => {
    console.log(`webhook-queue: слушает ${WEBHOOK_QUEUE_NAME}`);
  });
  worker.on('failed', (job, err) => {
    console.error(
      `webhook-queue: попытка доставки ${job?.data.deliveryId ?? 'без id'} не удалась — ${err.message}`,
    );
  });
  worker.on('error', (err) => console.error('webhook-queue:', err.message));

  return worker;
}

/** Слот воркера в `globalThis`: переживает hot reload модуля в `next dev`. */
interface WebhookWorkerSlot {
  worker?: Worker<WebhookJobData, unknown>;
}

function workerSlot(): WebhookWorkerSlot {
  const holder = globalThis as unknown as Record<string, unknown>;
  const existing = holder[WORKER_SLOT_KEY] as WebhookWorkerSlot | undefined;
  if (existing !== undefined) {
    return existing;
  }
  const created: WebhookWorkerSlot = {};
  holder[WORKER_SLOT_KEY] = created;
  return created;
}

/** Запустить воркер один раз на процесс (флаг на `globalThis` переживает hot reload). */
export function startWebhookWorker(): void {
  const slot = workerSlot();
  if (slot.worker !== undefined) {
    return;
  }

  try {
    if (getEnv().REDIS_URL === undefined) {
      console.log("webhook-queue: REDIS_URL не задан — доставка webhook'ов не запущена");
      return;
    }
    slot.worker = createWebhookWorker(getDb());
  } catch (err) {
    console.error('webhook-queue: воркер не запущен', err instanceof Error ? err.message : err);
    return;
  }

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      void slot.worker?.close();
    });
  }
}
