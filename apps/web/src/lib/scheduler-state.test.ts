import { describe, expect, it } from 'vitest';
import type { Db } from '@seoart/db';

import {
  EMPTY_SCHEDULER_TICK_STATE,
  loadSchedulerTickState,
  parseSchedulerStateRow,
  toIso,
  toPositiveInt,
  type SchedulerStateRow,
} from './scheduler-state';

describe('toIso', () => {
  it('Date, строку и epoch приводит к ISO', () => {
    expect(toIso(new Date('2026-11-22T12:00:00Z'))).toBe('2026-11-22T12:00:00.000Z');
    expect(toIso('2026-11-22T12:00:00+00:00')).toBe('2026-11-22T12:00:00.000Z');
    expect(toIso(Date.parse('2026-11-22T12:00:00Z'))).toBe('2026-11-22T12:00:00.000Z');
  });

  it('пустоту и мусор возвращает как null, а не как Invalid Date', () => {
    expect(toIso(null)).toBeNull();
    expect(toIso(undefined)).toBeNull();
    expect(toIso('')).toBeNull();
    expect(toIso('не дата')).toBeNull();
    expect(toIso(new Date('мусор'))).toBeNull();
  });
});

describe('toPositiveInt', () => {
  it('число и числовую строку приводит к целому', () => {
    expect(toPositiveInt(900_000)).toBe(900_000);
    expect(toPositiveInt('60000')).toBe(60_000);
  });

  it('ноль, отрицательное, дробное и нечисловое — null', () => {
    expect(toPositiveInt(0)).toBeNull();
    expect(toPositiveInt(-1)).toBeNull();
    expect(toPositiveInt(1.5)).toBeNull();
    expect(toPositiveInt('abc')).toBeNull();
    expect(toPositiveInt(null)).toBeNull();
    expect(toPositiveInt(undefined)).toBeNull();
    expect(toPositiveInt('')).toBeNull();
  });
});

describe('parseSchedulerStateRow', () => {
  it('нет строки (таблица пуста) — состояние «данных нет»', () => {
    expect(parseSchedulerStateRow(undefined)).toEqual(EMPTY_SCHEDULER_TICK_STATE);
    expect(parseSchedulerStateRow(null)).toEqual(EMPTY_SCHEDULER_TICK_STATE);
  });

  it('строку с Date и числом превращает в ISO и целое', () => {
    const row: SchedulerStateRow = {
      last_tick_at: new Date('2026-11-22T12:00:00Z'),
      next_tick_at: new Date('2026-11-22T12:15:00Z'),
      interval_ms: 900_000,
    };

    expect(parseSchedulerStateRow(row)).toEqual({
      lastTickAt: '2026-11-22T12:00:00.000Z',
      nextTickAt: '2026-11-22T12:15:00.000Z',
      intervalMs: 900_000,
    });
  });

  it('строковые значения из сырого SQL читаются так же', () => {
    const row: SchedulerStateRow = {
      last_tick_at: '2026-11-22 12:00:00+00',
      next_tick_at: '2026-11-22 12:01:00+00',
      interval_ms: '60000',
    };

    const state = parseSchedulerStateRow(row);
    expect(state.lastTickAt).toBe('2026-11-22T12:00:00.000Z');
    expect(state.intervalMs).toBe(60_000);
  });

  it('частично пустую строку не превращает в нули', () => {
    const row: SchedulerStateRow = {
      last_tick_at: new Date('2026-11-22T12:00:00Z'),
      next_tick_at: null,
      interval_ms: null,
    };

    expect(parseSchedulerStateRow(row)).toEqual({
      lastTickAt: '2026-11-22T12:00:00.000Z',
      nextTickAt: null,
      intervalMs: null,
    });
  });
});

describe('loadSchedulerTickState', () => {
  /** Подставной `db.$client`: помнит SQL, возвращает то, что попросили. */
  function fakeDb(rows: unknown[], shouldThrow = false): Db {
    const run = (): Promise<unknown[]> =>
      shouldThrow ? Promise.reject(new Error('нет таблицы')) : Promise.resolve(rows);
    return { $client: run } as unknown as Db;
  }

  it('читает строку main и приводит её к состоянию', async () => {
    const state = await loadSchedulerTickState(
      fakeDb([
        {
          last_tick_at: new Date('2026-11-22T12:00:00Z'),
          next_tick_at: new Date('2026-11-22T12:15:00Z'),
          interval_ms: 900_000,
        },
      ]),
    );

    expect(state.nextTickAt).toBe('2026-11-22T12:15:00.000Z');
    expect(state.intervalMs).toBe(900_000);
  });

  it('пустой результат — «данных нет»', async () => {
    expect(await loadSchedulerTickState(fakeDb([]))).toEqual(EMPTY_SCHEDULER_TICK_STATE);
  });

  it('ошибку запроса (нет таблицы) не поднимает, а показывает «данных нет»', async () => {
    expect(await loadSchedulerTickState(fakeDb([], true))).toEqual(
      EMPTY_SCHEDULER_TICK_STATE,
    );
  });
});
