/**
 * Чтение «сердцебиения» планировщика из таблицы `scheduler_state`.
 *
 * Планировщик — отдельный процесс (`apps/worker/src/scheduler.ts`), и web не
 * может спросить у него «когда следующий тик»: общего у них только база. Поэтому
 * REST-эндпоинта здесь нет и быть не должно: страница проекта и так ходит в
 * базу, одна строка добавляется к тем же запросам.
 *
 * Формат на выходе — ISO-строки, а не `Date`: сервер отдаёт их в клиентский
 * компонент, а там дата должна пережить сериализацию props. Всё, что превращает
 * строку из Postgres в ISO, — чистая функция `toIso`, её видно в тестах.
 */

import type { Db } from '@seoart/db';

/**
 * Состояние планировщика для интерфейса.
 *
 * `null` в любом поле означает «планировщик об этом не сообщил»: строки может
 * не быть до первого тика, а может не быть и самого поля. Для страницы это не
 * ошибка, а отдельное состояние — «нет данных», а не «ноль».
 */
export interface SchedulerTickState {
  /** Момент последнего тика (ISO), или `null`, если тика ещё не было. */
  readonly lastTickAt: string | null;
  /** До какого момента обещан следующий тик (ISO), или `null`. */
  readonly nextTickAt: string | null;
  /** Фактический интервал тика, мс, или `null`. */
  readonly intervalMs: number | null;
}

/** Состояние «данных нет» — его возвращают и при пустой таблице, и при ошибке. */
export const EMPTY_SCHEDULER_TICK_STATE: SchedulerTickState = {
  lastTickAt: null,
  nextTickAt: null,
  intervalMs: null,
};

/** Одна строка `scheduler_state` в том виде, как её отдаёт postgres.js. */
export interface SchedulerStateRow {
  readonly last_tick_at: Date | string | null;
  readonly next_tick_at: Date | string | null;
  readonly interval_ms: number | string | null;
}

/**
 * Значение времени из Postgres → ISO-строка.
 *
 * postgres.js приносит `timestamptz` объектом `Date`, но через `::text` или
 * после другой обёртки сюда может прийти строка, а `NULL` — как `null`.
 * Всё, что не читается датой (пустая строка, мусор, `Invalid Date`), — `null`:
 * страница должна остаться целой, а не упасть на `toISOString`.
 */
export function toIso(value: Date | string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toISOString();
}

/**
 * Целое из Postgres → число или `null`.
 *
 * `interval_ms` приходит числом; строку («900000» из сырого CSV-импорта или из
 * кэша) тоже принимаем. Дробное, отрицательное и нечисловое — `null`:
 * отрицательный интервал означал бы обратный отсчёт в прошлое.
 */
export function toPositiveInt(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return null;
  }

  return parsed;
}

/** Строка БД → состояние для интерфейса; `undefined` (нет строк) → «данных нет». */
export function parseSchedulerStateRow(
  row: SchedulerStateRow | undefined | null,
): SchedulerTickState {
  if (row === undefined || row === null) {
    return EMPTY_SCHEDULER_TICK_STATE;
  }

  return {
    lastTickAt: toIso(row.last_tick_at),
    nextTickAt: toIso(row.next_tick_at),
    intervalMs: toPositiveInt(row.interval_ms),
  };
}

/**
 * Прочитать состояние планировщика.
 *
 * Про `next_tick_at`: оценивать его как `last_tick_at + interval_ms`, когда
 * планировщик ничего не записал, сознательно не будем — если процесс лежит,
 * такая оценка рисует будущий момент, и страница уверенно врёт. Честнее
 * показать «данных нет».
 *
 * Ошибку запроса не поднимаем: до накатанной миграции таблицы может не быть, а
 * страница проекта из-за одной служебной строки не обязана превращаться в 500.
 * Вместо этого — «данных нет», и интерфейс показывает это отдельным текстом.
 */
export async function loadSchedulerTickState(db: Db): Promise<SchedulerTickState> {
  try {
    const rows: SchedulerStateRow[] = await db.$client`
      SELECT last_tick_at, next_tick_at, interval_ms
      FROM scheduler_state
      WHERE id = 'main'
      LIMIT 1
    `;
    return parseSchedulerStateRow(rows[0]);
  } catch {
    return EMPTY_SCHEDULER_TICK_STATE;
  }
}
