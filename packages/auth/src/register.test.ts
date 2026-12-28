import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableName, type Table } from 'drizzle-orm';
import * as agents from '@seoart/agents';
import type { Db } from '@seoart/db';

import { REFERRAL_BONUS_CREDITS } from './referral';
import {
  REFERRAL_CODE_ALPHABET,
  REFERRAL_CODE_LENGTH,
  TRIAL_CREDIT,
  generateReferralCode,
  isReferralCode,
  normalizeEmailForReferral,
  normalizeReferralCode,
  registerAccount,
} from './register';

describe('REFERRAL_BONUS_CREDITS', () => {
  it('равна 5 кредитам и остаётся целым числом', () => {
    expect(REFERRAL_BONUS_CREDITS).toBe(5);
    expect(Number.isInteger(REFERRAL_BONUS_CREDITS)).toBe(true);
    expect(REFERRAL_BONUS_CREDITS).toBeGreaterThan(0);
  });
});

describe('generateReferralCode', () => {
  it('даёт ровно 8 символов из алфавита A–Z0–9', () => {
    for (let i = 0; i < 200; i += 1) {
      const code = generateReferralCode();

      expect(code).toHaveLength(REFERRAL_CODE_LENGTH);
      expect(code).toMatch(/^[A-Z0-9]{8}$/);
    }
  });

  it('никогда не выдаёт строчных букв и символов вне алфавита', () => {
    const allowed = new Set(REFERRAL_CODE_ALPHABET.split(''));
    const outside = new Set<string>();

    for (let i = 0; i < 500; i += 1) {
      for (const character of generateReferralCode()) {
        if (!allowed.has(character)) {
          outside.add(character);
        }
      }
    }

    expect([...outside]).toEqual([]);
  });

  it('использует весь алфавит: ни одна буква не выпадает навсегда', () => {
    // 5000 кодов × 8 символов = 40000 выбросов. Шанс ни разу не вытащить
    // конкретный символ из 36 был бы равен (35/36)^40000 — то есть нулю.
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i += 1) {
      for (const character of generateReferralCode()) {
        seen.add(character);
      }
    }

    expect(seen.size).toBe(REFERRAL_CODE_ALPHABET.length);
  });

  it('разные вызовы дают разные коды', () => {
    const codes = new Set<string>();
    for (let i = 0; i < 2000; i += 1) {
      codes.add(generateReferralCode());
    }

    // 2000 кодов из 36^8 ≈ 2,8 трлн вариантов: совпадение было бы новостью.
    expect(codes.size).toBe(2000);
  });
});

describe('normalizeReferralCode', () => {
  it('обреза пробелы и поднимает регистр', () => {
    expect(normalizeReferralCode('  ab12cd34 ')).toBe('AB12CD34');
  });

  it('null и undefined превращает в пустую строку, а не в «undefined»', () => {
    expect(normalizeReferralCode(null)).toBe('');
    expect(normalizeReferralCode(undefined)).toBe('');
    expect(normalizeReferralCode('')).toBe('');
  });

  it('чужие символы не выбрасывает — решает isReferralCode', () => {
    expect(normalizeReferralCode('ab-12_cd')).toBe('AB-12_CD');
  });
});

describe('isReferralCode', () => {
  it('принимает код из 8 символов A–Z0–9, включая строчный ввод', () => {
    expect(isReferralCode('AB12CD34')).toBe(true);
    expect(isReferralCode('ab12cd34')).toBe(true);
    expect(isReferralCode('  AB12CD34  ')).toBe(true);
  });

  it('отклоняет другую длину', () => {
    expect(isReferralCode('AB12CD3')).toBe(false);
    expect(isReferralCode('AB12CD345')).toBe(false);
    expect(isReferralCode('')).toBe(false);
  });

  it('отклоняет символы вне алфавита', () => {
    expect(isReferralCode('AB12CD-4')).toBe(false);
    expect(isReferralCode('АБ12CD34')).toBe(false);
    expect(isReferralCode('AB12 CD34')).toBe(false);
    expect(isReferralCode('ref=AB12CD34')).toBe(false);
  });

  it('не считает кодом отсутствие кода', () => {
    expect(isReferralCode(null)).toBe(false);
    expect(isReferralCode(undefined)).toBe(false);
  });
});

describe('normalizeEmailForReferral', () => {
  it('схлопывает почтовый алиас одного ящика: плюс, точки, регистр, пробелы', () => {
    expect(normalizeEmailForReferral('Ivan.Petrov+promo@Gmail.com')).toBe('ivanpetrov@gmail.com');
    expect(normalizeEmailForReferral('ivan.petrov@example.com')).toBe('ivanpetrov@example.com');
    expect(normalizeEmailForReferral('  Ivan.Petrov+promo@gmail.com ')).toBe(
      'ivanpetrov@gmail.com',
    );
    expect(normalizeEmailForReferral('IVAN@EXAMPLE.COM')).toBe('ivan@example.com');
  });

  it('обрезает всё после первого + в локальной части', () => {
    expect(normalizeEmailForReferral('ivan+verify+twice@gmail.com')).toBe('ivan@gmail.com');
  });

  it('строку без @ или с пустой локальной частью приводит к нижнему регистру', () => {
    expect(normalizeEmailForReferral('Ivan')).toBe('ivan');
    expect(normalizeEmailForReferral('  IVAN ')).toBe('ivan');
    expect(normalizeEmailForReferral('@gmail.com')).toBe('@gmail.com');
  });

  it('разные ящики одного человека совпадают, разные люди — нет', () => {
    expect(normalizeEmailForReferral('Ivan.Petrov+Promo@Gmail.com')).toBe(
      normalizeEmailForReferral('ivan.petrov@gmail.com'),
    );
    expect(normalizeEmailForReferral('petr@gmail.com')).not.toBe(
      normalizeEmailForReferral('ivan@gmail.com'),
    );
  });
});

// ---------------------------------------------------------------------------
// registerAccount: бонус не при регистрации (раздел 6.2 аудита, П9)
// ---------------------------------------------------------------------------

/**
 * Здесь уже нужен журнал записей: проверяем, что именно и в каком `reason`
 * домен написал в `credit_transactions`. Fake — тот же принцип, что в
 * `oauth.test.ts`: ответы на SELECT по таблицам заготовлены по порядку
 * обращений, вставки и апдейты складываются в журнал.
 */

type Row = Record<string, unknown>;

interface Scenario {
  /** Ответы на SELECT по именам таблиц: по одному на обращение к таблице. */
  readonly reads?: Record<string, Row[][]>;
}

interface FakeDatabase {
  readonly db: Db;
  readonly inserts: Array<{ readonly table: string; readonly values: Row }>;
  readonly updates: Array<{ readonly table: string; readonly values: Row }>;
  /** Таблицы в порядке реальных SELECT — видно, не делает ли код лишних чтений. */
  readonly readLog: string[];
  rowsInsertedInto: (table: string) => Row[];
  updatesOnTable: (table: string) => Row[];
}

function fakeDatabase(scenario: Scenario = {}): FakeDatabase {
  const inserts: Array<{ table: string; values: Row }> = [];
  const updates: Array<{ table: string; values: Row }> = [];
  const readLog: string[] = [];
  const queues = new Map<string, Row[][]>();

  for (const [table, responses] of Object.entries(scenario.reads ?? {})) {
    queues.set(table, responses.map((rows) => [...rows]));
  }

  const takeRead = (table: string): Row[] => {
    readLog.push(table);
    return queues.get(table)?.shift() ?? [];
  };

  /** SELECT, который можно достроить (`from`/`where`/`limit`) и `await`. */
  function selectChain() {
    let table = '';
    const chain = {
      from: (source: Table) => {
        table = getTableName(source);
        return chain;
      },
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      then: (onOk: (rows: Row[]) => unknown, onErr: (error: unknown) => unknown) =>
        Promise.resolve(takeRead(table)).then(onOk, onErr),
    };
    return chain;
  }

  const INSERTED_IDS: Readonly<Record<string, Row>> = {
    accounts: { id: 'acc-new' },
    users: { id: 'usr-new' },
  };

  function insertChain(table: string) {
    const settled = (): Promise<Row[]> => Promise.resolve([INSERTED_IDS[table] ?? {}]);
    return {
      values: (row: Row) => {
        inserts.push({ table, values: row });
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
    update: (table: Table) => ({
      set: (values: Row) => {
        updates.push({ table: getTableName(table), values });
        return { where: () => Promise.resolve([]) };
      },
    }),
    // Подстановка играет и подключением, и транзакцией: savepoint для fake —
    // просто тот же объект.
    transaction: (callback: (tx: unknown) => Promise<unknown>) => callback(fake),
  };

  return {
    db: fake as unknown as Db,
    inserts,
    updates,
    readLog,
    rowsInsertedInto: (table: string) =>
      inserts.filter((entry) => entry.table === table).map((entry) => entry.values),
    updatesOnTable: (table: string) =>
      updates.filter((entry) => entry.table === table).map((entry) => entry.values),
  };
}

const sendEmailSpy = vi.spyOn(agents, 'sendVerificationEmail').mockResolvedValue(undefined);

afterEach(() => {
  sendEmailSpy.mockClear();
});

const REGISTER_INPUT = {
  email: 'ivan@example.com',
  password: 'correct horse battery staple',
  referralCode: 'ab12cd34',
};

describe('registerAccount и реферальный код', () => {
  it('обычная регистрация по коду: только trial, бонуса нет, referredBy записан', async () => {
    // Чтения по порядку: занятость email → пригласивший по коду → его почта
    // (проверка на self-referral) → свободен ли собственный код нового аккаунта.
    const fake = fakeDatabase({
      reads: {
        users: [[], [{ email: 'petr@example.com' }]],
        accounts: [[{ id: 'acc-ref' }], []],
      },
    });

    const registered = await registerAccount(fake.db, REGISTER_INPUT);

    expect(registered.referral.status).toBe('applied');
    expect(registered.referral).toMatchObject({
      code: 'AB12CD34',
      referrerAccountId: 'acc-ref',
      bonusCredits: REFERRAL_BONUS_CREDITS,
    });
    // Почту пригласившего прочитали ровно один раз и ровно там, где нужно.
    expect(fake.readLog).toEqual(['users', 'accounts', 'users', 'accounts']);

    const account = fake.rowsInsertedInto('accounts')[0] ?? {};
    expect(account['credits']).toBe(TRIAL_CREDIT);
    // Связь с пригласившим остаётся — по ней бонус придёт после подтверждения.
    expect(account['referredBy']).toBe('acc-ref');
    expect(String(account['referralCode'])).toMatch(/^[A-Z0-9]{8}$/);

    // Журнал: одна строка trial, ни одного начисления бонусной суммы (5).
    expect(fake.rowsInsertedInto('credit_transactions')).toEqual([
      { accountId: 'acc-new', delta: TRIAL_CREDIT, reason: 'grant' },
    ]);
    // И балансы никто не двигал: начисления нет до подтверждения email.
    expect(fake.updatesOnTable('accounts')).toEqual([]);
  });

  it('verifiedEmail (OAuth): код принят — бонус начисляется сразу (grant на сумму бонуса)', async () => {
    // После вставок `grantReferralBonusTx` считает: начисления новичку, затем
    // начисления пригласившему.
    const fake = fakeDatabase({
      reads: {
        users: [[], [{ email: 'petr@example.com' }]],
        accounts: [[{ id: 'acc-ref' }], []],
        credit_transactions: [[{ value: '0' }], [{ value: '0' }]],
      },
    });

    const registered = await registerAccount(fake.db, REGISTER_INPUT, { verifiedEmail: true });

    expect(registered.referral.status).toBe('applied');
    const account = fake.rowsInsertedInto('accounts')[0] ?? {};
    // Баланс при вставке всё равно trial: бонус докладывается апдейтом.
    expect(account['credits']).toBe(TRIAL_CREDIT);

    const journal = fake.rowsInsertedInto('credit_transactions');
    expect(journal).toHaveLength(3);
    expect(journal[0]).toEqual({ accountId: 'acc-new', delta: TRIAL_CREDIT, reason: 'grant' });
    // Основание то же `'grant'`, отличимое по сумме: trial — 1, бонус — 5.
    expect(journal[1]).toEqual({
      accountId: 'acc-new',
      delta: REFERRAL_BONUS_CREDITS,
      reason: 'grant',
    });
    expect(journal[2]).toEqual({
      accountId: 'acc-ref',
      delta: REFERRAL_BONUS_CREDITS,
      reason: 'grant',
    });
    // Балансы подняты обеим сторонам.
    expect(fake.updatesOnTable('accounts')).toHaveLength(2);
    // Подтверждённый провайдером адрес письма не получает.
    expect(fake.rowsInsertedInto('email_tokens')).toEqual([]);
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('verifiedEmail без кода: только trial, ни одного реферального начисления', async () => {
    const fake = fakeDatabase({ reads: { users: [[]], accounts: [[]] } });

    await registerAccount(
      fake.db,
      { email: REGISTER_INPUT.email, password: REGISTER_INPUT.password },
      { verifiedEmail: true },
    );

    expect(fake.rowsInsertedInto('credit_transactions')).toEqual([
      { accountId: 'acc-new', delta: TRIAL_CREDIT, reason: 'grant' },
    ]);
    expect(fake.updatesOnTable('accounts')).toEqual([]);
    // Кода нет (`none`) — почту пригласившего никто не спрашивал.
    expect(fake.readLog).toEqual(['users', 'accounts']);
  });

  it('незнакомый код: регистрация проходит, referredBy остаётся null', async () => {
    const fake = fakeDatabase({ reads: { users: [[]], accounts: [[], []] } });

    const registered = await registerAccount(fake.db, REGISTER_INPUT);

    expect(registered.referral).toEqual({ status: 'unknown', code: 'AB12CD34' });
    const account = fake.rowsInsertedInto('accounts')[0] ?? {};
    expect(account['referredBy']).toBeNull();
    expect(fake.rowsInsertedInto('credit_transactions')).toHaveLength(1);
    // Код не распознан — второго чтения `users` не было.
    expect(fake.readLog).toEqual(['users', 'accounts', 'accounts']);
  });

  it('self-referral плюс-алиасом: исход «незнакомый код», referredBy пуст, бонуса нет', async () => {
    // Пригласивший и регистрирующийся — один ящик в двух записях:
    // ivan.petrov@gmail.com приглашает сам себя как Ivan.Petrov+promo@gmail.com.
    const fake = fakeDatabase({
      reads: {
        users: [[], [{ email: 'ivan.petrov@gmail.com' }]],
        accounts: [[{ id: 'acc-ref' }], []],
      },
    });

    const registered = await registerAccount(fake.db, {
      email: 'Ivan.Petrov+promo@gmail.com',
      password: REGISTER_INPUT.password,
      referralCode: 'ab12cd34',
    });

    // Ответ неотличим от «такого кода нет»: не подсказываем про «свой код».
    expect(registered.referral).toEqual({ status: 'unknown', code: 'AB12CD34' });
    const account = fake.rowsInsertedInto('accounts')[0] ?? {};
    expect(account['referredBy']).toBeNull();
    // Только trial: начислений ни себе, ни «пригласившему».
    expect(fake.rowsInsertedInto('credit_transactions')).toEqual([
      { accountId: 'acc-new', delta: TRIAL_CREDIT, reason: 'grant' },
    ]);
    expect(fake.updatesOnTable('accounts')).toEqual([]);
  });

  it('self-referral при verifiedEmail: бонус не начисляется даже «в ту же транзакцию»', async () => {
    // Подтверждённый провайдером адрес — единственный путь, где бонус
    // начисляется сразу; именно он соблазнительнее всего для самоприглашения.
    const fake = fakeDatabase({
      reads: {
        users: [[], [{ email: 'Ivan.Petrov@Gmail.com' }]],
        accounts: [[{ id: 'acc-ref' }], []],
      },
    });

    const registered = await registerAccount(
      fake.db,
      { email: 'ivan.petrov@gmail.com', password: REGISTER_INPUT.password, referralCode: 'ab12cd34' },
      { verifiedEmail: true },
    );

    expect(registered.referral).toEqual({ status: 'unknown', code: 'AB12CD34' });
    const account = fake.rowsInsertedInto('accounts')[0] ?? {};
    expect(account['referredBy']).toBeNull();
    // Ни строчки начислений, ни одного сдвига баланса: `grantReferralBonusTx`
    // не вызывалась — в журнале только trial.
    expect(fake.rowsInsertedInto('credit_transactions')).toHaveLength(1);
    expect(fake.updatesOnTable('accounts')).toEqual([]);
    expect(fake.rowsInsertedInto('email_tokens')).toEqual([]);
    expect(sendEmailSpy).not.toHaveBeenCalled();
  });

  it('два разных gmail-ящика: приглашение работает как раньше — applied и бонус', async () => {
    // Регистрирующийся с плюс-алиасом — не совпадает с пригласившим: сравнение
    // нормализованных почт не должно ломать обычные приглашения на одном домене.
    const fake = fakeDatabase({
      reads: {
        users: [[], [{ email: 'ivan@gmail.com' }]],
        accounts: [[{ id: 'acc-ref' }], []],
        credit_transactions: [[{ value: '0' }], [{ value: '0' }]],
      },
    });

    const registered = await registerAccount(
      fake.db,
      { email: 'petr+news@gmail.com', password: REGISTER_INPUT.password, referralCode: 'ab12cd34' },
      { verifiedEmail: true },
    );

    expect(registered.referral.status).toBe('applied');
    const account = fake.rowsInsertedInto('accounts')[0] ?? {};
    expect(account['referredBy']).toBe('acc-ref');
    expect(fake.rowsInsertedInto('credit_transactions')).toHaveLength(3);
    expect(fake.updatesOnTable('accounts')).toHaveLength(2);
  });
});
