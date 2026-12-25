/**
 * In-memory лимитер запросов (пункт 6.3 аудита): тормозит перебор паролей на
 * входе и назойливые клиенты публичного API.
 *
 * **Окно скользящее**: храним таймстемпы запросов ключа внутри последних
 * `windowMs` и сравниваем их количество с `limit`. Фиксированное окно
 * («счётчик обнуляется раз в 5 минут») дешевле, но на стыке окон пропускает
 * двойной объём — 10 попыток в последнюю секунду одного окна и 10 в первую
 * секунду следующего. Для входа и сброса пароля это ровно тот сценарий, от
 * которого защищаемся, поэтому платим массивом не длиннее `limit` чисел на
 * ключ.
 *
 * **Память не растёт бесконечно**: при каждом обращении выбрасываем протухшие
 * метки своего ключа, а ключ без меток удаляем совсем. Ключ-однодневка, к
 * которому больше не пришли, остался бы висеть навсегда, поэтому раз в
 * `sweepThreshold` новых ключов проходим по всей Map и удаляем те, чьи
 * последние метки старше их же окна.
 *
 * **Время инжектируется** (`now`): тесты перематывают его вручную, а не спят.
 *
 * **Один процесс**: счётчики живут в памяти приложения. За Caddy работает один
 * контейнер `web`, поэтому Redis не заводим (и не тянем его клиент в `apps/web`).
 * При горизонтальном масштабировании лимит станет «на реплику» — для
 * best-effort защиты от перебора это приемлемо, при переходе на несколько
 * копий лимитер меняется на общий (Redis) с тем же интерфейсом.
 */

/** Правило: не больше `limit` запросов ключа за `windowMs`. */
export type RateLimitRule = {
  limit: number;
  windowMs: number;
};

/**
 * Итог проверки. `retryAfterSeconds` — сколько секунд ждать до следующего
 * слота: при отказе всегда ≥ 1 (кладём в заголовок `Retry-After`), при
 * пропуске 0. `remaining` — запас до лимита, пригодится для X-RateLimit-*.
 */
export type RateLimitVerdict = {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
};

export type RateLimiter = {
  /** Посчитал ли запрос ключа; при отказе ничего не записывает. */
  check(key: string, rule: RateLimitRule): RateLimitVerdict;
  /** Сколько ключей в памяти — тест на «Map не разрастается». */
  size(): number;
  /** Забыть накопленное (тесты, смена правил после выката). */
  reset(): void;
};

/** Сколько ключей накопить перед тотальной чисткой мёртвых ключей. */
const DEFAULT_SWEEP_THRESHOLD = 512;

/** Состояние одного ключа. */
type Bucket = {
  /** Таймстемпы запросов внутри окна, по возрастанию. */
  hits: number[];
  /**
   * Окно, с которым ключ видели последний раз: нужно тотальной чистке, чтобы
   * понять, что все метки уже протухли, без обращения к правилам.
   */
  windowMs: number;
};

export function createRateLimiter(
  options: { now?: () => number; sweepThreshold?: number } = {},
): RateLimiter {
  // `Date.now()` вызываем лениво, а не захватываем ссылку на функцию: иначе
  // подменённые часы теста (vi.useFakeTimers) нас бы не касались.
  const now = options.now ?? ((): number => Date.now());
  const sweepThreshold = options.sweepThreshold ?? DEFAULT_SWEEP_THRESHOLD;
  const buckets = new Map<string, Bucket>();

  /**
   * Удаляем ключи, у которых даже последняя метка старше их окна: их уже
   * ничем не разбудить, а memory leak из них и есть.
   */
  function sweep(nowMs: number): void {
    for (const [key, bucket] of buckets) {
      const last = bucket.hits.at(-1);
      if (last === undefined || last + bucket.windowMs <= nowMs) {
        buckets.delete(key);
      }
    }
  }

  function check(key: string, rule: RateLimitRule): RateLimitVerdict {
    const nowMs = now();
    const cutoff = nowMs - rule.windowMs;
    const hits = buckets.get(key)?.hits ?? [];

    // Метки отсортированы, поэтому снимаем с головы всё, что выпало из окна.
    let oldest = hits[0];
    while (oldest !== undefined && oldest <= cutoff) {
      hits.shift();
      oldest = hits[0];
    }

    if (hits.length >= rule.limit) {
      buckets.set(key, { hits, windowMs: rule.windowMs });
      // `oldest` здесь есть всегда, кроме случая `limit: 0` (правило-ошибка):
      // тогда паузу берём равной всему окну.
      const waitMs = oldest === undefined ? rule.windowMs : oldest + rule.windowMs - nowMs;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)), remaining: 0 };
    }

    hits.push(nowMs);
    buckets.set(key, { hits, windowMs: rule.windowMs });
    if (buckets.size > sweepThreshold) {
      sweep(nowMs);
    }

    return { allowed: true, retryAfterSeconds: 0, remaining: rule.limit - hits.length };
  }

  return { check, size: () => buckets.size, reset: () => buckets.clear() };
}

/**
 * Лимитер по умолчанию — один на процесс. Middleware (вход, регистрация,
 * сброс пароля) и `/api/v1/articles` делят его: ключи различаются префиксом,
 * поэтому бакеты не пересекаются.
 */
export const sharedRateLimiter = createRateLimiter();

/**
 * Проверка по лимитеру по умолчанию — то, что зовут из middleware и роутов:
 * `checkRateLimit(`login|ip:${ip}`, { limit: 10, windowMs: 300_000 })`.
 */
export function checkRateLimit(key: string, rule: RateLimitRule): RateLimitVerdict {
  return sharedRateLimiter.check(key, rule);
}
