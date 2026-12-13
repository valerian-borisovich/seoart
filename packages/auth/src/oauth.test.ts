/**
 * Тесты домена OAuth (этап 4.7): без живых провайдеров и без настоящей базы.
 *
 * БД подменяет маленький fake: он узнаёт таблицы через `getTableName`, на
 * чтение отдаёт заранее подготовленные строки (по таблице, по порядку
 * обращений), а все вставки складывает в журнал — так видно, что именно домен
 * написал и написал ли вообще. Уникальный индекс `user_identities` fake
 * изображает честно: после удачной вставки пара «провайдер + id» становится
 * видимой на чтении, поэтому второй вызов обязан дать `reuse`, а не вторую
 * строку.
 *
 * Письма не уходят: `sendVerificationEmail` подменён шпионом, и на нём же
 * проверяется, что `verifiedEmail: true` письма не отправляет.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableName, type Table } from 'drizzle-orm';
import * as agents from '@seoart/agents';
import { authProvider, type Db } from '@seoart/db';
import { AppError, PASSWORD_MIN_LENGTH } from '@seoart/shared';

import {
  OAUTH_PROVIDERS,
  generateProviderPassword,
  linkOAuthIdentity,
  oauthProviderSchema,
  parseOAuthProvider,
  resolveOAuthIdentity,
  type OAuthIdentityArgs,
} from './oauth';
import { assertPasswordPolicy } from './password';
import { registerAccount } from './register';

// ---------------------------------------------------------------------------
// fake db
// ---------------------------------------------------------------------------

/** Строка ответа: набор полей задаёт тест, fake их не интерпретирует. */
type Row = Record<string, unknown>;

interface Scenario {
  /**
   * Ответы на SELECT по именам таблиц: первый ответ — на первое обращение
   * к таблице, второй — на второе, дальше пустой список.
   */
  readonly reads?: Record<string, Row[][]>;
  /** Чем отвечает вставка в `user_identities`: например SQLSTATE 23505 — гонка. */
  readonly identityInsertError?: unknown;
}

interface FakeDatabase {
  readonly db: Db;
  /** Все вставки по порядку: таблица и значения. */
  readonly inserts: Array<{ readonly table: string; readonly values: Row }>;
  /** Строки, вставленные в таблицу (в порядке вставки). */
  readonly rowsInsertedInto: (table: string) => Row[];
}

/** Что fake отдаёт на `insert(...).returning({ id })`. */
const INSERTED_IDS: Readonly<Record<string, Row>> = {
  accounts: { id: 'acc-new' },
  users: { id: 'usr-new' },
};

function fakeDatabase(scenario: Scenario = {}): FakeDatabase {
  const inserts: Array<{ table: string; values: Row }> = [];
  const queues = new Map<string, Row[][]>();

  for (const [table, responses] of Object.entries(scenario.reads ?? {})) {
    queues.set(table, responses.map((rows) => [...rows]));
  }

  const takeRead = (table: string): Row[] => queues.get(table)?.shift() ?? [];

  /** Моделирует уникальный индекс: вписанная строка сразу видна на чтении. */
  const publishRead = (table: string, rows: readonly Row[]): void => {
    const queue = queues.get(table);
    if (queue === undefined) {
      queues.set(table, [[...rows]]);
      return;
    }
    queue.push([...rows]);
  };

  /** SELECT, который можно и достроить (`from`/`where`/`limit`), и `await`. */
  function selectChain() {
    let table = '';
    const chain = {
      from: (source: Table) => {
        table = getTableName(source);
        return chain;
      },
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      then: (onOk: (rows: Row[]) => unknown, onErr: (error: unknown) => unknown) => {
        if (table === '') {
          return Promise.reject(new Error('fake db: SELECT без from')).then(onOk, onErr);
        }
        return Promise.resolve(takeRead(table)).then(onOk, onErr);
      },
    };
    return chain;
  }

  function insertChain(table: string) {
    const settled = (): Promise<Row[]> => Promise.resolve([INSERTED_IDS[table] ?? {}]);
    const rejected = (failure: unknown): Promise<Row[]> => Promise.reject(failure);

    return {
      values: (row: Row) => {
        inserts.push({ table, values: row });

        if (table === 'user_identities' && scenario.identityInsertError !== undefined) {
          const failure = scenario.identityInsertError;
          return {
            returning: () => rejected(failure),
            then: (onOk: (rows: Row[]) => unknown, onErr: (error: unknown) => unknown) =>
              rejected(failure).then(onOk, onErr),
          };
        }

        if (table === 'user_identities') {
          publishRead('user_identities', [{ userId: row['userId'] }]);
        }

        return {
          returning: settled,
          then: (onOk: (rows: Row[]) => unknown, onErr: (error: unknown) => unknown) =>
            settled().then(onOk, onErr),
        };
      },
    };
  }

  const fake: Record<string, unknown> = {
    select: () => selectChain(),
    insert: (table: Table) => insertChain(getTableName(table)),
    update: () => ({ set: () => ({ where: () => Promise.resolve([]) }) }),
    // Одна и та же подстановка играет и подключением, и транзакцией: вложенная
    // `transaction` у drizzle — savepoint, для fake это просто тот же объект.
    transaction: (callback: (tx: unknown) => Promise<unknown>) => callback(fake),
  };

  return {
    db: fake as unknown as Db,
    inserts,
    rowsInsertedInto: (table: string) =>
      inserts.filter((entry) => entry.table === table).map((entry) => entry.values),
  };
}

/** Ошибка уникальности Postgres: так её присылает драйвер при 23505. */
function uniqueViolation(constraint: string): unknown {
  return { code: '23505', constraint };
}

// ---------------------------------------------------------------------------
// общие данные
// ---------------------------------------------------------------------------

const VERIFIED_AT = new Date('2026-12-01T10:00:00.000Z');

const GOOGLE_ARGS: OAuthIdentityArgs = {
  provider: 'google',
  providerUserId: 'google-sub-1',
  email: 'ivan@example.com',
  emailVerified: true,
};

/** Вытащить AppError: проверяем и код, и текст, а не только факт броска. */
async function appErrorFrom(run: Promise<unknown>): Promise<AppError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('ожидалась AppError, но функция отработала');
}

/**
 * Шпион на письма: один на файл, звонки чистятся после каждого теста.
 * Реальная отправка не должна случаться ни в одном тесте.
 */
const sendEmailSpy = vi
  .spyOn(agents, 'sendVerificationEmail')
  .mockResolvedValue(undefined);

afterEach(() => {
  sendEmailSpy.mockClear();
});

// ---------------------------------------------------------------------------
// провайдер
// ---------------------------------------------------------------------------

describe('oauthProviderSchema и parseOAuthProvider', () => {
  it('пропускают провайдеров первой волны', () => {
    expect(OAUTH_PROVIDERS).toEqual(['google', 'github']);
    expect(parseOAuthProvider('google')).toBe('google');
    expect(parseOAuthProvider('github')).toBe('github');
  });

  it('схема и список провайдеров не разъезжаются', () => {
    for (const provider of OAUTH_PROVIDERS) {
      expect(oauthProviderSchema.safeParse(provider).success).toBe(true);
    }
  });

  it('список домена совпадает с enum `auth_provider` в базе', () => {
    // Иначе в `user_identities.provider` можно вставить то, что домен не умеет
    // обслуживать, — и узнаешь об этом только на первом реальном входе.
    expect(authProvider.enumValues).toEqual([...OAUTH_PROVIDERS]);
  });

  it('отклоняют отложенный Apple, другую длину регистра и пустоту', () => {
    for (const raw of ['apple', '', ' ', 'google ', 'Google', 'gitHub']) {
      expect(oauthProviderSchema.safeParse(raw).success, raw).toBe(false);
    }

    expect(() => parseOAuthProvider('apple')).toThrowError(AppError);
    expect(() => parseOAuthProvider(null)).toThrowError(AppError);
    expect(() => parseOAuthProvider(undefined)).toThrowError(AppError);
  });

  it('ошибка неизвестного провайдера — validation_error, а не ответ базы', async () => {
    const { db, inserts } = fakeDatabase();

    const error = await appErrorFrom(
      linkOAuthIdentity(db, { ...GOOGLE_ARGS, provider: 'apple' }),
    );

    expect(error.code).toBe('validation_error');
    expect(inserts).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// чистое решение
// ---------------------------------------------------------------------------

describe('resolveOAuthIdentity', () => {
  it('reuse: идентификатор уже привязан — это тот же человек', () => {
    expect(
      resolveOAuthIdentity({ identityUserId: 'usr-1', existingUser: null }),
    ).toEqual({ outcome: 'reuse', userId: 'usr-1' });
  });

  it('reuse важнее адреса: связку не переносим на другого пользователя', () => {
    const resolution = resolveOAuthIdentity({
      identityUserId: 'usr-bound',
      existingUser: { id: 'usr-other', emailVerifiedAt: VERIFIED_AT },
    });

    expect(resolution).toEqual({ outcome: 'reuse', userId: 'usr-bound' });
  });

  it('link: пользователь есть и подтвердил адрес у нас', () => {
    expect(
      resolveOAuthIdentity({
        identityUserId: null,
        existingUser: { id: 'usr-1', emailVerifiedAt: VERIFIED_AT },
      }),
    ).toEqual({ outcome: 'link', userId: 'usr-1' });
  });

  it('create: такого адреса у нас нет', () => {
    expect(resolveOAuthIdentity({ identityUserId: null, existingUser: null })).toEqual({
      outcome: 'create',
    });
  });

  it('reject: адрес есть, но не подтверждён — привязка была бы угоном', () => {
    const resolution = resolveOAuthIdentity({
      identityUserId: null,
      existingUser: { id: 'usr-1', emailVerifiedAt: null },
    });

    expect(resolution).toEqual({ outcome: 'reject' });
    // Чужой id наружу не уходит: показывать его в отказе нечего.
    expect('userId' in resolution).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// пароль для OAuth-аккаунта
// ---------------------------------------------------------------------------

describe('generateProviderPassword', () => {
  it('проходит политику паролей и не упирается в лимит bcrypt', () => {
    for (let i = 0; i < 50; i += 1) {
      const password = generateProviderPassword();

      expect(() => assertPasswordPolicy(password)).not.toThrow();
      expect(password.length).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH);
      expect(Buffer.byteLength(password)).toBeLessThanOrEqual(72);
    }
  });

  it('разные вызовы дают разные пароли', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i += 1) {
      seen.add(generateProviderPassword());
    }

    expect(seen.size).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// оркестрация: linkOAuthIdentity
// ---------------------------------------------------------------------------

describe('linkOAuthIdentity', () => {
  it('reuse: ничего не пишет и отдаёт пользователя со связки', async () => {
    const fake = fakeDatabase({
      reads: {
        user_identities: [[{ userId: 'usr-1' }]],
        users: [[{ accountId: 'acc-1' }]],
      },
    });

    const result = await linkOAuthIdentity(fake.db, GOOGLE_ARGS);

    expect(result).toEqual({ userId: 'usr-1', accountId: 'acc-1', outcome: 'reuse' });
    expect(fake.inserts).toEqual([]);
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('link: привязывает идентификатор к подтверждённому пользователю', async () => {
    const fake = fakeDatabase({
      reads: {
        user_identities: [[]],
        users: [[{ id: 'usr-1', emailVerifiedAt: VERIFIED_AT }], [{ accountId: 'acc-1' }]],
      },
    });

    const result = await linkOAuthIdentity(fake.db, GOOGLE_ARGS);

    expect(result).toEqual({ userId: 'usr-1', accountId: 'acc-1', outcome: 'link' });
    expect(fake.rowsInsertedInto('user_identities')).toEqual([
      { userId: 'usr-1', provider: 'google', providerUserId: 'google-sub-1' },
    ]);
    // Чужой аккаунт не создаём — только строку связки.
    expect(fake.rowsInsertedInto('users')).toEqual([]);
    expect(fake.rowsInsertedInto('accounts')).toEqual([]);
  });

  it('reject: отказ привязки к неподтверждённому адресу и ноль записей', async () => {
    const fake = fakeDatabase({
      reads: {
        user_identities: [[]],
        users: [[{ id: 'usr-1', emailVerifiedAt: null }]],
      },
    });

    const error = await appErrorFrom(linkOAuthIdentity(fake.db, GOOGLE_ARGS));

    expect(error.code).toBe('forbidden');
    expect(error.message).toContain('не подтверждён');
    expect((error.details as { reason?: string }).reason).toBe('email_not_verified');
    expect(fake.inserts).toEqual([]);
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('create: заводит аккаунт и связку в одной транзакции, без письма', async () => {
    const fake = fakeDatabase({
      reads: {
        user_identities: [[]],
        // SELECT из users по порядку: владельца адреса нет, адреса нет внутри
        // registerAccount (та же проверка занятости), затем — сборка ответа.
        users: [[], [], [{ accountId: 'acc-new' }]],
        // SELECT из accounts — проверка реферального кода: код свободен.
        accounts: [[]],
      },
    });

    const result = await linkOAuthIdentity(fake.db, {
      ...GOOGLE_ARGS,
      email: '  Ivan@Example.COM ',
    });

    expect(result).toEqual({ userId: 'usr-new', accountId: 'acc-new', outcome: 'create' });

    expect(fake.rowsInsertedInto('accounts')).toHaveLength(1);
    expect(fake.rowsInsertedInto('credit_transactions')).toHaveLength(1);

    const insertedUsers = fake.rowsInsertedInto('users');
    expect(insertedUsers).toHaveLength(1);
    const user = insertedUsers[0] ?? {};
    // Адрес нормализован: в базу уходит нижний регистр, как ищет `users.email`.
    expect(user['email']).toBe('ivan@example.com');
    expect(user['emailVerifiedAt']).toBeInstanceOf(Date);
    expect(String(user['passwordHash'])).toMatch(/^\$2[aby]\$/);

    expect(fake.rowsInsertedInto('user_identities')).toEqual([
      { userId: 'usr-new', provider: 'google', providerUserId: 'google-sub-1' },
    ]);
    // Подтверждать нечего: письмо подтверждения не создаётся и не отправляется.
    expect(fake.rowsInsertedInto('email_tokens')).toEqual([]);
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('email провайдера без подтверждения провайдера — отказ до всякой записи', async () => {
    const fake = fakeDatabase();

    const error = await appErrorFrom(
      linkOAuthIdentity(fake.db, { ...GOOGLE_ARGS, emailVerified: false }),
    );

    expect(error.code).toBe('forbidden');
    expect((error.details as { reason?: string }).reason).toBe('provider_email_unverified');
    expect(fake.inserts).toEqual([]);
  });

  it('пустой id у провайдера — validation_error', async () => {
    const fake = fakeDatabase();

    const error = await appErrorFrom(linkOAuthIdentity(fake.db, { ...GOOGLE_ARGS, providerUserId: '  ' }));

    expect(error.code).toBe('validation_error');
    expect(fake.inserts).toEqual([]);
  });

  it('гонка по уникальности: проигравший получает reuse, а не ошибку', async () => {
    const fake = fakeDatabase({
      reads: {
        // 1 — связки нет; 2 — перечитывание после 23505: выиграл другой процесс.
        user_identities: [[], [{ userId: 'usr-raced' }]],
        users: [[{ id: 'usr-1', emailVerifiedAt: VERIFIED_AT }], [{ accountId: 'acc-raced' }]],
      },
      identityInsertError: uniqueViolation('user_identities_provider_user_id_key'),
    });

    const result = await linkOAuthIdentity(fake.db, GOOGLE_ARGS);

    expect(result).toEqual({ userId: 'usr-raced', accountId: 'acc-raced', outcome: 'reuse' });
  });

  it('повторный вызов той же пары не создаёт вторую строку: ключ держит', async () => {
    const fake = fakeDatabase({
      reads: {
        users: [
          [{ id: 'usr-1', emailVerifiedAt: VERIFIED_AT }],
          [{ accountId: 'acc-1' }],
          [{ accountId: 'acc-1' }],
        ],
      },
    });

    const first = await linkOAuthIdentity(fake.db, GOOGLE_ARGS);
    const second = await linkOAuthIdentity(fake.db, GOOGLE_ARGS);

    expect(first.outcome).toBe('link');
    expect(second).toEqual({ userId: 'usr-1', accountId: 'acc-1', outcome: 'reuse' });
    // Одна строка связки на пару «провайдер + чужой id»: второй вставки не было,
    // повторный вход читает то, что записал первый.
    expect(fake.rowsInsertedInto('user_identities')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// регистрация: verifiedEmail
// ---------------------------------------------------------------------------

describe('registerAccount с verifiedEmail', () => {
  const REGISTER_INPUT = {
    email: 'ivan@example.com',
    password: 'correct horse battery staple',
  };

  it('verifiedEmail: true — emailVerifiedAt заполнен, токена и письма нет', async () => {
    const fake = fakeDatabase({ reads: { users: [[]], accounts: [[]] } });

    const registered = await registerAccount(fake.db, REGISTER_INPUT, { verifiedEmail: true });

    expect(registered.userId).toBe('usr-new');
    const user = fake.rowsInsertedInto('users')[0] ?? {};
    expect(user['emailVerifiedAt']).toBeInstanceOf(Date);
    expect(fake.rowsInsertedInto('email_tokens')).toEqual([]);
    expect(sendEmailSpy).not.toHaveBeenCalled();
    // Пробный кредит и реферальный код остаются: провайдер входа их не отменяет.
    expect(fake.rowsInsertedInto('credit_transactions')).toHaveLength(1);
    expect(String(fake.rowsInsertedInto('accounts')[0]?.['referralCode'])).toMatch(/^[A-Z0-9]{8}$/);
  });

  it('без verifiedEmail — обычный путь: токен создан, письмо отправлено', async () => {
    const fake = fakeDatabase({ reads: { users: [[]], accounts: [[]] } });

    await registerAccount(fake.db, REGISTER_INPUT);

    const user = fake.rowsInsertedInto('users')[0] ?? {};
    expect(user['emailVerifiedAt']).toBeNull();

    const tokens = fake.rowsInsertedInto('email_tokens');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.['kind']).toBe('verify');
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    // Шпион проверяет и сам путь: если бы письмо не уходило, тест был бы красным.
    expect(sendEmailSpy).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'ivan@example.com' }),
    );
  });
});
