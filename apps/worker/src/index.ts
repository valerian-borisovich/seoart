/**
 * Точка входа воркера: Redis → очередь BullMQ → выполнение задачи.
 *
 * Запускается как сервис `worker` (pnpm --filter @seoart/worker dev).
 * Очереди две: `seoart:ping` (диагностика связки Redis → воркер) и
 * `seoart:article.generate` (генерация статьи: `runPipeline`, версии, журналы,
 * кредиты). Обе вешаются на одни и те же обработчики сигналов и закрываются
 * одним `stop()`.
 *
 * Остановка по SIGTERM/SIGINT корректная: `worker.close()` дожидается текущей
 * задачи, снимает lock и закрывает соединения — задача не остаётся «висеть» в
 * active и не всплывает потом stalled-ошибкой. У генерации это особенно важно:
 * прогон идёт минуты, и обрывать его посреди записи версии нельзя.
 *
 * Важно про `docker compose stop worker`: команда сервиса обёрнута в `sh -c`
 * (docker-compose.dev.yml, править его нельзя), а `sh` сигнал детям не
 * пересылает — до процесса node он доходит только при прямом `kill` или если
 * обёртка использует `exec`. Проверено `kill -TERM` по pid процесса: в логах
 * «получен SIGTERM → остановлен», копия процесса после этого не остаётся.
 */

import type { Worker } from 'bullmq';
import {
  createArticleGenerateQueue,
  createArticleGenerateWorker,
  createPingQueue,
  createPingWorker,
  QUEUE_NAMES,
} from './queues';
import { createRuntime } from './ports';

const runtime = createRuntime();

const pingQueue = createPingQueue();
const pingWorker = createPingWorker();
const generateQueue = createArticleGenerateQueue();
const generateWorker = createArticleGenerateWorker(runtime.generatePorts);

interface WorkerLog {
  readonly label: string;
  readonly name: string;
}

function attachWorkerLogging<Data extends object, Result>(
  worker: Worker<Data, Result>,
  label: string,
  name: string,
): void {
  worker.on('ready', () => {
    console.log(`${label}: готов, слушаю очередь ${name} (pid ${process.pid})`);
  });

  worker.on('failed', (job, error) => {
    const id = job?.id ?? '?';
    const jobName = job?.name ?? '?';
    const attempt = job === undefined ? '?' : `${job.attemptsMade}/${job.opts.attempts ?? '?'}`;
    console.error(
      `${label}: задача ${jobName}#${id} (попытка ${attempt}) не выполнена: ${error.message}`,
    );
  });

  worker.on('error', (error) => {
    console.error(`${label}: ошибка подключения: ${error.message}`);
  });
}

const pingLog: WorkerLog = { label: 'worker', name: QUEUE_NAMES.ping };
const generateLog: WorkerLog = { label: 'generate', name: QUEUE_NAMES.articleGenerate };

attachWorkerLogging(pingWorker, pingLog.label, pingLog.name);
attachWorkerLogging(generateWorker, generateLog.label, generateLog.name);

let stopping = false;

async function stop(signal: string): Promise<void> {
  if (stopping) {
    return;
  }
  stopping = true;
  console.log(`worker: получен ${signal}, завершаю текущие задачи`);
  try {
    // Сначала воркеры (они дожидаются задач и снимают locks), потом очереди.
    await pingWorker.close();
    await generateWorker.close();
    await pingQueue.close();
    await generateQueue.close();
    console.log('worker: остановлен');
  } catch (error: unknown) {
    console.error(`worker: ошибка при остановке: ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

function onStopSignal(signal: string): void {
  void stop(signal);
}

process.on('SIGINT', onStopSignal);
process.on('SIGTERM', onStopSignal);
