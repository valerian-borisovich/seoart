import { describe, expect, it } from 'vitest';

import { AppError, PASSWORD_MIN_LENGTH } from '@seoart/shared';

import { assertPasswordPolicy, BCRYPT_COST, hashPassword, verifyPassword } from './password';

describe('assertPasswordPolicy', () => {
  it('принимает пароль ровно минимальной длины', () => {
    expect(() => assertPasswordPolicy('a'.repeat(PASSWORD_MIN_LENGTH))).not.toThrow();
  });

  it('короче минимума бросает validation_error с деталями для формы', () => {
    let thrown: unknown;
    try {
      assertPasswordPolicy('a'.repeat(PASSWORD_MIN_LENGTH - 1));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AppError);
    const error = thrown as AppError;
    expect(error.code).toBe('validation_error');
    expect(error.httpStatus).toBe(400);
    expect(error.message).toContain(String(PASSWORD_MIN_LENGTH));
    expect(error.details).toEqual({ min: PASSWORD_MIN_LENGTH });
  });
});

describe('hashPassword / verifyPassword', () => {
  it('хеширует со стоимостью 12 и без открытого пароля в строке', async () => {
    const hash = await hashPassword('пароль-для-теста');

    // префикс bcrypt: `$2<вариант>$<стоимость>$`
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(hash).toContain(String(BCRYPT_COST));
    expect(hash).not.toContain('пароль-для-теста');
  });

  it('один и тот же пароль хешируется по-разному (соль внутри)', async () => {
    const [first, second] = await Promise.all([
      hashPassword('пароль-для-теста'),
      hashPassword('пароль-для-теста'),
    ]);

    expect(first).not.toBe(second);
    expect(await verifyPassword('пароль-для-теста', first)).toBe(true);
    expect(await verifyPassword('пароль-для-теста', second)).toBe(true);
  });

  it('не подходит чужой пароль и не падает на битом хеше', async () => {
    const hash = await hashPassword('пароль-для-теста');

    expect(await verifyPassword('другой-пароль', hash)).toBe(false);
    expect(await verifyPassword('пароль-для-теста', 'не-хеш')).toBe(false);
    expect(await verifyPassword('пароль-для-теста', '')).toBe(false);
  });
});
