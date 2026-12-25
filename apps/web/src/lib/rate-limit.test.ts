/**
 * Тесты лимитера (пункт 6.3): время подаём руками (`now`), поэтому тесты
 * «перематывают» окно, а не спят.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { checkRateLimit, createRateLimiter, sharedRateLimiter } from './rate-limit';

/** Часы, которые крутим сами. */
function fakeClock(start = 0): { now: () => number; advance: (ms: number) => void } {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

const MINUTE = 60_000;

describe('createRateLimiter', () => {
  describe('окно из 5 попыток по 10 секунд', () => {
    const clock = fakeClock(1_000_000);
    const limiter = createRateLimiter({ now: clock.now });
    const rule = { limit: 5, windowMs: 10_000 };

    beforeEach(() => {
      limiter.reset();
    });

    it('пропускает запросы в пределах лимита и уменьшает запас', () => {
      for (let i = 0; i < 5; i += 1) {
        expect(limiter.check('k', rule)).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 4 - i });
      }
    });

    it('на шестом запросе отказывает и просит подождать', () => {
      for (let i = 0; i < 5; i += 1) {
        limiter.check('k', rule);
      }

      const verdict = limiter.check('k', rule);

      expect(verdict.allowed).toBe(false);
      expect(verdict.remaining).toBe(0);
      expect(verdict.retryAfterSeconds).toBeGreaterThan(0);
      expect(verdict.retryAfterSeconds).toBeLessThanOrEqual(10);
    });

    it('Retry-After — сколько осталось до освобождения слота, в секундах', () => {
      limiter.check('k', rule);
      clock.advance(3_500);
      for (let i = 0; i < 4; i += 1) {
        limiter.check('k', rule);
      }

      // Самая старая метка — t0; слот освободится через 6500 мс → вверх, 7 с.
      expect(limiter.check('k', rule).retryAfterSeconds).toBe(7);
    });

    it('после окна снова пропускает', () => {
      for (let i = 0; i < 5; i += 1) {
        limiter.check('k', rule);
      }
      expect(limiter.check('k', rule).allowed).toBe(false);

      clock.advance(10_000);

      expect(limiter.check('k', rule)).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 4 });
    });

    it('окно скользящее: слот освобождается по мере старения отдельных меток', () => {
      limiter.check('k', rule);
      clock.advance(6_000);
      for (let i = 0; i < 4; i += 1) {
        limiter.check('k', rule);
      }
      expect(limiter.check('k', rule).allowed).toBe(false);

      // Первая метка выпала из окна (прошло > 10 с), последняя ещё нет.
      clock.advance(5_000);

      expect(limiter.check('k', rule).allowed).toBe(true);
      expect(limiter.check('k', rule).allowed).toBe(false);
    });

    it('отказанные запросы не сдвигают окно (штраф за настойчивость не бесконечный)', () => {
      limiter.check('k', { limit: 1, windowMs: 10_000 });
      for (let i = 0; i < 5; i += 1) {
        clock.advance(1_500);
        expect(limiter.check('k', { limit: 1, windowMs: 10_000 }).allowed).toBe(false);
      }

      clock.advance(10_000);

      expect(limiter.check('k', { limit: 1, windowMs: 10_000 }).allowed).toBe(true);
    });

    it('разные ключи независимы', () => {
      for (let i = 0; i < 5; i += 1) {
        limiter.check('ip-1', rule);
      }
      expect(limiter.check('ip-1', rule).allowed).toBe(false);

      expect(limiter.check('ip-2', rule)).toEqual({ allowed: true, retryAfterSeconds: 0, remaining: 4 });
    });

    it('reset() забывает накопленное', () => {
      for (let i = 0; i < 5; i += 1) {
        limiter.check('k', rule);
      }
      expect(limiter.size()).toBe(1);

      limiter.reset();

      expect(limiter.size()).toBe(0);
      expect(limiter.check('k', rule).allowed).toBe(true);
    });
  });

  describe('память', () => {
    it('тотальная чистка убирает ключи, чьи метки полностью протухли', () => {
      const clock = fakeClock(0);
      const limiter = createRateLimiter({ now: clock.now, sweepThreshold: 2 });
      const rule = { limit: 3, windowMs: MINUTE };

      for (const key of ['a', 'b', 'c', 'd']) {
        limiter.check(key, rule);
      }
      expect(limiter.size()).toBe(4);

      // Прошло больше окна, обращаемся к новому ключу — он же запускает чистку.
      clock.advance(MINUTE + 1);
      limiter.check('e', rule);

      expect(limiter.size()).toBe(1);
    });

    it('чистка убирает мёртвый ключ и бережёт живой', () => {
      const clock = fakeClock(0);
      const limiter = createRateLimiter({ now: clock.now, sweepThreshold: 1 });
      const rule = { limit: 5, windowMs: MINUTE };

      limiter.check('dead', rule);
      limiter.check('alive', rule);
      clock.advance(30_000);
      limiter.check('alive', rule);

      // Прошло больше окна жизни 'dead', но не больше окна 'alive'.
      clock.advance(40_000);
      limiter.check('alive', rule);

      expect(limiter.size()).toBe(1);
      expect(limiter.check('alive', rule).allowed).toBe(true);
    });
  });
});

describe('checkRateLimit (лимитер по умолчанию)', () => {
  it('делит один счётчик на процесс и считает по своему ключу', () => {
    const before = sharedRateLimiter.size();
    const rule = { limit: 2, windowMs: MINUTE };

    expect(checkRateLimit('unit-test-key', rule).allowed).toBe(true);
    expect(checkRateLimit('unit-test-key', rule).allowed).toBe(true);
    expect(checkRateLimit('unit-test-key', rule).allowed).toBe(false);
    expect(sharedRateLimiter.size()).toBe(before + 1);

    sharedRateLimiter.reset();
  });
});
