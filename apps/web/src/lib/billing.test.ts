/**
 * Тесты `lib/billing.ts` — разбор тела, выбор HTTP-кодов, SQL-запросы и
 * применение webhook-событий. Базы и сети нет: `SqlExecutor` подменяется
 * заглушкой, провайдер — объектом с нужными полями.
 *
 * Что проверяется в первую очередь (правила, а не механика):
 *  - сумма и кредиты берутся из строки плана, а не из тела запроса;
 *  - потолок бюджета — снимок подписки, а не текущая сетка; трата — клиентская
 *    цена за период, перерасход не уходит в минус;
 *  - при пустом ключе нет ни запроса к Stripe, ни записи в базу;
 *  - повтор события не начисляет кредиты второй раз;
 *  - отмена не возвращает кредиты и не трогает баланс.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import * as shared from '@seoart/shared';
import { AppError, type BillingProvider, type BillingWebhookEvent } from '@seoart/shared';

import {
  applyBillingEvent,
  billingBaseUrl,
  BUDGET_ROLLING_DAYS,
  CHECKOUT_HTTP,
  formatDateTime,
  getAccountBilling,
  getBillingPlan,
  isFreePlanPrice,
  listBillingPlans,
  loadAccountBudget,
  parseCheckoutBody,
  sqlOf,
  startCheckout,
  toAccountBudget,
  toIso,
  toStatus,
  usdLabel,
  type SqlExecutor,
} from './billing';

const ACCOUNT_ID = '8f14e45f-ceea-467a-a2a1-1c0c1f0f0f0f';

// ── Заглушка базы ────────────────────────────────────────────────────────────

interface SqlCall {
  readonly text: string;
  readonly values: readonly unknown[];
}

type Responder = (text: string, values: readonly unknown[]) => unknown[];

/** Текст запроса из tagged-template с позиционными параметрами `$1…`. */
function render(strings: TemplateStringsArray): string {
  return strings.raw.join('$?');
}

function createFakeSql(respond: Responder): { calls: SqlCall[]; sql: SqlExecutor } {
  const calls: SqlCall[] = [];

  const sql = ((strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = render(strings);
    calls.push({ text, values });
    return Promise.resolve(respond(text, values));
  }) as SqlExecutor;

  sql.begin = <T>(handler: (tx: SqlExecutor) => Promise<T>): Promise<T> => handler(sql);
  return { calls, sql };
}

const has = (calls: readonly SqlCall[], needle: string): boolean =>
  calls.some((call) => call.text.includes(needle));

const planRows = [
  {
    id: 'free',
    name: 'Free',
    price_usd: '0.00',
    credits_per_period: 1,
    max_projects: 1,
  },
  {
    id: 'starter',
    name: 'Starter',
    price_usd: '49.00',
    credits_per_period: 30,
    max_projects: 1,
  },
];

// ── Тело запроса ─────────────────────────────────────────────────────────────

describe('parseCheckoutBody', () => {
  it('принимает planId и срезает пробелы', () => {
    expect(parseCheckoutBody({ planId: ' growth ' })).toEqual({ ok: true, planId: 'growth' });
  });

  it('не объект и массив → invalid_body', () => {
    expect(parseCheckoutBody(null)).toEqual({ ok: false, code: 'invalid_body' });
    expect(parseCheckoutBody('growth')).toEqual({ ok: false, code: 'invalid_body' });
    expect(parseCheckoutBody(['growth'])).toEqual({ ok: false, code: 'invalid_body' });
  });

  it('planId не строка, пустой или с мусором → plan_id', () => {
    expect(parseCheckoutBody({})).toEqual({ ok: false, code: 'plan_id' });
    expect(parseCheckoutBody({ planId: 42 })).toEqual({ ok: false, code: 'plan_id' });
    expect(parseCheckoutBody({ planId: '   ' })).toEqual({ ok: false, code: 'plan_id' });
    expect(parseCheckoutBody({ planId: 'growth; DROP TABLE plans' })).toEqual({
      ok: false,
      code: 'plan_id',
    });
    expect(parseCheckoutBody({ planId: 'x'.repeat(65) })).toEqual({ ok: false, code: 'plan_id' });
  });
});

describe('CHECKOUT_HTTP', () => {
  it('пустой ключ — 503 billing_not_configured', () => {
    expect(CHECKOUT_HTTP.not_configured).toEqual({
      status: 503,
      code: 'billing_not_configured',
    });
  });

  it('отказы различимы по коду: план, продажа, провайдер, тело', () => {
    expect(CHECKOUT_HTTP.plan_not_found.status).toBe(404);
    expect(CHECKOUT_HTTP.plan_not_sellable.status).toBe(400);
    expect(CHECKOUT_HTTP.provider_error.status).toBe(502);
    expect(CHECKOUT_HTTP.invalid_body.code).toBe('invalid_body');
  });
});

// ── Приведение значений ──────────────────────────────────────────────────────

describe('toIso / toStatus', () => {
  it('Date, epoch-секунды и ISO → одна и та же строка', () => {
    expect(toIso(new Date('2026-12-01T00:00:00.000Z'))).toBe('2026-12-01T00:00:00.000Z');
    expect(toIso('2026-12-01T00:00:00.000Z')).toBe('2026-12-01T00:00:00.000Z');
    expect(toIso(1750000000)).toBe('2025-06-15T15:06:40.000Z');
  });

  it('пустое, битое и null → null', () => {
    expect(toIso(null)).toBeNull();
    expect(toIso('')).toBeNull();
    expect(toIso('не дата')).toBeNull();
  });

  it('неизвестный статус → incomplete', () => {
    expect(toStatus('active')).toBe('active');
    expect(toStatus('past_due')).toBe('past_due');
    expect(toStatus('canceled')).toBe('canceled');
    expect(toStatus('полная_свобода')).toBe('incomplete');
    expect(toStatus(null)).toBe('incomplete');
  });
});

describe('usdLabel / isFreePlanPrice / formatDateTime', () => {
  it('цена без лишних нулей', () => {
    expect(usdLabel('49.00')).toBe('$49');
    expect(usdLabel('9.99')).toBe('$9.99');
    expect(usdLabel('0')).toBe('$0');
    expect(usdLabel('—')).toBe('');
  });

  it('нулевая цена — бесплатный план', () => {
    expect(isFreePlanPrice('0.00')).toBe(true);
    expect(isFreePlanPrice('49')).toBe(false);
    expect(isFreePlanPrice('мусор')).toBe(false);
  });

  it('дата форматируется, пустая и битая — пустая строка', () => {
    expect(formatDateTime('2026-12-01T10:30:00.000Z', 'en')).toContain('2026');
    expect(formatDateTime(null, 'ru')).toBe('');
    expect(formatDateTime('', 'ru')).toBe('');
    expect(formatDateTime('не дата', 'ru')).toBe('');
  });

  // ICU в разных версиях Node вставляет узкие пробелы (U+202F) перед AM/PM,
  // поэтому литеральные эталоны сравниваем после нормализации пробелов.
  const norm = (s: string): string => s.replace(/[\u202f\u00a0]/g, ' ');

  it('время форматируется в UTC с суффиксом « UTC» (en и ru)', () => {
    const iso = '2026-12-01T10:30:00.000Z';
    expect(norm(formatDateTime(iso, 'en'))).toBe('Dec 1, 2026, 10:30 AM UTC');
    expect(norm(formatDateTime(iso, 'ru'))).toBe('1 дек. 2026 г., 10:30 UTC');
    // суффикс добавлен нами: ровно один обычный пробел перед UTC в обеих локалях
    expect(formatDateTime(iso, 'en').endsWith(' UTC')).toBe(true);
    expect(formatDateTime(iso, 'ru').endsWith(' UTC')).toBe(true);
  });

  it('в UTC показывается UTC-время, а не местное (23:21Z — тот же день)', () => {
    const ru = norm(formatDateTime('2026-12-07T23:21:00.000Z', 'ru'));
    expect(ru).toBe('7 дек. 2026 г., 23:21 UTC');
  });

  it('эталон — тот же Intl.DateTimeFormat с timeZone: "UTC"', () => {
    const iso = '2026-12-01T10:30:00.000Z';
    for (const locale of ['en', 'ru'] as const) {
      const expected =
        new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'UTC',
        }).format(new Date(iso)) + ' UTC';
      expect(formatDateTime(iso, locale)).toBe(expected);
    }
  });

  it('результат не зависит от process.env.TZ', () => {
    const saved = process.env.TZ;
    try {
      process.env.TZ = 'Asia/Vladivostok';
      const east = formatDateTime('2026-12-07T23:21:00.000Z', 'ru');
      process.env.TZ = 'America/Sao_Paulo';
      const west = formatDateTime('2026-12-07T23:21:00.000Z', 'ru');
      process.env.TZ = 'UTC';
      expect(west).toBe(east);
      expect(formatDateTime('2026-12-07T23:21:00.000Z', 'ru')).toBe(east);
    } finally {
      if (saved === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = saved;
      }
    }
  });
});

/**
 * billingBaseUrl берёт origin из настроенного окружения (`publicOrigin` →
 * `getEnv`), а заголовкам запроса не верит. getEnv кэширует первый результат,
 * поэтому шпигуем его, чтобы каждый it видел свой PUBLIC_URL/APP_URL.
 */
let envSpy: ReturnType<typeof vi.spyOn> | undefined;

function setEnv(env: { APP_URL?: string; PUBLIC_URL?: string }) {
  envSpy?.mockRestore();
  envSpy = vi
    .spyOn(shared, 'getEnv')
    .mockReturnValue(env as unknown as ReturnType<typeof shared.getEnv>);
}

afterEach(() => {
  envSpy?.mockRestore();
  envSpy = undefined;
});

describe('billingBaseUrl', () => {
  it('поддельные заголовки игнорируются — возврат из оплаты ведёт на настроенный origin', () => {
    setEnv({
      APP_URL: 'http://localhost:3000',
      PUBLIC_URL: 'https://e9c2-aaaa.ngrok-free.app',
    });

    expect(
      billingBaseUrl({
        headers: {
          get: (name: string) =>
            name === 'x-forwarded-host'
              ? 'tunnel.example'
              : name === 'x-forwarded-proto'
                ? 'https'
                : name === 'host'
                  ? 'attacker.example'
                  : null,
        },
      }),
    ).toBe('https://e9c2-aaaa.ngrok-free.app');
  });

  it('без PUBLIC_URL берётся APP_URL', () => {
    setEnv({ APP_URL: 'https://app.seobot.local' });

    expect(billingBaseUrl({ headers: { get: () => null } })).toBe('https://app.seobot.local');
  });

  // Ветку «publicOrigin вернул undefined» (process.env.APP_URL →
  // http://localhost:3000) здесь не покрываем: она недостижима. getEnv по
  // типам обязан отдать APP_URL строкой, а publicOrigin при undefined
  // PUBLIC_URL вызывает trimSlash(env.APP_URL) без защиты — поэтому
  // undefined из publicOrigin произойти не может.
});

// ── Планы и состояние аккаунта ───────────────────────────────────────────────

describe('listBillingPlans / getBillingPlan', () => {
  it('читает только активные планы по возрастанию цены', async () => {
    const { calls, sql } = createFakeSql(() => planRows);
    const plans = await listBillingPlans(sql);

    expect(calls[0]?.text).toContain('FROM plans');
    expect(calls[0]?.text).toContain('is_active = true');
    expect(calls[0]?.text).toContain('ORDER BY price_usd ASC');
    expect(plans).toEqual([
      { id: 'free', name: 'Free', priceUsd: '0.00', creditsPerPeriod: 1, maxProjects: 1 },
      { id: 'starter', name: 'Starter', priceUsd: '49.00', creditsPerPeriod: 30, maxProjects: 1 },
    ]);
  });

  it('один план по id; нет строки — null', async () => {
    const found = createFakeSql(() => [planRows[1]]);
    expect(await getBillingPlan(found.sql, 'starter')).toMatchObject({
      id: 'starter',
      creditsPerPeriod: 30,
    });
    expect(found.calls[0]?.values).toEqual(['starter']);

    const missing = createFakeSql(() => []);
    expect(await getBillingPlan(missing.sql, 'ghost')).toBeNull();
  });
});

describe('getAccountBilling', () => {
  it('кредиты, подписка и история одним чтением', async () => {
    const { sql } = createFakeSql((text) => {
      if (text.includes('FROM accounts')) {
        return [{ credits: 12, plan_id: 'starter' }];
      }
      if (text.includes('FROM subscriptions')) {
        return [
          {
            provider: 'stripe',
            status: 'active',
            plan_id: 'starter',
            current_period_end: new Date('2026-12-01T00:00:00.000Z'),
            credits_snapshot: 30,
          },
        ];
      }
      return [
        {
          id: 'tx-1',
          delta: 30,
          reason: 'grant',
          created_at: new Date('2026-11-01T00:00:00.000Z'),
        },
      ];
    });

    const billing = await getAccountBilling(sql, ACCOUNT_ID);

    expect(billing.credits).toBe(12);
    expect(billing.planId).toBe('starter');
    expect(billing.subscription).toEqual({
      provider: 'stripe',
      status: 'active',
      planId: 'starter',
      currentPeriodEnd: '2026-12-01T00:00:00.000Z',
      creditsSnapshot: 30,
    });
    expect(billing.transactions).toEqual([
      { id: 'tx-1', delta: 30, reason: 'grant', createdAt: '2026-11-01T00:00:00.000Z' },
    ]);
  });

  it('пустая база: нули и null, без исключений', async () => {
    const { sql } = createFakeSql(() => []);
    const billing = await getAccountBilling(sql, ACCOUNT_ID);

    expect(billing).toMatchObject({ credits: 0, planId: null, subscription: null });
    expect(billing.transactions).toEqual([]);
  });
});

// ── Бюджет тарифа ────────────────────────────────────────────────────────────

const budgetRow = {
  budget_usd: '60.00',
  spent_usd: '0.012000',
  budget_policy: 'pause',
  plan_id: 'starter',
  plan_name: 'Starter',
  current_period_end: new Date('2026-12-05T00:00:00.000Z'),
};

describe('toAccountBudget', () => {
  it('потолок, трата и остаток — нормализованные строки, политика и период из строки', () => {
    expect(toAccountBudget(budgetRow)).toEqual({
      planId: 'starter',
      planName: 'Starter',
      budgetUsd: '60',
      spentUsd: '0.012',
      remainingUsd: '59.988',
      exhausted: false,
      policy: 'pause',
      periodEnd: '2026-12-05T00:00:00.000Z',
    });
  });

  it('трата равна потолку: остаток ноль и бюджет исчерпан', () => {
    const spent = toAccountBudget({ ...budgetRow, spent_usd: '60.000000' });
    expect(spent.remainingUsd).toBe('0');
    expect(spent.exhausted).toBe(true);
  });

  it('перерасход не уходит в минус: остаток ноль, исчерпан', () => {
    const over = toAccountBudget({ ...budgetRow, spent_usd: '61.20' });
    expect(over.remainingUsd).toBe('0');
    expect(over.exhausted).toBe(true);
  });

  it('нулевой потолок — не «исчерпан»: денежного бюджета у тарифа нет', () => {
    const noLimit = toAccountBudget({ ...budgetRow, budget_usd: '0.00', spent_usd: '0.00' });
    expect(noLimit).toMatchObject({ budgetUsd: '0', spentUsd: '0', remainingUsd: '0' });
    expect(noLimit.exhausted).toBe(false);
  });

  it('пустая строка и незнакомая политика — нули и политика по умолчанию', () => {
    expect(toAccountBudget(undefined)).toEqual({
      planId: null,
      planName: null,
      budgetUsd: '0',
      spentUsd: '0',
      remainingUsd: '0',
      exhausted: false,
      policy: 'free',
      periodEnd: null,
    });
    expect(toAccountBudget({ ...budgetRow, budget_policy: 'melt-down' }).policy).toBe('free');
  });
});

describe('loadAccountBudget', () => {
  it('потолок — снимок подписки важнее сетки, трата по клиентской цене за период', async () => {
    const { calls, sql } = createFakeSql(() => [budgetRow]);
    const budget = await loadAccountBudget(sql, ACCOUNT_ID);

    const text = calls[0]?.text ?? '';
    expect(text).toContain('COALESCE(s.budget_snapshot, plan.budget_usd, 0)');
    expect(text).toContain('sum(l.client_cost_usd)');
    expect(text).toContain("s.current_period_end - interval '1 month'");
    expect(text).toContain('make_interval(days =>');
    expect(text).toContain("s0.status IN ('active', 'past_due')");
    expect(calls[0]?.values).toEqual([BUDGET_ROLLING_DAYS, ACCOUNT_ID]);
    expect(budget.budgetUsd).toBe('60');
    expect(budget.remainingUsd).toBe('59.988');
  });

  it('без строки аккаунта — нулевой бюджет, а не исключение', async () => {
    const { sql } = createFakeSql(() => []);
    expect(await loadAccountBudget(sql, ACCOUNT_ID)).toMatchObject({
      budgetUsd: '0',
      spentUsd: '0',
      remainingUsd: '0',
      policy: 'free',
      periodEnd: null,
    });
  });
});

// ── Checkout ─────────────────────────────────────────────────────────────────

/** Провайдер-заглушка: считает вызовы и отвечает как попросили. */
function fakeProvider(
  behavior:
    | { readonly ready: false }
    | { readonly ready: true; readonly ok?: { url: string; sessionId: string } }
    | { readonly ready: true; readonly failure: Error },
): BillingProvider & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    id: 'stripe',
    checkoutReady: behavior.ready,
    webhookReady: behavior.ready,
    calls,
    createCheckoutSession: async (request) => {
      calls.push(request);
      if (!behavior.ready) {
        throw new AppError('external_service_error', 'STRIPE_SECRET_KEY не задан');
      }
      if ('failure' in behavior) {
        throw behavior.failure;
      }
      if ('ok' in behavior && behavior.ok !== undefined) {
        return behavior.ok;
      }
      return { sessionId: 'cs_test_1', url: 'https://checkout.stripe.com/pay/cs_test_1' };
    },
    handleWebhook: async () => {
      throw new AppError('validation_error', 'не используется');
    },
  };
}

const COMMAND = {
  accountId: ACCOUNT_ID,
  email: 'owner@example.com',
  planId: 'starter',
  appUrl: 'http://localhost:3000',
};

describe('startCheckout', () => {
  it('пустой ключ: 503-состояние и ни одного запроса в базу', async () => {
    const { calls, sql } = createFakeSql(() => []);
    const outcome = await startCheckout(sql, fakeProvider({ ready: false }), COMMAND);

    expect(outcome.kind).toBe('not_configured');
    expect(calls).toHaveLength(0);
  });

  it('плана нет в сетке → plan_not_found', async () => {
    const { sql } = createFakeSql(() => []);
    const outcome = await startCheckout(
      sql,
      fakeProvider({ ready: true }),
      { ...COMMAND, planId: 'ghost' },
    );
    expect(outcome.kind).toBe('plan_not_found');
  });

  it('бесплатный план не оформляют через оплату', async () => {
    const { calls, sql } = createFakeSql(() => [planRows[0]]);
    const outcome = await startCheckout(sql, fakeProvider({ ready: true }), {
      ...COMMAND,
      planId: 'free',
    });

    expect(outcome.kind).toBe('plan_not_sellable');
    expect(calls).toHaveLength(1);
  });

  it('сумма и название — из строки плана, а не из тела запроса', async () => {
    const provider = fakeProvider({ ready: true });
    const { sql } = createFakeSql(() => [planRows[1]]);

    const outcome = await startCheckout(sql, provider, {
      ...COMMAND,
      planId: 'STARTER '.trim().toLowerCase(),
    });

    expect(outcome).toMatchObject({ kind: 'ok', url: 'https://checkout.stripe.com/pay/cs_test_1' });
    expect(provider.calls[0]).toMatchObject({
      planId: 'starter',
      planName: 'Starter',
      priceUsd: '49.00',
      accountId: ACCOUNT_ID,
      email: 'owner@example.com',
      appUrl: 'http://localhost:3000',
    });
  });

  it('отказ провайдера → provider_error с его сообщением', async () => {
    const { sql } = createFakeSql(() => [planRows[1]]);
    const outcome = await startCheckout(
      sql,
      fakeProvider({ ready: true, failure: new AppError('external_service_error', 'Card declined') }),
      COMMAND,
    );

    expect(outcome.kind).toBe('provider_error');
    expect(outcome.kind === 'provider_error' && outcome.message).toBe('Card declined');
  });
});

// ── Применение событий ───────────────────────────────────────────────────────

function webhookEvent(patch: Partial<BillingWebhookEvent> = {}): BillingWebhookEvent {
  return {
    kind: 'activate',
    eventId: 'evt_1',
    eventType: 'checkout.session.completed',
    provider: 'stripe',
    providerRef: 'sub_1',
    accountId: ACCOUNT_ID,
    planId: 'starter',
    customerRef: 'cus_1',
    status: 'active',
    currentPeriodEnd: '2026-12-01T00:00:00.000Z',
    ...patch,
  };
}

const SUBSCRIPTION_ROW = {
  provider: 'stripe',
  status: 'active',
  plan_id: 'starter',
  current_period_end: new Date('2026-12-01T00:00:00.000Z'),
  credits_snapshot: 30,
};

/**
 * Настройка заглушки: какие строки возвращает каждый из запросов применения
 * события. Разбор по подстроке намеренно «от частного к общему»: сначала книга
 * транзакций, потом подписки и планы, и только потом `accounts` — иначе
 * `FOR UPDATE` в запросе баланса подсовывал бы строки не тому запросу.
 */
interface FakeDb {
  /** Аккаунт из `metadata.account_id` жив. */
  readonly account?: boolean;
  /** Аккаунт найден по подписке провайдера (metadata при этом мёртв). */
  readonly ownerBySubscription?: boolean;
  /** Найденная подписка (по `provider_ref`) — иначе её нет. */
  readonly subscription?: Record<string, unknown>;
  /** Строка плана. */
  readonly plan?: Record<string, unknown>;
  /** Баланс кредита на момент блокировки. */
  readonly credits?: number;
  /** Уже записанная строка этого события в книге транзакций. */
  readonly prior?: { id: string; status: string };
}

function fakeDb(spec: FakeDb): Responder {
  return (text: string): unknown[] => {
    if (text.includes('FROM billing_transactions')) {
      return spec.prior === undefined ? [] : [spec.prior];
    }
    if (text.includes('SELECT account_id FROM subscriptions')) {
      return spec.ownerBySubscription === true ? [{ account_id: ACCOUNT_ID }] : [];
    }
    if (text.includes('FROM subscriptions')) {
      return spec.subscription === undefined ? [] : [spec.subscription];
    }
    if (text.includes('FROM plans')) {
      return spec.plan === undefined ? [] : [spec.plan];
    }
    if (text.includes('FROM accounts WHERE id')) {
      if (text.includes('FOR UPDATE')) {
        return [{ credits: spec.credits ?? 0 }];
      }
      return spec.account === true ? [{ id: ACCOUNT_ID }] : [];
    }
    return [];
  };
}

const insertOf = (calls: readonly SqlCall[], table: string): SqlCall | undefined =>
  calls.find((call) => call.text.includes(`INSERT INTO ${table}`));

describe('applyBillingEvent', () => {
  it('чужое событие — игнор, база не тронута', async () => {
    const { calls, sql } = createFakeSql(() => []);
    const result = await applyBillingEvent(sql, webhookEvent({ kind: 'ignored' }));

    expect(result).toEqual({ kind: 'ignored' });
    expect(calls).toHaveLength(0);
  });

  it('аккаунт не найден ни в metadata, ни по подписке → unresolved', async () => {
    const { calls, sql } = createFakeSql(() => []);
    const result = await applyBillingEvent(sql, webhookEvent());

    expect(result).toEqual({ kind: 'unresolved' });
    expect(has(calls, 'FROM accounts')).toBe(true);
    expect(has(calls, 'FROM subscriptions')).toBe(true);
    expect(has(calls, 'UPDATE accounts')).toBe(false);
  });

  it('непривязанное событие остаётся в книге как pending', async () => {
    const { calls, sql } = createFakeSql(() => []);
    await applyBillingEvent(sql, webhookEvent());

    const insert = insertOf(calls, 'billing_transactions');
    expect(insert).toBeDefined();
    expect(insert?.text).toContain('ON CONFLICT (external_id) DO NOTHING');
    expect(insert?.text).toContain("'plan'");
    expect(insert?.text).toContain("'webhook'");
    // account_id, plan_id, credits, period_end, external_id, provider_ref, status
    expect(insert?.values).toEqual([
      null,
      'starter',
      null,
      '2026-12-01T00:00:00.000Z',
      'evt_1',
      'sub_1',
      'pending',
    ]);
  });

  it('оплата нового тарифа: upsert подписки, кредиты из плана, строка журнала', async () => {
    const { calls, sql } = createFakeSql(
      fakeDb({ account: true, plan: planRows[1], credits: 4 }),
    );

    const result = await applyBillingEvent(sql, webhookEvent());

    expect(result).toEqual({ kind: 'granted', delta: 30, balance: 34 });
    expect(has(calls, 'INSERT INTO subscriptions')).toBe(true);
    expect(has(calls, 'ON CONFLICT (provider_ref)')).toBe(true);
    expect(has(calls, 'FOR UPDATE')).toBe(true);
    expect(has(calls, 'UPDATE accounts')).toBe(true);
    expect(has(calls, 'INSERT INTO credit_transactions')).toBe(true);

    const insert = insertOf(calls, 'credit_transactions');
    expect(insert?.values).toEqual([ACCOUNT_ID, 30]);
  });

  it('начисленное событие закрывает строку книги в completed', async () => {
    const { calls, sql } = createFakeSql(
      fakeDb({ account: true, plan: planRows[1], credits: 4 }),
    );

    await applyBillingEvent(sql, webhookEvent());

    const insert = insertOf(calls, 'billing_transactions');
    expect(insert?.values).toEqual([
      ACCOUNT_ID,
      'starter',
      30,
      '2026-12-01T00:00:00.000Z',
      'evt_1',
      'sub_1',
      'completed',
    ]);
  });

  it('повтор события за тот же период — дубликат, без списаний и начислений', async () => {
    const { calls, sql } = createFakeSql(
      fakeDb({ account: true, subscription: SUBSCRIPTION_ROW }),
    );

    const result = await applyBillingEvent(sql, webhookEvent());

    expect(result).toEqual({ kind: 'duplicate' });
    expect(has(calls, 'UPDATE accounts')).toBe(false);
    expect(insertOf(calls, 'credit_transactions')).toBeUndefined();
    expect(insertOf(calls, 'subscriptions')).toBeUndefined();
    expect(insertOf(calls, 'billing_transactions')?.values).toContain('duplicate');
  });

  it('событие уже отработанной транзакции не начисляет второй раз', async () => {
    const { calls, sql } = createFakeSql(
      fakeDb({
        account: true,
        plan: planRows[1],
        prior: { id: 'tx-1', status: 'completed' },
      }),
    );

    const result = await applyBillingEvent(sql, webhookEvent());

    expect(result).toEqual({ kind: 'duplicate' });
    expect(has(calls, 'FOR UPDATE')).toBe(true);
    expect(has(calls, 'UPDATE accounts')).toBe(false);
    expect(insertOf(calls, 'credit_transactions')).toBeUndefined();
    expect(insertOf(calls, 'billing_transactions')).toBeUndefined();
  });

  it('pending-строку из книги дообрабатываем на месте, без второй строки', async () => {
    const { calls, sql } = createFakeSql(
      fakeDb({
        account: true,
        plan: planRows[1],
        credits: 0,
        prior: { id: 'tx-1', status: 'pending' },
      }),
    );

    const result = await applyBillingEvent(sql, webhookEvent());

    expect(result).toEqual({ kind: 'granted', delta: 30, balance: 30 });
    const update = calls.find((call) => call.text.includes('UPDATE billing_transactions'));
    expect(update).toBeDefined();
    expect(update?.values).toContain('tx-1');
    expect(update?.values).toContain('completed');
    expect(insertOf(calls, 'billing_transactions')).toBeUndefined();
  });

  it('продление на новый период начисляет ещё раз', async () => {
    const { sql } = createFakeSql(
      fakeDb({
        account: true,
        subscription: { ...SUBSCRIPTION_ROW, current_period_end: new Date('2026-11-01T00:00:00.000Z') },
        plan: planRows[1],
        credits: 5,
      }),
    );

    const result = await applyBillingEvent(
      sql,
      webhookEvent({ kind: 'renew', eventType: 'invoice.payment_succeeded' }),
    );

    expect(result).toMatchObject({ kind: 'granted', delta: 30, balance: 35 });
  });

  it('отмена: подписка canceled, кредиты не возвращаются', async () => {
    const { calls, sql } = createFakeSql(fakeDb({ account: true, subscription: SUBSCRIPTION_ROW }));

    const result = await applyBillingEvent(
      sql,
      webhookEvent({ kind: 'cancel', eventType: 'customer.subscription.deleted', status: 'canceled' }),
    );

    expect(result).toEqual({ kind: 'canceled' });
    expect(has(calls, "SET status = 'canceled'")).toBe(true);
    expect(has(calls, 'UPDATE accounts')).toBe(false);
    expect(has(calls, 'INSERT INTO credit_transactions')).toBe(false);
  });

  it('аккаунт из metadata мёртв, но подписка известна → начисляем её владельцу', async () => {
    const { calls, sql } = createFakeSql(
      fakeDb({ ownerBySubscription: true, plan: planRows[1] }),
    );

    const result = await applyBillingEvent(
      sql,
      webhookEvent({ accountId: '00000000-0000-4000-8000-000000000000' }),
    );

    expect(result).toMatchObject({ kind: 'granted', delta: 30, balance: 30 });
    const update = calls.find((call) => call.text.includes('UPDATE accounts'));
    expect(update?.values).toContain(ACCOUNT_ID);
  });

  it('известный тариф отдаёт свои кредиты; неизвестный — ни одного', async () => {
    const unknown = createFakeSql(fakeDb({ account: true, credits: 7 }));

    const result = await applyBillingEvent(unknown.sql, webhookEvent({ planId: 'ghost' }));

    expect(result).toEqual({ kind: 'granted', delta: 0, balance: 7 });
    expect(has(unknown.calls, 'INSERT INTO credit_transactions')).toBe(false);
    expect(has(unknown.calls, 'ON CONFLICT (provider_ref)')).toBe(true);
  });

  it('событие без provider_ref не начисляет: нечем опознать повтор', async () => {
    const { calls, sql } = createFakeSql(fakeDb({ account: true }));

    const result = await applyBillingEvent(sql, webhookEvent({ providerRef: null }));

    expect(result).toEqual({ kind: 'unresolved' });
    expect(has(calls, 'UPDATE accounts')).toBe(false);
    expect(insertOf(calls, 'billing_transactions')?.values).toContain('pending');
  });

  it('сериализуемся по external_id: advisory lock до FOR UPDATE и с eventId', async () => {
    const { calls, sql } = createFakeSql(
      fakeDb({ account: true, plan: planRows[1], credits: 4 }),
    );

    const result = await applyBillingEvent(sql, webhookEvent());

    expect(result).toEqual({ kind: 'granted', delta: 30, balance: 34 });
    // Lock запрашиваем первым запросом внутри транзакции, ещё до
    // SELECT ... FROM billing_transactions FOR UPDATE: именно он закрывает
    // гонку «строки ещё нет», когда блокировать нечего.
    const lockIndex = calls.findIndex((call) =>
      call.text.includes('pg_advisory_xact_lock'),
    );
    const forUpdateIndex = calls.findIndex(
      (call) =>
        call.text.includes('FROM billing_transactions') && call.text.includes('FOR UPDATE'),
    );
    expect(lockIndex).toBe(0);
    expect(forUpdateIndex).toBeGreaterThan(lockIndex);
    // Сериализация идёт по external_id события, а не по чему-то другому.
    expect(calls[lockIndex]?.values).toEqual(['evt_1', 0]);
  });
});

describe('sqlOf', () => {
  it('возвращает исполнителя с транзакцией', () => {
    const executor = sqlOf({
      $client: Object.assign(async () => [], {
        begin: async (handler: (tx: unknown) => unknown) => handler(null),
      }),
    } as unknown as Parameters<typeof sqlOf>[0]);

    expect(typeof executor).toBe('function');
    expect(typeof executor.begin).toBe('function');
  });
});
