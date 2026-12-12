/**
 * Ставит в очередь одну задачу ping и печатает её id.
 *
 *   docker compose -f docker-compose.dev.yml run --rm --no-deps web \
 *     pnpm --filter @seoart/worker enqueue:ping
 *
 * Сообщение уникальное по времени постановки: в логах воркера видно и сам факт
 * обработки, и задержку «постановили → выполнили». Выход скрипта — только
 * постановка: он ждёт записи в Redis и закрывает своё соединение, воркер
 * задачу забирает отдельно.
 */

import { createPingQueue, PING_JOB_NAME, type PingJobData } from '../src/queues';

async function main(): Promise<void> {
  const sentAt = new Date();
  const data: PingJobData = {
    message: `enqueue ${sentAt.toISOString()}`,
    sentAt: sentAt.toISOString(),
  };

  const queue = createPingQueue();
  try {
    const job = await queue.add(PING_JOB_NAME, data);
    console.log(`queued ${PING_JOB_NAME}#${job.id} message=${data.message}`);
  } finally {
    await queue.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
