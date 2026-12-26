/**
 * Вход по паролю: пароль и подтверждение адреса — два разных отказа.
 *
 * Базы и настоящего выпуска сессий нет: `db` — заглушка drizzle-цепочки
 * (`select → from → innerJoin → where → limit`), `createSession` — шпион.
 * Проверяем в первую очередь порядок: про неподтверждённый адрес узнаёт только
 * тот, кто уже назвал верный пароль.
 *
 * `verifyPassword` — обёртка над настоящей функцией: сама проверка не подменена,
 * но видно, сколько раз и с каким хешем её позвали. Это единственный способ
 * проверить, что ветка «аккаунта нет» считает bcrypt так же, как ветка
 * «неверный пароль» (пункт 6.3 аудита: отказ не должен выдавать email временем
 * ответа).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@seoart/db';
import { AppError } from '@seoart/shared';

import { DUMMY_PASSWORD_HASH, loginWithPassword } from './login';
import { hashPassword, verifyPassword } from './password';

const createSession = vi.hoisted(() =>
  vi.fn(async (_db: unknown, userId: string) => ({
    token: `token-for-${userId}`,
    expiresAt: new Date('2026-01-31T00:00:00.000Z'),
  })),
);

const verifySpy = vi.hoisted(() => vi.fn());

vi.mock('./sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sessions')>();
  return { ...actual, createSession };
});

vi.mock('./password', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./password')>();
  verifySpy.mockImplementation((plain: string, hash: string) => actual.verifyPassword(plain, hash));
  return { ...actual, verifyPassword: verifySpy };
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
    verifySpy.mockClear();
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

  it('при отсутствии пользователя пароль всё равно сравнивается с bcrypt', async () => {
    const db = fakeDb([]);

    const error = await loginWithPassword(db, { email: EMAIL, password: PASSWORD }).catch(
      (thrown: unknown) => thrown,
    );

    // Сравнение обязано быть — ровно одно, против пустышки, с тем же паролем.
    expect(verifySpy).toHaveBeenCalledTimes(1);
    const [comparedPlain, comparedHash] = verifySpy.mock.calls[0] ?? [];
    expect(comparedPlain).toBe(PASSWORD);
    expect(comparedHash).toBe(DUMMY_PASSWORD_HASH);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('unauthorized');
    expect((error as AppError).message).toBe('Неверный email или пароль');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('отказ «аккаунта нет» по времени неотличим от «неверный пароль»', async () => {
    const missingUserMs = await measureRejection(fakeDb([]), PASSWORD);
    const wrongPasswordMs = await measureRejection(
      fakeDb([foundRow(passwordHash, null)]),
      'Wr0ngPassw0rdHere',
    );

    // Обе ветки делают по одному bcrypt-сравнению. Разница в разы означала бы,
    // что одна из них перестала считать и по этому сигналу перечисляли бы
    // зарегистрированные адреса. Запас на шум машины, но не на пустую ветку.
    expect(missingUserMs).toBeGreaterThanOrEqual(wrongPasswordMs * 0.3);
  });

  it('пустышка — настоящий bcrypt-хеш: фиктивное сравнение действительно считается', async () => {
    expect(DUMMY_PASSWORD_HASH).toMatch(/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/);
    expect(await verifyPassword(PASSWORD, DUMMY_PASSWORD_HASH)).toBe(false);
  });
});

/**
 * Сколько миллисекунд занимает отказ входа: замер вокруг одного вызова,
 * ошибка проглатывается — нас интересует только длительность.
 */
async function measureRejection(db: Db, password: string): Promise<number> {
  const startedAt = performance.now();
  await loginWithPassword(db, { email: EMAIL, password }).catch(() => undefined);
  return performance.now() - startedAt;
}
