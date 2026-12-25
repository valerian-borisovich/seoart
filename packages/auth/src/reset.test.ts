/**
 * Сброс пароля: рабочая ссылка одна, а claim токена — один UPDATE.
 *
 * Базы нет: `db` — заглушка drizzle-цепочки, письмо и сборка ссылки мокнуты.
 * Проверяем три вещи:
 *  — `requestPasswordReset` гасит прежние неиспользованные reset-токены ДО
 *    вставки нового (иначе старая ссылка из старого письма остаётся живым
 *    доступом к смене пароля);
 *  — `confirmPasswordReset` берёт токен одним `UPDATE ... RETURNING`, без
 *    предварительного SELECT (`tx.select` в заглушке бросает ошибку именно
 *    поэтому), поэтому две параллельные смены по одной ссылке не пройдут;
 *  — отказ (короткий пароль, чужой/сгоревший токен) не меняет ни пароль,
 *    ни сессии, и не сжигает токен раньше времени.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emailTokens, sessions, users, type Db } from '@seoart/db';
import { AppError } from '@seoart/shared';

import { confirmPasswordReset, requestPasswordReset } from './reset';
import { hashToken } from './tokens';

const EMAIL = 'ivan@example.com';
const TOKEN = 'token-from-letter';
const USER_ID = 'user-1';
const NEW_PASSWORD = 'another-correct-horse';

const sendPasswordResetEmail = vi.hoisted(() =>
  vi.fn(async (_message: { to: string; link: string }) => undefined),
);

vi.mock('@seoart/agents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@seoart/agents')>();
  return { ...actual, sendPasswordResetEmail };
});

vi.mock('./links', () => ({
  passwordResetLink: (token: string) => `https://app.test/reset-password?token=${token}`,
}));

/** Одно изменение таблицы: где и какими значениями. */
interface Write {
  readonly table: string;
  readonly values: Record<string, unknown>;
}

/** Порядок обращений к базе: нужно сравнить «погасить» и «вставить новый». */
interface Op {
  readonly kind: 'select' | 'update' | 'insert';
  readonly table: string;
  readonly values?: Record<string, unknown>;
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
 * Заглушка для `requestPasswordReset`: поиск пользователя, пометка старых
 * токенов, вставка нового.
 */
function fakeDb(user: { id: string; email: string } | undefined) {
  const ops: Op[] = [];

  const selectChain = {
    from: () => selectChain,
    where: () => selectChain,
    limit: async () => (user === undefined ? [] : [user]),
  };

  const db = {
    select: () => {
      ops.push({ kind: 'select', table: 'users' });
      return selectChain;
    },
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          ops.push({ kind: 'update', table: tableName(table), values });
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: Record<string, unknown>) => {
        ops.push({ kind: 'insert', table: tableName(table), values });
      },
    }),
  };

  return { db: db as unknown as Db, ops };
}

/**
 * Заглушка для `confirmPasswordReset`: одна строка токена в базе.
 *
 * Ответ по токенам отдаётся ровно один раз — так же ведёт себя Postgres у
 * `UPDATE ... WHERE used_at IS NULL RETURNING`: первая команда забирает
 * строку, вторая этой же командой ничего не находит.
 */
function fakeTxDb(claimRows: Array<{ userId: string }>) {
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
    delete: (table: unknown) => ({
      where: async () => {
        writes.push({ table: tableName(table), values: {} });
      },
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

beforeEach(() => {
  sendPasswordResetEmail.mockReset();
});

describe('requestPasswordReset', () => {
  it('гасит прежние неиспользованные reset-токены до вставки нового', async () => {
    const { db, ops } = fakeDb({ id: USER_ID, email: EMAIL });

    await requestPasswordReset(db, EMAIL);

    const revokeIndex = ops.findIndex(
      (op) => op.kind === 'update' && op.table === 'email_tokens',
    );
    const insertIndex = ops.findIndex((op) => op.kind === 'insert' && op.table === 'email_tokens');
    expect(revokeIndex).toBeGreaterThanOrEqual(0);
    expect(insertIndex).toBeGreaterThanOrEqual(0);
    expect(revokeIndex).toBeLessThan(insertIndex);
    expect(ops[revokeIndex]?.values?.usedAt).toBeInstanceOf(Date);
  });

  it('письмо уходит с новым токеном, а не с погашенным: хеш в базе совпадает со ссылкой', async () => {
    const { db, ops } = fakeDb({ id: USER_ID, email: EMAIL });

    await requestPasswordReset(db, EMAIL);

    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    const message = sendPasswordResetEmail.mock.calls[0]?.[0];
    const linkToken = new URL((message as { link: string }).link).searchParams.get('token') ?? '';
    const inserted = ops.find((op) => op.kind === 'insert')?.values;
    expect(inserted?.tokenHash).toBe(hashToken(linkToken));
    expect(inserted).toMatchObject({ userId: USER_ID, kind: 'reset' });
  });

  it('несуществующего email — молча: ни пометок токенов, ни письма', async () => {
    const { db, ops } = fakeDb(undefined);

    await requestPasswordReset(db, EMAIL);

    expect(ops.some((op) => op.kind === 'update' || op.kind === 'insert')).toBe(false);
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  });
});

describe('confirmPasswordReset', () => {
  it('берёт токен одним UPDATE с returning, меняет пароль и вычищает сессии', async () => {
    const { db, writes } = fakeTxDb([{ userId: USER_ID }]);

    await confirmPasswordReset(db, TOKEN, NEW_PASSWORD);

    expect(writes.find((write) => write.table === 'email_tokens')?.values.usedAt).toBeInstanceOf(
      Date,
    );
    expect(writes.find((write) => write.table === 'users')?.values.passwordHash).toMatch(
      /^\$2[aby]\$12\$/,
    );
    expect(writes.filter((write) => write.table === 'sessions')).toHaveLength(1);
  });

  it('сгоревший или чужой токен — validation_error: пароль и сессии не тронуты', async () => {
    const { db, writes } = fakeTxDb([]);

    const error = await confirmPasswordReset(db, TOKEN, NEW_PASSWORD).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('validation_error');
    expect((error as AppError).message).toBe(
      'Ссылка для смены пароля недействительна, уже использована или истекла',
    );
    expect(writes.some((write) => write.table === 'users')).toBe(false);
    expect(writes.some((write) => write.table === 'sessions')).toBe(false);
  });

  it('короткий пароль отклоняет до claim: токен не сгорает и им можно воспользоваться', async () => {
    const { db, writes } = fakeTxDb([{ userId: USER_ID }]);

    const error = await confirmPasswordReset(db, TOKEN, '123456789').catch(
      (thrown: unknown) => thrown,
    );

    expect((error as AppError).code).toBe('validation_error');
    expect(writes).toHaveLength(0);
  });

  it('две параллельные смены по одной ссылке: проходит одна, вторая получает validation_error', async () => {
    const { db, writes } = fakeTxDb([{ userId: USER_ID }]);

    const results = await Promise.allSettled([
      confirmPasswordReset(db, TOKEN, NEW_PASSWORD),
      confirmPasswordReset(db, TOKEN, `${NEW_PASSWORD}-second`),
    ]);

    const ok = results.filter((result) => result.status === 'fulfilled');
    const failed = results.filter((result) => result.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(AppError);
    expect((failed[0] as PromiseRejectedResult).reason).toHaveProperty('code', 'validation_error');
    // Пароль записан и сессии удалены ровно один раз.
    expect(writes.filter((write) => write.table === 'users')).toHaveLength(1);
    expect(writes.filter((write) => write.table === 'sessions')).toHaveLength(1);
  });
});
