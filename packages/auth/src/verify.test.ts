/**
 * Подтверждение email: ссылка одноразовая, в том числе когда две попытки
 * пришли одновременно, и подтверждение — момент реферальной выплаты
 * (раздел 6.2 аудита, П9).
 *
 * Базы нет: `db` — заглушка drizzle-цепочки. Инвариантclaim'а сохранён:
 * гасение токена — ОДИН `UPDATE ... WHERE used_at IS NULL RETURNING`, SELECT
 * по `email_tokens` по-прежнему запрещён и бросает ошибку. Остальные таблицы
 * fake отвечает заготовленными строками по порядку обращений, а все записи
 * (UPDATE и INSERT) складываются в журнал — так видно, начислил домен бонус
 * или нет и на какую сумму (`grant` на `REFERRAL_BONUS_CREDITS`).
 */

import { describe, expect, it } from 'vitest';
import {
  accounts,
  creditTransactions,
  emailTokens,
  sessions,
  users,
  type Db,
} from '@seoart/db';
import { AppError } from '@seoart/shared';

import { REFERRAL_BONUS_CREDITS, REFERRAL_BONUS_MAX_PER_ACCOUNT } from './referral';
import { verifyEmail } from './verify';

const TOKEN = 'token-from-letter';
const USER_ID = 'user-1';

type Row = Record<string, unknown>;

/** Запись в таблицу: UPDATE или INSERT, с именем таблицы и значениями. */
interface Write {
  readonly kind: 'update' | 'insert';
  readonly table: string;
  readonly values: Row;
}

interface Scenario {
  /** Строки, которые вернёт claim-апдейт токена (обычно одна или ноль). */
  readonly claimRows?: Row[];
  /** Ответы на SELECT по именам таблиц: по одному на обращение к таблице. */
  readonly reads?: Record<string, Row[][]>;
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
  if (table === accounts) {
    return 'accounts';
  }
  if (table === creditTransactions) {
    return 'credit_transactions';
  }
  return 'unknown';
}

function fakeDb(scenario: Scenario = {}) {
  const writes: Write[] = [];
  const queues = new Map<string, Row[][]>();
  const claimRows = [...(scenario.claimRows ?? [])];

  for (const [table, responses] of Object.entries(scenario.reads ?? {})) {
    queues.set(table, responses.map((rows) => [...rows]));
  }

  const takeRead = (table: string): Row[] => queues.get(table)?.shift() ?? [];

  /** SELECT, который можно достроить (`from`/`innerJoin`/`where`/`limit`) и `await`. */
  function selectChain() {
    let table = '';
    const chain = {
      from: (source: unknown) => {
        table = tableName(source);
        return chain;
      },
      innerJoin: () => chain,
      where: () => chain,
      limit: () => chain,
      then: (onOk: (rows: Row[]) => unknown, onErr: (error: unknown) => unknown) => {
        // Claim обязан быть одним UPDATE: SELECT по токенам — это «сначала
        // прочитали, потом пометили», то есть гонка двух параллельных попыток.
        if (table === 'email_tokens') {
          return Promise.reject(
            new Error('claim токена обязан быть одним UPDATE, без предварительного SELECT'),
          ).then(onOk, onErr);
        }
        return Promise.resolve(takeRead(table)).then(onOk, onErr);
      },
    };
    return chain;
  }

  const tx = {
    update: (table: unknown) => ({
      set: (values: Row) => ({
        where: () => {
          const name = tableName(table);
          writes.push({ kind: 'update', table: name, values });
          // Ровно одна выдача строк: как Postgres у `UPDATE ... WHERE used_at
          // IS NULL RETURNING` — вторая команда перечитывает строку после
          // коммита первой и ничего не находит.
          if (name === 'email_tokens') {
            const pending = Promise.resolve(claimRows.splice(0, claimRows.length));
            return Object.assign(pending, { returning: () => pending });
          }
          return Promise.resolve([]);
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: Row) => {
        writes.push({ kind: 'insert', table: tableName(table), values });
        return Promise.resolve([]);
      },
    }),
    select: () => selectChain(),
  };

  const db = {
    transaction: async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx),
  };

  return {
    db: db as unknown as Db,
    writes,
    rowsWrittenTo: (table: string) =>
      writes.filter((write) => write.table === table).map((write) => write.values),
  };
}

describe('verifyEmail', () => {
  it('гасит токен и подтверждает почту одним UPDATE с returning', async () => {
    const { db, writes } = fakeDb({
      claimRows: [{ userId: USER_ID }],
      // Аккаунт без пригласившего (JOIN пустой): подтверждение — только подтверждение.
      reads: { users: [[]] },
    });

    const verified = await verifyEmail(db, TOKEN);

    expect(verified).toEqual({ userId: USER_ID });
    const tokenWrite = writes.find((write) => write.table === 'email_tokens');
    expect(tokenWrite?.values.usedAt).toBeInstanceOf(Date);
    expect(writes.find((write) => write.table === 'users')?.values.emailVerifiedAt).toBeInstanceOf(
      Date,
    );
    // Сессии подтверждение не трогает.
    expect(writes.some((write) => write.table === 'sessions')).toBe(false);
    expect(writes.some((write) => write.table === 'credit_transactions')).toBe(false);
  });

  it('использованный или истёкший токен — validation_error, пользователя не трогает', async () => {
    const { db, writes } = fakeDb({ claimRows: [] });

    const error = await verifyEmail(db, TOKEN).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('validation_error');
    expect((error as AppError).httpStatus).toBe(400);
    expect((error as AppError).message).toBe(
      'Ссылка подтверждения недействительна, уже использована или истекла',
    );
    expect(writes.some((write) => write.table === 'users')).toBe(false);
    expect(writes.some((write) => write.table === 'credit_transactions')).toBe(false);
  });

  it('две параллельные попытки по одной ссылке: проходит одна, вторая получает validation_error', async () => {
    const { db, writes } = fakeDb({
      claimRows: [{ userId: USER_ID }],
      reads: { users: [[]] },
    });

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

  it('аккаунт по реферальному коду: обе стороны получают grant на сумму бонуса', async () => {
    const { db, writes } = fakeDb({
      claimRows: [{ userId: USER_ID }],
      reads: {
        // JOIN users→accounts: аккаунт пришёл по чужому коду.
        users: [[{ accountId: 'acc-new', referredBy: 'acc-ref' }]],
        // Счётчик бонусных начислений (`grant` на 5): сначала у новичка (0),
        // затем у пригласившего (3).
        credit_transactions: [[{ value: '0' }], [{ value: '3' }]],
      },
    });

    await verifyEmail(db, TOKEN);

    const journal = writes
      .filter((write) => write.kind === 'insert')
      .map((write) => write.values);
    expect(journal).toEqual([
      { accountId: 'acc-new', delta: REFERRAL_BONUS_CREDITS, reason: 'grant' },
      { accountId: 'acc-ref', delta: REFERRAL_BONUS_CREDITS, reason: 'grant' },
    ]);
    // Балансы подняты обеим сторонам.
    expect(writes.filter((write) => write.kind === 'update' && write.table === 'accounts')).toHaveLength(2);
  });

  it('бонус по рефералу уже начислялся — повторная выдача не плодит кредиты', async () => {
    // Страховка идемпотентности: подтверждение прошло (например, перевыпущенной
    // ссылкой), а `grant` на бонусную сумму (5) у новичка уже есть.
    const { db, writes } = fakeDb({
      claimRows: [{ userId: USER_ID }],
      reads: {
        users: [[{ accountId: 'acc-new', referredBy: 'acc-ref' }]],
        credit_transactions: [[{ value: '1' }]],
      },
    });

    await verifyEmail(db, TOKEN);

    expect(writes.some((write) => write.table === 'credit_transactions')).toBe(false);
    expect(writes.some((write) => write.kind === 'update' && write.table === 'accounts')).toBe(
      false,
    );
    // Само подтверждение при этом состоялось.
    expect(writes.find((write) => write.table === 'users')?.values.emailVerifiedAt).toBeInstanceOf(
      Date,
    );
  });

  it('пригласивший на лимите: новичок получает бонус, пригласивший — нет', async () => {
    const { db, writes } = fakeDb({
      claimRows: [{ userId: USER_ID }],
      reads: {
        users: [[{ accountId: 'acc-new', referredBy: 'acc-ref' }]],
        credit_transactions: [[{ value: '0' }], [{ value: String(REFERRAL_BONUS_MAX_PER_ACCOUNT) }]],
      },
    });

    await verifyEmail(db, TOKEN);

    const journal = writes
      .filter((write) => write.kind === 'insert')
      .map((write) => write.values);
    expect(journal).toEqual([
      { accountId: 'acc-new', delta: REFERRAL_BONUS_CREDITS, reason: 'grant' },
    ]);
    // Один апдейт баланса — новичку; пригласивший сверх лимита ничего не получает.
    expect(writes.filter((write) => write.kind === 'update' && write.table === 'accounts')).toHaveLength(1);
  });

  it('аккаунт без пригласившего: подтверждение не дёргает кредитный журнал', async () => {
    const { db, writes } = fakeDb({
      claimRows: [{ userId: USER_ID }],
      reads: { users: [[{ accountId: 'acc-new', referredBy: null }]] },
    });

    await verifyEmail(db, TOKEN);

    expect(writes.some((write) => write.table === 'credit_transactions')).toBe(false);
    expect(writes.some((write) => write.kind === 'update' && write.table === 'accounts')).toBe(
      false,
    );
  });
});
