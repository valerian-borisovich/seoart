/**
 * Подключение к Redis — одно на процесс.
 *
 * Возвращаем настройки (`ConnectionOptions`), а не живое соединение: BullMQ сам
 * копирует их и открывает столько соединений, сколько нужно — обычное у Queue,
 * обычное + блокирующее у Worker. Копирует, а не правит по месту, поэтому один
 * и тот же объект можно отдавать Queue и Worker одновременно.
 */

import type { ConnectionOptions } from 'bullmq';
import { getEnv } from '@seoart/shared';

let cached: ConnectionOptions | undefined;

/**
 * Настройки Redis из `REDIS_URL` (в docker-сети — `redis://redis:6379`).
 *
 * Значение берём у `getEnv()`: кривой или отсутствующий URL — ошибка на старте
 * процесса со внятным текстом, а не молчаливый коннект к localhost через час
 * работы воркера.
 */
export function getRedisConnection(): ConnectionOptions {
  if (cached !== undefined) {
    return cached;
  }
  cached = { url: getEnv().REDIS_URL };
  return cached;
}
