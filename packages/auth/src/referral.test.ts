/**
 * Начисление реферального бонуса: правила «раз в жизнь аккаунту» и «лимит на
 * пригласившего» — прямо на функции, чтобы оба пути вызова (`verifyEmail` и
 * OAuth-регистрация) не могли их разъехать.
 *
 * Базы нет: fake транзакции отвечает заготовленными счётчиками на SELECT и
 * складывает UPDATE/INSERT в журнал — видно, кому и сколько начислили.
 */

import { describe, expect, it } from 'vitest';
import { accounts, creditTransactions, type Db } from '@seoart/db';

import {
  REFERRAL_BONUS_CREDITS,
  REFERRAL_BONUS_MAX_PER_ACCOUNT,
  grantReferralBonusTx,
} from './referral';

type Row = Record<string, unknown>;

interface Write {
  readonly kind: 'update' | 'insert';
  readonly table: string;
  readonly values: Row;
}

function tableName(table: unknown): string {
  if (table === accounts) {
    return 'accounts';
  }
  if (table === creditTransactions) {
    return 'credit_transactions';
  }
  return 'unknown';
}

/**
 * Fake транзакции. Ответы на SELECT по `credit_transactions` — по порядку
 * обращений: первым всегда счётчик новичка, вторым — счётчик пригласившего.
 */
function fakeTx(creditRows: Row[][]) {
  const writes: Write[] = [];
  const queue = creditRows.map((rows) => [...rows]);

  const selectChain = () => {
    const chain = {
      from: () => chain,
      where: () => chain,
      then: (onOk: (rows: Row[]) => unknown, onErr: (error: unknown) => unknown) =>
        Promise.resolve(queue.shift() ?? []).then(onOk, onErr),
    };
    return chain;
  };

  const tx = {
    select: () => selectChain(),
    update: (table: unknown) => ({
      set: (values: Row) => {
        writes.push({ kind: 'update', table: tableName(table), values });
        return { where: () => Promise.resolve([]) };
      },
    }),
    insert: (table: unknown) => ({
      values: (values: Row) => {
        writes.push({ kind: 'insert', table: tableName(table), values });
        return Promise.resolve([]);
      },
    }),
  };

  // Тип транзакции выводится из колбэка Db['transaction']; fake шире нужного
  // по форме, сужаем как в остальных тестах пакета.
  const asTx: Parameters<Parameters<Db['transaction']>[0]>[0] =
    tx as unknown as Parameters<Parameters<Db['transaction']>[0]>[0];

  return { tx: asTx, writes };
}

const INPUT = { accountId: 'acc-new', referrerAccountId: 'acc-ref' };

describe('REFERRAL_BONUS_MAX_PER_ACCOUNT', () => {
  it('равен 10 и это целое число больше нуля', () => {
    expect(REFERRAL_BONUS_MAX_PER_ACCOUNT).toBe(10);
    expect(Number.isInteger(REFERRAL_BONUS_MAX_PER_ACCOUNT)).toBe(true);
    expect(REFERRAL_BONUS_MAX_PER_ACCOUNT).toBeGreaterThan(0);
  });
});

describe('grantReferralBonusTx', () => {
  it('первое начисление: обе стороны получают grant на сумму бонуса', async () => {
    const { tx, writes } = fakeTx([[{ value: '0' }], [{ value: '0' }]]);

    const result = await grantReferralBonusTx(tx, INPUT);

    expect(result).toEqual({ granted: true, referrerBonus: REFERRAL_BONUS_CREDITS });
    expect(writes.filter((write) => write.kind === 'insert')).toEqual([
      {
        kind: 'insert',
        table: 'credit_transactions',
        values: { accountId: 'acc-new', delta: REFERRAL_BONUS_CREDITS, reason: 'grant' },
      },
      {
        kind: 'insert',
        table: 'credit_transactions',
        values: { accountId: 'acc-ref', delta: REFERRAL_BONUS_CREDITS, reason: 'grant' },
      },
    ]);
    expect(writes.filter((write) => write.kind === 'update')).toHaveLength(2);
  });

  it('у новичка уже есть начисление — ни записей, ни апдейтов', async () => {
    // Счётчик новичка ненулевой — проверка пригласившего даже не нужна.
    const { tx, writes } = fakeTx([[{ value: '1' }]]);

    const result = await grantReferralBonusTx(tx, INPUT);

    expect(result).toEqual({ granted: false, referrerBonus: 0 });
    expect(writes).toEqual([]);
  });

  it('счётчик строкой (int8 из драйвера) не обманывает проверку', async () => {
    const { tx, writes } = fakeTx([[{ value: '2' }]]);

    const result = await grantReferralBonusTx(tx, INPUT);

    expect(result.granted).toBe(false);
    expect(writes).toEqual([]);
  });

  it('пригласивший ровно на лимите: новичку бонус, пригласившему ноль', async () => {
    const { tx, writes } = fakeTx([
      [{ value: '0' }],
      [{ value: String(REFERRAL_BONUS_MAX_PER_ACCOUNT) }],
    ]);

    const result = await grantReferralBonusTx(tx, INPUT);

    expect(result).toEqual({ granted: true, referrerBonus: 0 });
    expect(writes.filter((write) => write.kind === 'insert')).toEqual([
      {
        kind: 'insert',
        table: 'credit_transactions',
        values: { accountId: 'acc-new', delta: REFERRAL_BONUS_CREDITS, reason: 'grant' },
      },
    ]);
    expect(writes.filter((write) => write.kind === 'update')).toHaveLength(1);
  });

  it('пригласивший сверх лимита — то же поведение (проверка «<», не «==»)', async () => {
    const { tx, writes } = fakeTx([[{ value: '0' }], [{ value: '999' }]]);

    const result = await grantReferralBonusTx(tx, INPUT);

    expect(result).toEqual({ granted: true, referrerBonus: 0 });
    expect(writes.filter((write) => write.kind === 'insert')).toHaveLength(1);
  });

  it('пригласивший на одном шаге до лимита — получает последний бонус', async () => {
    const { tx, writes } = fakeTx([
      [{ value: '0' }],
      [{ value: String(REFERRAL_BONUS_MAX_PER_ACCOUNT - 1) }],
    ]);

    const result = await grantReferralBonusTx(tx, INPUT);

    expect(result).toEqual({ granted: true, referrerBonus: REFERRAL_BONUS_CREDITS });
    expect(writes.filter((write) => write.kind === 'insert')).toHaveLength(2);
  });
});
