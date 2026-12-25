/**
 * Подтверждение email: ссылка одноразовая, в том числе когда две попытки
 * пришли одновременно.
 *
 * Базы нет: `db` — заглушка drizzle-цепочки. Проверяем форму запроса и исход:
 * claim токена — ОДИН `UPDATE ... WHERE used_at IS NULL RETURNING`, отдельного
 * SELECT токена быть не должно (`tx.select` в заглушке бросает ошибку именно
 * поэтому), а отказ не должен ничего менять в таблице пользователей.
 */

import { describe, expect, it } from 'vitest';
import { emailTokens, sessions, users, type Db } from '@seoart/db';
import { AppError } from '@seoart/shared';

import { verifyEmail } from './verify';

const TOKEN = 'token-from-letter';
const USER_ID = 'user-1';

/** Одно изменение таблицы: где и какими значениями. */
interface Write {
  readonly table: string;
  readonly values: Record<string, unknown>;
}

/** Имя таблицы по ссылке на drizzle-объект: сравнение по тождеству, без строк в коде. */
function tableName(table: unknown): string {
  if (table === emailTokens) {
    return 'email_tokens';
  }
  if (table === users) {
    return 'users';
  }
  if (table === sessions) {
    return 'sessions';
  }
  return 'unknown';
}

/**
 * Заглушка drizzle с одной строкой токена в базе.
 *
 * `update(t).set(v).where(c)` здесь одновременно awaitable (как в drizzle —
 * можно без `returning`) и с методом `returning()`. Ответ по токенам отдаётся
 * ровно один раз: так же ведёт себя Postgres у `UPDATE ... WHERE used_at IS
 * NULL RETURNING` — первая команда забирает строку, вторая этой же командой
 * ничего не находит, потому что перечитывает строку после коммита первой.
 */
function fakeDb(claimRows: Array<{ userId: string }>) {
  const writes: Write[] = [];

  const statement = (table: string, values: Record<string, unknown>) => {
    const pending = Promise.resolve().then(() => {
      writes.push({ table, values });
      if (table !== 'email_tokens' || claimRows.length === 0) {
        return [];
      }
      return claimRows.splice(0, claimRows.length);
    });
    return Object.assign(pending, { returning: () => pending });
  };

  const tx = {
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: () => statement(tableName(table), values),
      }),
    }),
    // Claim должен быть UPDATE'ом: отдельный SELECT токена — это «сначала
    // прочитали, потом пометили», то есть гонка двух параллельных попыток.
    select: () => {
      throw new Error('claim токена обязан быть одним UPDATE, без предварительного SELECT');
    },
  };

  const db = {
    transaction: async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx),
  };

  return { db: db as unknown as Db, writes };
}

describe('verifyEmail', () => {
  it('гасит токен и подтверждает почту одним UPDATE с returning', async () => {
    const { db, writes } = fakeDb([{ userId: USER_ID }]);

    const verified = await verifyEmail(db, TOKEN);

    expect(verified).toEqual({ userId: USER_ID });
    const tokenWrite = writes.find((write) => write.table === 'email_tokens');
    expect(tokenWrite?.values.usedAt).toBeInstanceOf(Date);
    expect(writes.find((write) => write.table === 'users')?.values.emailVerifiedAt).toBeInstanceOf(
      Date,
    );
    // Сессии подтверждение не трогает.
    expect(writes.some((write) => write.table === 'sessions')).toBe(false);
  });

  it('использованный или истёкший токен — validation_error, пользователя не трогает', async () => {
    const { db, writes } = fakeDb([]);

    const error = await verifyEmail(db, TOKEN).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('validation_error');
    expect((error as AppError).httpStatus).toBe(400);
    expect((error as AppError).message).toBe(
      'Ссылка подтверждения недействительна, уже использована или истекла',
    );
    expect(writes.some((write) => write.table === 'users')).toBe(false);
  });

  it('две параллельные попытки по одной ссылке: проходит одна, вторая получает validation_error', async () => {
    const { db, writes } = fakeDb([{ userId: USER_ID }]);

    const results = await Promise.allSettled([verifyEmail(db, TOKEN), verifyEmail(db, TOKEN)]);

    const ok = results.filter((result) => result.status === 'fulfilled');
    const failed = results.filter((result) => result.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(AppError);
    expect((failed[0] as PromiseRejectedResult).reason).toHaveProperty('code', 'validation_error');
    // Почта подтверждена ровно один раз.
    expect(writes.filter((write) => write.table === 'users')).toHaveLength(1);
  });
});
