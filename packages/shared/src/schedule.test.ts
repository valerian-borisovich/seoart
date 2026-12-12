/**
 * Тесты чистого календаря публикаций из `@seoart/shared`.
 *
 * Чистые вычисления: база и сеть не нужны — слот получается из момента,
 * частоты, дня, часа и IANA-имени таймзоны. Отдельно проверяем границы диапазонов
 * (по ним веб строит форму) и московскую таймзону: на ней живёт наш основной
 * клиентский рынок, и «9 утра» должно означать 06:00 UTC, а не 09:00 UTC.
 */

import { describe, expect, it } from 'vitest';

import { AppError } from './errors';
import {
  clampPostsPerWeek,
  firstRunAt,
  isIdeaDue,
  isValidHour,
  isValidPostsPerWeek,
  isValidTimeZone,
  isValidWeekday,
  MAX_POSTS_PER_WEEK,
  MIN_POSTS_PER_WEEK,
  nextRunAt,
  nextWallClockSlot,
  parseScheduleSettings,
  periodMs,
  resolveTimeZone,
  slotOrigin,
  utcMsOfWallClock,
  wallClockOf,
  WEEK_MS,
} from './schedule';

/** Слот «понедельник, 9:00 в таймзоне проекта» от точки отсчёта. */
function mondayNine(timezone: string, from: Date): Date {
  return nextRunAt({
    from,
    postsPerWeek: 1,
    preferredWeekday: 1,
    preferredHour: 9,
    timezone,
  });
}

/** Вернуть ошибку действия или `null`, если действие прошло (для проверок схемы). */
function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error: unknown) {
    return error;
  }
  return null;
}

describe('частота публикаций: валидация и границы', () => {
  it('диапазон 1..56 включительно, всё остальное — мимо', () => {
    expect(isValidPostsPerWeek(MIN_POSTS_PER_WEEK)).toBe(true);
    expect(isValidPostsPerWeek(MAX_POSTS_PER_WEEK)).toBe(true);
    expect(isValidPostsPerWeek(0)).toBe(false);
    expect(isValidPostsPerWeek(MAX_POSTS_PER_WEEK + 1)).toBe(false);
    expect(isValidPostsPerWeek(-1)).toBe(false);
  });

  it('не целое, NaN, Infinity и строка — нечастота', () => {
    expect(isValidPostsPerWeek(2.5)).toBe(false);
    expect(isValidPostsPerWeek(Number.NaN)).toBe(false);
    expect(isValidPostsPerWeek(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidPostsPerWeek('3')).toBe(false);
    expect(isValidPostsPerWeek(null)).toBe(false);
  });

  it('clamp тянет за границы диапазона, а не роняет тик', () => {
    expect(clampPostsPerWeek(0)).toBe(MIN_POSTS_PER_WEEK);
    expect(clampPostsPerWeek(-100)).toBe(MIN_POSTS_PER_WEEK);
    expect(clampPostsPerWeek(Number.NaN)).toBe(MIN_POSTS_PER_WEEK);
    expect(clampPostsPerWeek(1000)).toBe(MAX_POSTS_PER_WEEK);
    expect(clampPostsPerWeek(2.9)).toBe(2);
  });

  it('шаг между публикациями: 7 дней / частота', () => {
    expect(periodMs(1)).toBe(WEEK_MS);
    expect(periodMs(7)).toBe(WEEK_MS / 7);
    expect(periodMs(MAX_POSTS_PER_WEEK)).toBe(WEEK_MS / MAX_POSTS_PER_WEEK);
    // Часовой шаг при максимальной частоте: 56 постов — это 4 поста в сутки.
    expect(periodMs(168)).toBe(WEEK_MS / MAX_POSTS_PER_WEEK);
  });

  it('максимальная частота даёт равномерный шаг, а не привязку ко дню', () => {
    const from = new Date('2026-11-22T12:00:00.000Z');
    const next = nextRunAt({
      from,
      postsPerWeek: MAX_POSTS_PER_WEEK,
      preferredWeekday: 1,
      preferredHour: 9,
      timezone: 'UTC',
    });
    expect(next.getTime()).toBe(from.getTime() + WEEK_MS / MAX_POSTS_PER_WEEK);
  });
});

describe('день недели и час: валидация и границы', () => {
  it('день недели 0..6 включительно, null — «день не задан»', () => {
    expect(isValidWeekday(0)).toBe(true);
    expect(isValidWeekday(6)).toBe(true);
    expect(isValidWeekday(null)).toBe(true);
    expect(isValidWeekday(7)).toBe(false);
    expect(isValidWeekday(-1)).toBe(false);
    expect(isValidWeekday(1.5)).toBe(false);
    expect(isValidWeekday('1')).toBe(false);
  });

  it('час 0..23 включительно, null — «час не задан»', () => {
    expect(isValidHour(0)).toBe(true);
    expect(isValidHour(23)).toBe(true);
    expect(isValidHour(null)).toBe(true);
    expect(isValidHour(24)).toBe(false);
    expect(isValidHour(-1)).toBe(false);
    expect(isValidHour(9.5)).toBe(false);
  });

  it('полночь (час 0) и 23:00 — рабочие границы, а не опечатка', () => {
    const from = new Date('2026-11-22T12:00:00.000Z'); // воскресенье
    const midnight = nextRunAt({
      from,
      postsPerWeek: 1,
      preferredWeekday: 0,
      preferredHour: 0,
      timezone: 'UTC',
    });
    expect(midnight.toISOString()).toBe('2026-11-29T00:00:00.000Z');

    const lateEvening = nextRunAt({
      from,
      postsPerWeek: 1,
      preferredWeekday: 0,
      preferredHour: 23,
      timezone: 'UTC',
    });
    expect(lateEvening.toISOString()).toBe('2026-11-22T23:00:00.000Z');
  });

  it('суббота (6) и воскресенье (0) берутся как заданы', () => {
    const from = new Date('2026-11-22T12:00:00.000Z'); // воскресенье
    const saturday = nextRunAt({
      from,
      postsPerWeek: 1,
      preferredWeekday: 6,
      preferredHour: 0,
      timezone: 'UTC',
    });
    expect(saturday.toISOString()).toBe('2026-11-28T00:00:00.000Z');
  });

  it('битый день недели не роняет расчёт: берём понедельник 9:00', () => {
    const next = nextRunAt({
      from: new Date('2026-11-22T12:00:00.000Z'), // воскресенье
      postsPerWeek: 1,
      preferredWeekday: 7,
      preferredHour: 9,
      timezone: 'UTC',
    });
    expect(next.toISOString()).toBe('2026-11-23T09:00:00.000Z');
  });

  it('битый час не роняет расчёт: берём 9 утра по местному', () => {
    const next = nextRunAt({
      from: new Date('2026-11-22T12:00:00.000Z'),
      postsPerWeek: 1,
      preferredWeekday: 1,
      preferredHour: 24,
      timezone: 'Europe/Moscow',
    });
    expect(next.toISOString()).toBe('2026-11-23T06:00:00.000Z');
  });
});

describe('таймзона: IANA-имя и стеновые часы', () => {
  it('IANA-имя проходит, мусор — нет', () => {
    expect(isValidTimeZone('Europe/Moscow')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone('Москва')).toBe(false);
  });

  it('пустое и неизвестное значение приводим к UTC', () => {
    expect(resolveTimeZone(null)).toBe('UTC');
    expect(resolveTimeZone(undefined)).toBe('UTC');
    expect(resolveTimeZone('   ')).toBe('UTC');
    expect(resolveTimeZone('Mars/Olympus_Mons')).toBe('UTC');
    expect(resolveTimeZone('Europe/Moscow')).toBe('Europe/Moscow');
  });

  it('стеновые часы и обратно: круговой пересчёт в Москве', () => {
    const wall = wallClockOf(new Date('2026-11-23T06:00:00.000Z'), 'Europe/Moscow');
    expect(wall).toMatchObject({ year: 2026, month: 11, day: 23, hour: 9, minute: 0, second: 0 });

    const back = new Date(utcMsOfWallClock(wall, 'Europe/Moscow'));
    expect(back.toISOString()).toBe('2026-11-23T06:00:00.000Z');
  });
});

describe('следующий слот: московская таймзона', () => {
  it('9:00 по Москве — это 06:00 UTC', () => {
    expect(mondayNine('Europe/Moscow', new Date('2026-11-22T12:00:00.000Z')).toISOString()).toBe(
      '2026-11-23T06:00:00.000Z',
    );
  });

  it('до 9:00 по Москве сегодня и есть понедельник, позже — следующая неделя', () => {
    // 08:00 по Москве в понедельник: слот сегодняшнего дня ещё свободен.
    expect(mondayNine('Europe/Moscow', new Date('2026-11-23T05:00:00.000Z')).toISOString()).toBe(
      '2026-11-23T06:00:00.000Z',
    );
    // 10:00 по Москве: сегодня уже поздно, ждём следующий понедельник.
    expect(mondayNine('Europe/Moscow', new Date('2026-11-23T07:00:00.000Z')).toISOString()).toBe(
      '2026-11-30T06:00:00.000Z',
    );
  });

  it('момент ровно в московский слот занят: берём следующую неделю', () => {
    expect(mondayNine('Europe/Moscow', new Date('2026-11-23T06:00:00.000Z')).toISOString()).toBe(
      '2026-11-30T06:00:00.000Z',
    );
  });

  it('23:00 по воскресеньям в Москве: 20:00 UTC того же дня', () => {
    const next = nextRunAt({
      from: new Date('2026-11-20T21:00:00.000Z'), // пятница вечером
      postsPerWeek: 1,
      preferredWeekday: 0,
      preferredHour: 23,
      timezone: 'Europe/Moscow',
    });
    expect(next.toISOString()).toBe('2026-11-22T20:00:00.000Z');
  });

  it('неизвестная таймзона в настройках проекта не роняет тик: считаем UTC', () => {
    expect(mondayNine('Mars/Olympus_Mons', new Date('2026-11-22T12:00:00.000Z')).toISOString()).toBe(
      '2026-11-23T09:00:00.000Z',
    );
  });

  it('за переводом часов в America/New_York слот остаётся 9:00 по местному', () => {
    const next = nextRunAt({
      from: new Date('2026-11-20T12:00:00.000Z'), // пятница, переход уже был
      postsPerWeek: 1,
      preferredWeekday: 2,
      preferredHour: 9,
      timezone: 'America/New_York',
    });
    expect(next.toISOString()).toBe('2026-11-24T14:00:00.000Z');
  });

  it('nextWallClockSlot всегда строго позже исходного момента', () => {
    const from = new Date('2026-11-23T06:00:00.000Z');
    expect(nextWallClockSlot(from, 'Europe/Moscow', 1, 9).getTime()).toBeGreaterThan(from.getTime());
    expect(nextRunAt({ from, postsPerWeek: 2, preferredWeekday: null, preferredHour: null, timezone: 'UTC' }).getTime()).toBeGreaterThan(
      from.getTime(),
    );
  });
});

describe('parseScheduleSettings: строгая проверка входа из формы и API', () => {
  it('корректные настройки проходят без изменений', () => {
    expect(
      parseScheduleSettings({
        postsPerWeek: 3,
        preferredWeekday: null,
        preferredHour: 9,
        timezone: 'Europe/Moscow',
      }),
    ).toEqual({ postsPerWeek: 3, preferredWeekday: null, preferredHour: 9, timezone: 'Europe/Moscow' });
  });

  it('границы 1 и 56, 0..6 и 0..23 принимаются', () => {
    expect(
      parseScheduleSettings({
        postsPerWeek: MIN_POSTS_PER_WEEK,
        preferredWeekday: 0,
        preferredHour: 0,
        timezone: 'UTC',
      }),
    ).toMatchObject({ postsPerWeek: 1, preferredWeekday: 0, preferredHour: 0 });

    expect(
      parseScheduleSettings({
        postsPerWeek: MAX_POSTS_PER_WEEK,
        preferredWeekday: 6,
        preferredHour: 23,
        timezone: 'Europe/Moscow',
      }),
    ).toMatchObject({ postsPerWeek: 56, preferredWeekday: 6, preferredHour: 23 });
  });

  it('частота вне диапазона — AppError с полем postsPerWeek', () => {
    expect(() =>
      parseScheduleSettings({
        postsPerWeek: 0,
        preferredWeekday: null,
        preferredHour: null,
        timezone: 'UTC',
      }),
    ).toThrow(AppError);

    const error = captureError(() =>
      parseScheduleSettings({
        postsPerWeek: MAX_POSTS_PER_WEEK + 1,
        preferredWeekday: null,
        preferredHour: null,
        timezone: 'UTC',
      }),
    );
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe('validation_error');
    expect(JSON.stringify(appError.details)).toContain('postsPerWeek');
  });

  it('нечисловая частота и дробная частота — тоже ошибка', () => {
    expect(() =>
      parseScheduleSettings({
        postsPerWeek: '3',
        preferredWeekday: null,
        preferredHour: null,
        timezone: 'UTC',
      }),
    ).toThrow(AppError);
    expect(() =>
      parseScheduleSettings({
        postsPerWeek: 2.5,
        preferredWeekday: null,
        preferredHour: null,
        timezone: 'UTC',
      }),
    ).toThrow(AppError);
  });

  it('день недели вне 0..6 — ошибка, null разрешён', () => {
    expect(() =>
      parseScheduleSettings({
        postsPerWeek: 1,
        preferredWeekday: 7,
        preferredHour: 9,
        timezone: 'UTC',
      }),
    ).toThrow(AppError);
    expect(() =>
      parseScheduleSettings({
        postsPerWeek: 1,
        preferredWeekday: -1,
        preferredHour: 9,
        timezone: 'UTC',
      }),
    ).toThrow(AppError);
  });

  it('час вне 0..23 — ошибка, null разрешён', () => {
    expect(() =>
      parseScheduleSettings({ postsPerWeek: 1, preferredWeekday: 1, preferredHour: 24, timezone: 'UTC' }),
    ).toThrow(AppError);
    expect(() =>
      parseScheduleSettings({ postsPerWeek: 1, preferredWeekday: 1, preferredHour: -1, timezone: 'UTC' }),
    ).toThrow(AppError);
    expect(() =>
      parseScheduleSettings({ postsPerWeek: 1, preferredWeekday: 1, preferredHour: 9.5, timezone: 'UTC' }),
    ).toThrow(AppError);
  });

  it('таймзона обязана быть IANA-именем', () => {
    expect(() =>
      parseScheduleSettings({
        postsPerWeek: 1,
        preferredWeekday: null,
        preferredHour: null,
        timezone: 'Mars/Olympus_Mons',
      }),
    ).toThrow(AppError);
    expect(() =>
      parseScheduleSettings({
        postsPerWeek: 1,
        preferredWeekday: null,
        preferredHour: null,
        timezone: '',
      }),
    ).toThrow(AppError);
    expect(() => parseScheduleSettings(null)).toThrow(AppError);
  });
});

describe('первый слот и точка отсчёта', () => {
  const at = new Date('2026-11-22T12:00:00.000Z'); // воскресенье, 12:00 UTC

  it('firstRunAt считает ближайший выбранный день и час в таймзоне проекта', () => {
    const first = firstRunAt(
      parseScheduleSettings({
        postsPerWeek: 1,
        preferredWeekday: 1,
        preferredHour: 9,
        timezone: 'Europe/Moscow',
      }),
      at,
    );
    expect(first.toISOString()).toBe('2026-11-23T06:00:00.000Z');
    expect(first.getTime()).toBeGreaterThan(at.getTime());
  });

  it('firstRunAt без дня и часа — равномерный шаг от «сейчас»', () => {
    const first = firstRunAt(
      parseScheduleSettings({
        postsPerWeek: 2,
        preferredWeekday: null,
        preferredHour: null,
        timezone: 'Europe/Moscow',
      }),
      at,
    );
    expect(first.getTime()).toBe(at.getTime() + WEEK_MS / 2);
  });

  it('slotOrigin: слота нет или он просрочен — отсчёт от «сейчас»', () => {
    expect(slotOrigin(null, at)).toEqual(at);
    expect(slotOrigin(undefined, at)).toEqual(at);
    expect(slotOrigin(new Date('2026-11-16T09:00:00.000Z'), at)).toEqual(at);
  });

  it('slotOrigin: будущий слот не подтягивается к «сейчас»', () => {
    const future = new Date('2026-12-01T09:00:00.000Z');
    expect(slotOrigin(future, at)).toEqual(future);
  });
});

describe('идея по not_before', () => {
  const at = new Date('2026-11-22T12:00:00.000Z');

  it('без not_before брать можно сразу, раньше not_before — нельзя', () => {
    expect(isIdeaDue(null, at)).toBe(true);
    expect(isIdeaDue(new Date('2026-11-22T12:00:01.000Z'), at)).toBe(false);
    expect(isIdeaDue(new Date('2026-11-22T12:00:00.000Z'), at)).toBe(true);
    expect(isIdeaDue(new Date('2026-11-21T00:00:00.000Z'), at)).toBe(true);
  });
});
