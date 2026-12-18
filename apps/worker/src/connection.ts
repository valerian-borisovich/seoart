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
  const url = getEnv().REDIS_URL;
  // `REDIS_URL` в общей схеме необязателен: web очереди не использует и
  // стартует без Redis. Воркеру Redis жизненно нужен, поэтому при отсутствии
  // значения падаем на старте со внятным текстом — и не кэшируем неудачу,
  // чтобы при повторном обращении (или в тестах) была возможность передать
  // окружение с уже заданным `REDIS_URL`.
  if (url === undefined) {
    throw new Error(
      'REDIS_URL не задан: воркер не может работать без очереди. ' +
        'Заданное значение, например REDIS_URL=redis://redis:6379, — в .env',
    );
  }
  cached = { url };
  return cached;
}
