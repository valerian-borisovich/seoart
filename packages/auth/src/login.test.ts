/**
 * Вход по паролю: пароль и подтверждение адреса — два разных отказа.
 *
 * Базы и настоящего выпуска сессий нет: `db` — заглушка drizzle-цепочки
 * (`select → from → innerJoin → where → limit`), `createSession` — шпион.
 * Проверяем в первую очередь порядок: про неподтверждённый адрес узнаёт только
 * тот, кто уже назвал верный пароль.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@seoart/db';
import { AppError } from '@seoart/shared';

import { loginWithPassword } from './login';
import { hashPassword } from './password';

const createSession = vi.hoisted(() =>
  vi.fn(async (_db: unknown, userId: string) => ({
    token: `token-for-${userId}`,
    expiresAt: new Date('2026-01-31T00:00:00.000Z'),
  })),
);

vi.mock('./sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sessions')>();
  return { ...actual, createSession };
});

const PASSWORD = 'Sup3rLongPassw0rd';
const EMAIL = 'ivan@example.com';

/** Заглушка drizzle-запроса: ответ всегда один и тот же, цепочка — пустышка. */
function fakeDb(rows: readonly unknown[]): Db {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    limit: async () => rows,
  };
  return { select: () => chain } as unknown as Db;
}

/** Строка того же вида, что даёт `select({ user, account })` во `login.ts`. */
function foundRow(passwordHash: string, emailVerifiedAt: Date | null): unknown {
  return {
    user: {
      id: 'user-1',
      accountId: 'account-1',
      email: EMAIL,
      role: 'owner',
      passwordHash,
      emailVerifiedAt,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    account: {
      id: 'account-1',
      name: 'example.com',
      credits: 1,
      referralCode: 'ABCDEFGH',
    },
  };
}

describe('loginWithPassword', () => {
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
  });

  beforeEach(() => {
    createSession.mockClear();
  });

  it('неподтверждённому адресу отказывает email_not_verified и не выпускает сессию', async () => {
    const db = fakeDb([foundRow(passwordHash, null)]);

    const error = await loginWithPassword(db, { email: EMAIL, password: PASSWORD }).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('email_not_verified');
    expect((error as AppError).httpStatus).toBe(403);
    expect((error as AppError).details).toEqual({ reason: 'email_not_verified' });
    expect(createSession).not.toHaveBeenCalled();
  });

  it('подтверждённому адресу выпускает сессию как раньше', async () => {
    const verifiedAt = new Date('2026-01-02T10:00:00.000Z');
    const db = fakeDb([foundRow(passwordHash, verifiedAt)]);

    const result = await loginWithPassword(db, { email: EMAIL, password: PASSWORD });

    expect(result.token).toBe('token-for-user-1');
    expect(result.expiresAt).toEqual(new Date('2026-01-31T00:00:00.000Z'));
    expect(result.actor.user.emailVerifiedAt).toEqual(verifiedAt);
    expect(createSession).toHaveBeenCalledWith(db, 'user-1');
  });

  it('неверный пароль — unauthorized даже для неподтверждённого адреса: статус почты не раскрывается', async () => {
    const db = fakeDb([foundRow(passwordHash, null)]);

    const error = await loginWithPassword(db, {
      email: EMAIL,
      password: 'Wr0ngPassw0rdHere',
    }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('unauthorized');
    expect((error as AppError).message).toBe('Неверный email или пароль');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('несуществующего email — тот же unauthorized, сессии нет', async () => {
    const db = fakeDb([]);

    const error = await loginWithPassword(db, { email: EMAIL, password: PASSWORD }).catch(
      (thrown: unknown) => thrown,
    );

    expect((error as AppError).code).toBe('unauthorized');
    expect(createSession).not.toHaveBeenCalled();
  });
});
