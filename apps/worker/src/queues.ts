/**
 * Очереди воркера: имена, формы задач, режим повторов и фабрики Queue/Worker.
 *
 * Правила разделения (docs/design/mvp-design.md, раздел 4):
 * - `createPingQueue()` нужен тому, кто **ставит** задачи (web, scheduler, скрипты);
 * - `createPingWorker()` — только процессу воркера;
 * - по очереди ездят идентификаторы и короткие данные, не полезная нагрузка.
 *
 * Порядок generic'ов в bullmq: сначала данные задачи, потом результат —
 * `Queue<PingJobData, PingJobResult>` / `Worker<PingJobData, PingJobResult>`.
 */

import { Worker, Queue, type Processor, type JobsOptions } from 'bullmq';
import { getRedisConnection } from './connection';
import { processArticleGenerate, type ArticleGeneratePorts } from './generate';

/**
 * Имена очередей. Префикс `seoart:` обязателен: Redis на машине общий
 * с другими проектами, ключи без префикса перепутать легче лёгкого.
 * Значение — полное имя очереди, его и пишем в логи.
 */
export const QUEUE_NAMES = {
  ping: 'seoart:ping',
  articleGenerate: 'seoart:article.generate',
} as const;

/** Префикс ключей, если в имени очереди вдруг не оказалось `:`. */
const DEFAULT_KEY_PREFIX = 'bull';

/**
 * Нюанс BullMQ: имя очереди не может содержать `:` (проверка в `QueueBase`),
 * потому что имя — часть ключа Redis: `{prefix}:{name}:wait`. Полное имя из
 * `QUEUE_NAMES` поэтому раскладывается на пару prefix/name, и в Redis получаются
 * ровно ключи `seoart:ping:*`.
 */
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

/** Имя задачи ping внутри очереди. */
export const PING_JOB_NAME = 'ping';

/**
 * Данные задачи ping: сообщение и время постановки в очередь.
 * `sentAt` нужен, чтобы померить задержку «постановили → выполнили» и показать,
 * что очередь действительно работает, а не крутится на месте.
 */
export interface PingJobData {
  readonly message: string;
  readonly sentAt: string;
}

/** Результат ping: тот же текст обратно и признак успеха. */
export interface PingJobResult {
  readonly ok: true;
  readonly echoed: string;
}

/** Число попыток на задачу: первая + две повторные (раздел 4, ретраи пайплайна). */
export const JOB_ATTEMPTS = 3;

/**
 * Паузы перед повторными попытками: 30 секунд → 2 минуты → 10 минут.
 *
 * Встроенные стратегии BullMQ так не умеют: `fixed` даёт одну паузу,
 * `exponential` — степени двойки от `delay` (30с, 60с, 120с). Поэтому тип
 * backoff'а свой (`RETRY_BACKOFF_TYPE`), а значение считает `retryDelayMs`
 * через `settings.backoffStrategy` на воркере.
 *
 * С `JOB_ATTEMPTS = 3` используются первые два значения; третье вступит в силу,
 * когда попыток станет больше — расписание правим в одном месте.
 */
export const RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 600_000];

/** Резерв, если расписание пустое: без него тип паузы был бы `number | undefined`. */
const FALLBACK_RETRY_DELAY_MS = 30_000;

/** Имя нестандартной стратегии паузы: по нему BullMQ поймёт, что звать нашу функцию. */
const RETRY_BACKOFF_TYPE = 'seoart-retry';

/**
 * Пауза перед следующей попыткой. BullMQ передаёт сюда число уже сделанных
 * попыток: после первого провала приходит 1. То есть 1 → 30 секунд, 2 → 2 минуты,
 * 3 и дальше → 10 минут (дальше чаще не нужно, поэтому держимся последней паузы).
 */
function retryDelayMs(attemptsMade: number): number {
  const lastIndex = RETRY_DELAYS_MS.length - 1;
  const index = Math.min(Math.max(attemptsMade - 1, 0), lastIndex);
  return RETRY_DELAYS_MS[index] ?? FALLBACK_RETRY_DELAY_MS;
}

/** Задержку считаем по ISO-времени постановки; кривое время — задержка неизвестна. */
function latencySince(sentAt: string): number | undefined {
  const sent = Date.parse(sentAt);
  if (Number.isNaN(sent)) {
    return undefined;
  }
  return Math.max(0, Date.now() - sent);
}

/** Форматируем задержку так, чтобы строка лога осталась односложной. */
function formatLatency(latencyMs: number | undefined): string {
  return latencyMs === undefined ? 'latency n/a' : `latency ${latencyMs}ms`;
}

/**
 * Обработчик ping: логируем сообщение с задержкой и возвращаем его же.
 * Задержка непустая ровно в том случае, если задача действительно прошла через
 * Redis, — это и есть доказательство связки «Redis → очередь → воркер».
 */
export const processPing: Processor<PingJobData, PingJobResult> = async (job) => {
  const { message, sentAt } = job.data;
  console.log(`ping: ${message} (${formatLatency(latencySince(sentAt))})`);
  return { ok: true, echoed: message };
};

/**
 * Очередь ping. `defaultJobOptions` — те самые attempts/паузы/уборка:
 * BullMQ подмешивает их к каждой задаче, поставленной без явных опций.
 * Удаление из `failed` выключено (`removeOnFail: false`): упавшую задачу видно
 * в очереди, и по ней разбираешься, а не гадаешь по логам.
 */
export function createPingQueue(): Queue<PingJobData, PingJobResult> {
  const ref = queueRef(QUEUE_NAMES.ping);
  return new Queue<PingJobData, PingJobResult>(ref.name, {
    connection: getRedisConnection(),
    prefix: ref.prefix,
    defaultJobOptions: {
      attempts: JOB_ATTEMPTS,
      backoff: { type: RETRY_BACKOFF_TYPE, delay: retryDelayMs(1) },
      removeOnComplete: true,
      removeOnFail: false,
    },
  });
}

/**
 * Воркер очереди ping: одна задача за раз (`concurrency: 1`), паузы повторов —
 * `retryDelayMs`.
 *
 * `removeOnComplete`/`removeOnFail` здесь не дублируем: bullmq 6.7.8 берёт их из
 * опций самой задачи (`job.opts`, то есть из `defaultJobOptions` очереди), а в
 * типе `WorkerOptions` эти поля приняты только объектом `KeepJobs` и в коде
 * воркера не читаются. Attempts/backoff — из тех же опций задачи.
 */
export function createPingWorker(): Worker<PingJobData, PingJobResult> {
  const ref = queueRef(QUEUE_NAMES.ping);
  return new Worker<PingJobData, PingJobResult>(ref.name, processPing, {
    connection: getRedisConnection(),
    prefix: ref.prefix,
    concurrency: 1,
    settings: { backoffStrategy: retryDelayMs },
  });
}

/* -------------------------------------------------------------------------- */
/*                                 Генерация                                  */
/* -------------------------------------------------------------------------- */

/** Имя задачи генерации внутри очереди. */
export const ARTICLE_JOB_NAME = 'generate';

/**
 * Данные задачи генерации: только идентификаторы.
 *
 * `attempts` — сколько попыток всего отвести этой статье: планировщик ставит
 * стандартные `JOB_ATTEMPTS`, а повторный запуск вручную может попросить одну,
 * чтобы не ждать пауз. Полезная нагрузка (текст статьи, промпты) в очереди не
 * ездит: она в базе, воркер читает сам.
 */
export interface ArticleGenerateJobData {
  readonly articleId: string;
  readonly projectId: string;
  readonly attempts?: number;
  /**
   * Писать только бесплатными моделями (`budget_policy = 'free'` при исчерпанном
   * денежном бюджете). Планировщик решает это до списания кредита и обязан
   * донести решение до обработчика: иначе статья уедет платной моделью за счёт
   * бюджета, которого уже нет.
   */
  readonly freeOnly?: boolean;
}

/** Результат задачи — то же, что вернул обработчик (см. `ArticleGenerateOutcome`). */
export type ArticleGenerateJobResult = Awaited<ReturnType<typeof processArticleGenerate>>;

/**
 * Детерминированный id задачи.
 *
 * BullMQ считает jobId уникальным: повторная `add` с тем же id — это та же
 * задача, а не вторая. Значит «нажать генерировать дважды» не создаёт вторую
 * генерацию и второе списание кредита.
 */
export function articleJobId(articleId: string): string {
  return `${ARTICLE_JOB_NAME}-${articleId}`;
}

/**
 * Очередь генерации статей. Ставится тем, у кого наступил слот: планировщиком
 * (`src/scheduler.ts`) или скриптом `scripts/enqueue-generate.ts`.
 */
export function createArticleGenerateQueue(): Queue<
  ArticleGenerateJobData,
  ArticleGenerateJobResult
> {
  const ref = queueRef(QUEUE_NAMES.articleGenerate);
  return new Queue<ArticleGenerateJobData, ArticleGenerateJobResult>(ref.name, {
    connection: getRedisConnection(),
    prefix: ref.prefix,
    defaultJobOptions: {
      attempts: JOB_ATTEMPTS,
      backoff: { type: RETRY_BACKOFF_TYPE, delay: retryDelayMs(1) },
      removeOnComplete: true,
      // Упавшую задачу оставляем: по ней разбираемся, на каком шаге встала статья.
      removeOnFail: false,
    },
  });
}

/**
 * Состояния, в которых задача уже в работе: повторная постановка не нужна —
 * это ровно та защита от дублей, ради которой `jobId` детерминирован.
 */
const IN_FLIGHT_STATES: ReadonlySet<string> = new Set([
  'waiting',
  'waiting-children',
  'delayed',
  'active',
  'prioritized',
  'paused',
  'blocked',
]);

/** Что получилось после попытки поставить задачу. */
export interface EnqueueArticleResult {
  readonly jobId: string;
  readonly outcome: 'queued' | 'already-queued';
}

/** Состояние задачи по id; «задачи нет» — `unknown` (BullMQ бросает на отсутствующей). */
async function jobStateOf(
  queue: Queue<ArticleGenerateJobData, ArticleGenerateJobResult>,
  jobId: string,
): Promise<string> {
  try {
    return await queue.getJobState(jobId);
  } catch {
    return 'unknown';
  }
}

/**
 * Поставить задачу генерации.
 *
 * `jobId` детерминирован из `articleId`, поэтому:
 * - если задача уже в очереди (`waiting`/`delayed`/`active`…) — возвращаем её id,
 *   ничего не дублируя;
 * - если она уже завершилась (`failed`, а `completed` в нашей очереди удаляется) —
 *   удаляем её и ставим новую. Без удаления `add` вернул бы старую запись и
 *   статья «отказалась» перегенерироваться: BullMQ считает jobId занятым.
 *
 * Пауза `delayMs` нужна планировщику, чтобы не толкать генерацию ровно в момент
 * тика; без него задача уходит в работу сразу.
 */
export async function enqueueArticleGenerate(
  queue: Queue<ArticleGenerateJobData, ArticleGenerateJobResult>,
  data: ArticleGenerateJobData,
  options: { readonly delayMs?: number } = {},
): Promise<EnqueueArticleResult> {
  const jobId = articleJobId(data.articleId);
  const state = await jobStateOf(queue, jobId);
  if (IN_FLIGHT_STATES.has(state)) {
    return { jobId, outcome: 'already-queued' };
  }
  if (state === 'failed' || state === 'completed') {
    await (await queue.getJob(jobId))?.remove();
  }

  const jobOptions: JobsOptions = {
    jobId,
    ...(data.attempts === undefined ? {} : { attempts: data.attempts }),
    ...(options.delayMs === undefined || options.delayMs <= 0
      ? {}
      : { delay: Math.trunc(options.delayMs) }),
  };
  const job = await queue.add(ARTICLE_JOB_NAME, data, jobOptions);
  return { jobId: job.id ?? jobId, outcome: 'queued' };
}

/**
 * Обработчик очереди генерации: разбирает попытку из задачи и отдаёт управление
 * `processArticleGenerate`.
 *
 * Возврат — только когда делать больше нечего (успех или осознанный пропуск).
 * «Повторить» и «провал после исчерпания попыток» бросают исключение: иначе
 * BullMQ посчитал бы задачу выполненной, и в `failed` не осталось бы ни одной
 * упавшей статьи.
 */
export function createArticleGenerateProcessor(
  ports: ArticleGeneratePorts,
): Processor<ArticleGenerateJobData, ArticleGenerateJobResult> {
  return async (job) => {
    const maxAttempts = job.opts.attempts ?? job.data.attempts ?? JOB_ATTEMPTS;
    const outcome = await processArticleGenerate(
      {
        articleId: job.data.articleId,
        projectId: job.data.projectId,
        attempt: job.attemptsMade + 1,
        maxAttempts,
        freeOnly: job.data.freeOnly === true,
      },
      ports,
    );

    if (outcome.status === 'retrying') {
      throw new Error(
        `генерация ${outcome.articleId}: попытка ${outcome.attempt}/${outcome.maxAttempts} — ${outcome.error}`,
      );
    }
    if (outcome.status === 'failed') {
      throw new Error(`генерация ${outcome.articleId}: провал — ${outcome.error}`);
    }
    return outcome;
  };
}

/**
 * Воркер очереди генерации.
 *
 * `concurrency: 1` осознанно: один прогон поднимает до восьми шагов и несколько
 * обращений к модели, и параллельные статьи складываются в очередь к провайдеру
 * и к одному аккаунту кредитов.
 */
export function createArticleGenerateWorker(
  ports: ArticleGeneratePorts,
): Worker<ArticleGenerateJobData, ArticleGenerateJobResult> {
  const ref = queueRef(QUEUE_NAMES.articleGenerate);
  return new Worker<ArticleGenerateJobData, ArticleGenerateJobResult>(
    ref.name,
    createArticleGenerateProcessor(ports),
    {
      connection: getRedisConnection(),
      prefix: ref.prefix,
      concurrency: 1,
      settings: { backoffStrategy: retryDelayMs },
    },
  );
}
