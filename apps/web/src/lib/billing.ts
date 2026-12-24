/**
 * Биллинг для web: тарифная сетка, денежный бюджет тарифа, checkout и
 * применение webhook-событий к базе. Каждое «денежное» событие провайдера
 * оставляет строку в `billing_transactions` — книгу транзакций, которая
 * переживает перезапуск процесса и превращает неразобранные события в очередь
 * для админки.
 *
 * Разделение ответственности (ADR 0005): правила «что сделать с событием» живут
 * в `@seoart/shared` (`decideBillingAction`), здесь только SQL — чтение планов,
 * upsert подписки, начисление кредитов. Роуты лишь оркестрируют: приняли тело →
 * спросили провайдера → отдали результат.
 *
 * Бюджет периода читаем тем же правилом, что и админская сводка
 * (`loadAdminOverview` в `admin-data`): иначе клиент и оператор увидели бы
 * разные деньги за одну и ту же генерацию.
 *
 * База — сырой SQL через `db.$client` (как в остальных lib-модулях web).
 * Единственная граница типов — `sqlOf`: наружу отдаём узкий `SqlExecutor`,
 * который подменяется заглушкой в тестах, поэтому запросы проверяются без БД.
 */

import type { Db } from '@seoart/db';
import {
  BILLING_PROVIDER,
  createEventLedger,
  decideBillingAction,
  decideWebhookTransaction,
  isAppError,
  priceUsdToCents,
  type BillingProvider,
  type BillingTransactionStatus,
  type BillingWebhookEvent,
  type BudgetPolicy,
  type SubscriptionStatus,
} from '@seoart/shared';

import {
  budgetPolicyOf,
  diffUsdMicro,
  fromUsdMicro,
  isUuid,
  isoOf,
  toBillingTxStatus,
  toInt,
  usdMicro,
} from './admin-data';
import { publicOrigin } from './public-origin';

/** Сколько движений кредита показывать на странице биллинга. */
export const HISTORY_LIMIT = 8;

/**
 * Формат `planId`: slug или короткий id из БД.
 *
 * Строгий набор планов здесь не проверяем — тарифная сетка живёт в БД и
 * меняется без релиза; ограничиваемся алфавитом и длиной, чтобы в SQL и в
 * metadata Stripe не уехал мусор.
 */
const PLAN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// ── Доступ к базе ────────────────────────────────────────────────────────────

/**
 * Узкий слой SQL: один tagged-template и транзакция.
 *
 * Под него подходит `db.$client` (postgres.js) и заглушка из тестов: тесты
 * видят текст запроса и параметры, БД для них не нужна.
 */
export interface SqlExecutor {
  <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T[]>;
  begin<T>(handler: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

/**
 * Адаптер `db.$client` → `SqlExecutor`.
 *
 * Единственное место, где типы postgres.js встречаются с нашим интерфейсом:
 * сигнатуры совместимы по смыслу, но вывести это типами нельзя — поэтому
 * каст здесь и только здесь.
 */
export function sqlOf(db: Db): SqlExecutor {
  return db.$client as unknown as SqlExecutor;
}

// ── Приведение значений из postgres.js ───────────────────────────────────────

/** ISO-строка из `Date` / epoch-секунд / ISO-строки; пустое → `null`. */
export function toIso(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  }
  if (typeof raw === 'number') {
    return new Date(raw * 1000).toISOString();
  }
  const parsed = new Date(String(raw));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Строгий статус подписки: неизвестное значение — `incomplete`. */
export function toStatus(raw: unknown): SubscriptionStatus {
  const value = typeof raw === 'string' ? raw : '';
  return value === 'active' || value === 'past_due' || value === 'canceled'
    ? value
    : 'incomplete';
}

// ── Планы ────────────────────────────────────────────────────────────────────

/** План из `plans`: цена numeric(10,2) приходит строкой. */
export interface Plan {
  readonly id: string;
  readonly name: string;
  readonly priceUsd: string;
  readonly creditsPerPeriod: number;
  readonly maxProjects: number;
}

interface PlanRow {
  readonly id: string;
  readonly name: string;
  readonly price_usd: unknown;
  readonly credits_per_period: unknown;
  readonly max_projects: unknown;
}

function toPlan(row: PlanRow): Plan {
  return {
    id: row.id,
    name: row.name,
    priceUsd: String(row.price_usd ?? '0'),
    creditsPerPeriod: toInt(row.credits_per_period),
    maxProjects: toInt(row.max_projects),
  };
}

/** Активные планы по возрастанию цены — тот же порядок, что на `/pricing`. */
export async function listBillingPlans(sql: SqlExecutor): Promise<Plan[]> {
  const rows = await sql<PlanRow>`
    SELECT id, name, price_usd, credits_per_period, max_projects
    FROM plans
    WHERE is_active = true
    ORDER BY price_usd ASC, id ASC
  `;
  return rows.map(toPlan);
}

/** Один активный план или `null`. */
export async function getBillingPlan(sql: SqlExecutor, planId: string): Promise<Plan | null> {
  const rows = await sql<PlanRow>`
    SELECT id, name, price_usd, credits_per_period, max_projects
    FROM plans
    WHERE is_active = true AND id = ${planId}
    LIMIT 1
  `;
  const row = rows[0];
  return row === undefined ? null : toPlan(row);
}

// ── Состояние биллинга аккаунта ──────────────────────────────────────────────

export interface SubscriptionView {
  readonly provider: string;
  readonly status: SubscriptionStatus;
  readonly planId: string | null;
  readonly currentPeriodEnd: string | null;
  readonly creditsSnapshot: number | null;
}

export interface CreditTransactionView {
  readonly id: string;
  readonly delta: number;
  readonly reason: string;
  readonly createdAt: string;
}

export interface AccountBilling {
  readonly credits: number;
  readonly planId: string | null;
  readonly subscription: SubscriptionView | null;
  readonly transactions: readonly CreditTransactionView[];
}

interface AccountRow {
  readonly credits: unknown;
  readonly plan_id: string | null;
}

interface SubscriptionRow {
  readonly provider: string;
  readonly status: unknown;
  readonly plan_id: string | null;
  readonly current_period_end: unknown;
  readonly credits_snapshot: unknown;
}

interface TransactionRow {
  readonly id: string;
  readonly delta: unknown;
  readonly reason: unknown;
  readonly created_at: unknown;
}

/** Активная (или последняя) подписка аккаунта в Stripe. */
async function loadSubscription(
  sql: SqlExecutor,
  accountId: string,
  providerRef: string | null,
): Promise<SubscriptionView | null> {
  const rows =
    providerRef === null
      ? await sql<SubscriptionRow>`
          SELECT provider, status, plan_id, current_period_end, credits_snapshot
          FROM subscriptions
          WHERE account_id = ${accountId} AND provider = ${BILLING_PROVIDER}
          ORDER BY created_at DESC
          LIMIT 1
        `
      : await sql<SubscriptionRow>`
          SELECT provider, status, plan_id, current_period_end, credits_snapshot
          FROM subscriptions
          WHERE provider = ${BILLING_PROVIDER} AND provider_ref = ${providerRef}
          LIMIT 1
        `;

  const row = rows[0];
  if (row === undefined) {
    return null;
  }

  return {
    provider: row.provider,
    status: toStatus(row.status),
    planId: row.plan_id,
    currentPeriodEnd: toIso(row.current_period_end),
    creditsSnapshot: row.credits_snapshot === null ? null : toInt(row.credits_snapshot),
  };
}

/** Кредиты, план, подписка и последние движения кредита — всё для страницы. */
export async function getAccountBilling(
  sql: SqlExecutor,
  accountId: string,
  limit: number = HISTORY_LIMIT,
): Promise<AccountBilling> {
  const accounts = await sql<AccountRow>`
    SELECT credits, plan_id FROM accounts WHERE id = ${accountId} LIMIT 1
  `;
  const account = accounts[0] ?? { credits: 0, plan_id: null };

  const subscription = await loadSubscription(sql, accountId, null);

  const history = await sql<TransactionRow>`
    SELECT id, delta, reason, created_at
    FROM credit_transactions
    WHERE account_id = ${accountId}
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;

  return {
    credits: toInt(account.credits),
    planId: account.plan_id,
    subscription,
    transactions: history.map((row) => ({
      id: row.id,
      delta: toInt(row.delta),
      reason: String(row.reason ?? 'adjust'),
      createdAt: toIso(row.created_at) ?? '',
    })),
  };
}

// ── Бюджет тарифа на периоде ─────────────────────────────────────────────────

/**
 * Сколько дней считаем «периодом», когда подписки нет: скользящий месяц,
 * чтобы страница не показывала нули у клиента, который платит вручную.
 */
export const BUDGET_ROLLING_DAYS = 30;

/** Денежный бюджет тарифа глазами клиента. */
export interface AccountBudget {
  /** План, из которого бюджет: снимок подписки важнее, без подписки — `accounts.plan_id`. */
  readonly planId: string | null;
  readonly planName: string | null;
  /** Потолок периода, нормализованная строка долларов («49», «48.988»). */
  readonly budgetUsd: string;
  /** Сумма `llm_calls.client_cost_usd` с начала периода. */
  readonly spentUsd: string;
  /** `budgetUsd − spentUsd`, не ниже нуля: перерасход показан нулём остатка. */
  readonly remainingUsd: string;
  /** Бюджет исчерпан: потрачено не меньше потолка (нулевой потолок — не исчерпан). */
  readonly exhausted: boolean;
  /** `accounts.budget_policy`: куда уходит аккаунт при исчерпании. */
  readonly policy: BudgetPolicy;
  /** Конец периода подписки; `null` — подписки нет, отсчёт скользящий. */
  readonly periodEnd: string | null;
}

interface BudgetRow {
  readonly budget_usd: unknown;
  readonly spent_usd: unknown;
  readonly budget_policy: unknown;
  readonly plan_id: string | null;
  readonly plan_name: string | null;
  readonly current_period_end: unknown;
}

/**
 * Строка БД → бюджет для страницы.
 *
 * Денег тут три, и остатки считаем в микродолларах (см. `usdMicro`), иначе
 * `49 − 48.988` дало бы двоичный хвост в строке, которую показывает клиент.
 * «Исчерпан» отдельно от «остаток = 0»: у тарифа без денежного потолка остаток
 * тоже ноль, но исчерпывать ему нечего — режим при исчерпании не наступает.
 */
export function toAccountBudget(row: BudgetRow | undefined): AccountBudget {
  const budgetMicro = usdMicro(row?.budget_usd);
  const spentMicro = usdMicro(row?.spent_usd);
  const periodEnd = row === undefined ? '' : isoOf(row.current_period_end);

  return {
    planId: row?.plan_id ?? null,
    planName: row?.plan_name ?? null,
    budgetUsd: fromUsdMicro(budgetMicro),
    spentUsd: fromUsdMicro(spentMicro),
    remainingUsd: diffUsdMicro(row?.budget_usd, row?.spent_usd),
    exhausted: budgetMicro > 0 && spentMicro >= budgetMicro,
    policy: budgetPolicyOf(row?.budget_policy),
    periodEnd: periodEnd === '' ? null : periodEnd,
  };
}

/**
 * Бюджет аккаунта для блока «Бюджет тарифа».
 *
 * Запрос совпадает по правилу с админской сводкой (`loadAdminOverview`), чтобы
 * клиент и оператор видели одни и те же числа: потолок — снимок подписки
 * (`budget_snapshot`), иначе текущая тарифная сетка, иначе 0; потрачено — сумма
 * сохранённой клиентской цены с начала периода (`current_period_end − 1 месяц`),
 * а без действующей подписки за последние {@link BUDGET_ROLLING_DAYS} дней.
 * Подписку берём одну — самый свежий оплаченный период.
 */
export async function loadAccountBudget(
  sql: SqlExecutor,
  accountId: string,
): Promise<AccountBudget> {
  const rows = await sql<BudgetRow>`
    SELECT COALESCE(s.budget_snapshot, plan.budget_usd, 0) AS budget_usd,
           COALESCE((
             SELECT sum(l.client_cost_usd)
               FROM llm_calls l
              WHERE l.account_id = a.id
                AND l.created_at >= COALESCE(s.current_period_end - interval '1 month',
                                             now() - make_interval(days => ${BUDGET_ROLLING_DAYS}::int))
           ), 0) AS spent_usd,
           a.budget_policy,
           COALESCE(s.plan_id, a.plan_id) AS plan_id,
           plan.name AS plan_name,
           s.current_period_end
      FROM accounts a
      LEFT JOIN LATERAL (
        SELECT s0.plan_id, s0.budget_snapshot, s0.current_period_end
          FROM subscriptions s0
         WHERE s0.account_id = a.id
           AND s0.status IN ('active', 'past_due')
         ORDER BY s0.current_period_end DESC NULLS LAST, s0.created_at DESC
         LIMIT 1
      ) s ON true
      LEFT JOIN plans plan ON plan.id = COALESCE(s.plan_id, a.plan_id)
     WHERE a.id = ${accountId}
     LIMIT 1
  `;

  return toAccountBudget(rows[0]);
}

// ── Тело POST /api/billing/checkout ──────────────────────────────────────────

export type CheckoutBodyError = 'invalid_body' | 'plan_id';

export type CheckoutBodyParse =
  | { readonly ok: true; readonly planId: string }
  | { readonly ok: false; readonly code: CheckoutBodyError };

/** Тело `{ planId: string }`. Неверный формат — код, а не исключение. */
export function parseCheckoutBody(body: unknown): CheckoutBodyParse {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, code: 'invalid_body' };
  }

  const raw = (body as Record<string, unknown>).planId;
  if (typeof raw !== 'string') {
    return { ok: false, code: 'plan_id' };
  }

  const planId = raw.trim();
  if (!PLAN_ID_PATTERN.test(planId)) {
    return { ok: false, code: 'plan_id' };
  }
  return { ok: true, planId };
}

// ── Checkout ─────────────────────────────────────────────────────────────────

/**
 * Базовый адрес для success/cancel-редиректов оплаты.
 *
 * Берём хост запроса: под ngrok возврат должен вести на публичный адрес, а не
 * на `localhost` из контейнера. Если заголовков хоста нет — `APP_URL`, а без
 * него локальный адрес по умолчанию: checkout всё равно не откроется без
 * `STRIPE_SECRET_KEY`, а с ключом `APP_URL` задан.
 */
export function billingBaseUrl(request: {
  headers: { get(name: string): string | null };
}): string {
  const fromRequest = publicOrigin(request);
  if (fromRequest !== undefined) {
    return fromRequest;
  }

  const fromEnv = (process.env.APP_URL ?? '').trim();
  return fromEnv === '' ? 'http://localhost:3000' : fromEnv;
}

/** Команда на создание сессии оплаты. */
export interface CheckoutCommand {
  readonly accountId: string;
  readonly email: string | null;
  readonly planId: string;
  /** `APP_URL` — от него строятся success/cancel адреса. */
  readonly appUrl: string;
}

export type CheckoutFailure =
  | 'invalid_body'
  | 'plan_not_found'
  | 'plan_not_sellable'
  | 'not_configured'
  | 'provider_error';

/**
 * Код и HTTP-статус отказа.
 *
 * `503 billing_not_configured` — «сервер пока не умеет брать деньги» (в dev
 * ключей нет, и это честный ответ), а не «у клиента проблема с картой»:
 * 402 Payment Required для этого не подходит, он про способ оплаты.
 */
export const CHECKOUT_HTTP: Readonly<
  Record<CheckoutFailure, { readonly status: number; readonly code: string }>
> = {
  invalid_body: { status: 400, code: 'invalid_body' },
  plan_not_found: { status: 404, code: 'plan_not_found' },
  plan_not_sellable: { status: 400, code: 'plan_not_sellable' },
  not_configured: { status: 503, code: 'billing_not_configured' },
  provider_error: { status: 502, code: 'billing_provider_error' },
};

export type CheckoutOutcome =
  | { readonly kind: 'ok'; readonly url: string; readonly sessionId: string }
  | { readonly kind: CheckoutFailure; readonly message: string };

/**
 * Создать checkout-сессию для плана аккаунта.
 *
 * Порядок проверок — от самого дешёвого к дорогому: сначала конфигурация,
 * потом план в БД, только потом запрос к Stripe. Так при пустом ключе мы не
 * идём ни в сеть, ни в лишние запросы, а клиент получает понятный 503.
 *
 * Бесплатный план — не отказ «не нашёл», а отдельный код: оформлять через
 * платёжного провайдера нечего.
 */
export async function startCheckout(
  sql: SqlExecutor,
  provider: BillingProvider,
  command: CheckoutCommand,
): Promise<CheckoutOutcome> {
  if (!provider.checkoutReady) {
    return { kind: 'not_configured', message: 'STRIPE_SECRET_KEY не задан' };
  }

  const plan = await getBillingPlan(sql, command.planId);
  if (plan === null) {
    return { kind: 'plan_not_found', message: `План «${command.planId}» не найден` };
  }

  const cents = priceUsdToCents(plan.priceUsd);
  if (cents === null || cents === 0) {
    return { kind: 'plan_not_sellable', message: `План «${plan.name}» не оформляют через оплату` };
  }

  try {
    const session = await provider.createCheckoutSession({
      planId: plan.id,
      planName: plan.name,
      priceUsd: plan.priceUsd,
      accountId: command.accountId,
      email: command.email,
      appUrl: command.appUrl,
    });
    return { kind: 'ok', url: session.url, sessionId: session.sessionId };
  } catch (error) {
    if (isAppError(error)) {
      return { kind: 'provider_error', message: error.message };
    }
    return { kind: 'provider_error', message: 'Платёжный провайдер недоступен' };
  }
}

/** Цена для карточки: `$49`, а не `$49.00`; мусорная цена — пустая строка. */
export function usdLabel(priceUsd: string): string {
  const cents = priceUsdToCents(priceUsd);
  if (cents === null) {
    return '';
  }
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${String(dollars)}` : `$${dollars.toFixed(2)}`;
}

/** Бесплатный план: оформлять его через платёжного провайдера нечего. */
export function isFreePlanPrice(priceUsd: string): boolean {
  return priceUsdToCents(priceUsd) === 0;
}

/**
 * Дата для карточки в локали пользователя, время — строго в UTC: без
 * фиксированной зоны сервер (контейнер, UTC) и браузер (местная зона) рисуют
 * разное время и React ругается на гидратацию. Пояс помечаем в строке.
 * Пустое и битое — пустая строка, чтобы UI не показывал «Invalid Date».
 */
export function formatDateTime(iso: string | null, locale: 'en' | 'ru'): string {
  if (iso === null || iso === '') {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const text = new Intl.DateTimeFormat(locale === 'ru' ? 'ru-RU' : 'en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(date);
  return `${text} UTC`;
}

// ── Применение webhook-события ───────────────────────────────────────────────

/**
 * Журнал обработанных `event.id` на процесс.
 *
 * Повторная доставка того же события не должна начислять кредиты второй раз.
 * Это быстрый отказ без похода в базу; надёжность у неё память процесса,
 * поэтому ниже — второй и главный уровень: строка в `billing_transactions`
 * с `external_id = event.id`, которая переживает перезапуск. Третий уровень —
 * сверка `subscriptions.current_period_end` в `decideBillingAction`.
 */
export const billingEvents = createEventLedger();

export type ApplyEventResult =
  | { readonly kind: 'granted'; readonly delta: number; readonly balance: number }
  | { readonly kind: 'canceled' }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'ignored' }
  | { readonly kind: 'unresolved' };

/**
 * Найти аккаунт события: сначала `metadata.account_id`, которым мы сами
 * пометили checkout, затем подписка по `provider_ref`.
 *
 * Иначе webhook мог бы начислить кредиты любому аккаунту, подделав metadata:
 * начисляем только тот аккаунт, который либо существует, либо уже связан с
 * этой подпиской в нашей базе.
 */
async function resolveAccountId(
  sql: SqlExecutor,
  event: BillingWebhookEvent,
): Promise<string | null> {
  const fromMetadata = event.accountId;
  if (fromMetadata !== null && isUuid(fromMetadata)) {
    const rows = await sql<{ id: string }>`
      SELECT id FROM accounts WHERE id = ${fromMetadata} LIMIT 1
    `;
    const row = rows[0];
    if (row !== undefined) {
      return row.id;
    }
  }

  if (event.providerRef !== null) {
    const rows = await sql<{ account_id: string }>`
      SELECT account_id FROM subscriptions
      WHERE provider = ${BILLING_PROVIDER} AND provider_ref = ${event.providerRef}
      LIMIT 1
    `;
    const row = rows[0];
    if (row !== undefined) {
      return row.account_id;
    }
  }

  return null;
}

/** Пометить подписку отменённой; без `provider_ref` — все подписки аккаунта. */
async function markCanceled(
  sql: SqlExecutor,
  accountId: string,
  providerRef: string | null,
): Promise<void> {
  if (providerRef !== null) {
    await sql`
      UPDATE subscriptions
      SET status = 'canceled', updated_at = NOW()
      WHERE provider = ${BILLING_PROVIDER}
        AND provider_ref = ${providerRef}
        AND account_id = ${accountId}
    `;
    return;
  }

  await sql`
    UPDATE subscriptions
    SET status = 'canceled', updated_at = NOW()
    WHERE provider = ${BILLING_PROVIDER}
      AND account_id = ${accountId}
      AND status <> 'canceled'
  `;
}

/**
 * Записать подписку: вставку по `provider_ref` и обновление тех полей, по
 * которым провайдер что-то сообщил (`COALESCE` — иначе `null` стёр бы известные
 * значения). `credits_snapshot` — сколько кредитов дал тариф на этом периоде:
 * смена тарифной сетки не должна переписывать историю.
 */
async function upsertSubscription(
  sql: SqlExecutor,
  input: {
    readonly accountId: string;
    readonly providerRef: string;
    readonly planId: string | null;
    readonly status: SubscriptionStatus;
    readonly currentPeriodEnd: string | null;
    readonly creditsSnapshot: number;
  },
): Promise<void> {
  await sql`
    INSERT INTO subscriptions
      (account_id, provider, provider_ref, plan_id, status, current_period_end, credits_snapshot)
    VALUES
      (${input.accountId}, ${BILLING_PROVIDER}, ${input.providerRef}, ${input.planId},
       ${input.status}, ${input.currentPeriodEnd}, ${input.creditsSnapshot})
    ON CONFLICT (provider_ref) DO UPDATE SET
      account_id = EXCLUDED.account_id,
      plan_id = COALESCE(EXCLUDED.plan_id, subscriptions.plan_id),
      status = EXCLUDED.status,
      current_period_end = COALESCE(EXCLUDED.current_period_end, subscriptions.current_period_end),
      credits_snapshot = COALESCE(EXCLUDED.credits_snapshot, subscriptions.credits_snapshot),
      updated_at = NOW()
  `;
}

/**
 * Короткий слепок строки `billing_transactions`: достаточно id и статуса,
 * чтобы решить, можно ли брать событие в работу и что обновлять.
 */
export interface TransactionStamp {
  readonly id: string;
  readonly status: BillingTransactionStatus;
}

interface TransactionStampRow {
  readonly id: string;
  readonly status: unknown;
}

/**
 * Найти строку книги по `id` события и заблокировать её.
 *
 * Блокировка нужна, чтобы две параллельные доставки (или подтверждение в
 * админке и ретрай провайдера) не решили обе «я первая» и не начислили дважды.
 */
async function lockTransactionByExternalId(
  sql: SqlExecutor,
  externalId: string,
): Promise<TransactionStamp | null> {
  const rows = await sql<TransactionStampRow>`
    SELECT id, status FROM billing_transactions
    WHERE external_id = ${externalId}
    FOR UPDATE
  `;
  const row = rows[0];
  return row === undefined ? null : { id: row.id, status: toBillingTxStatus(row.status) };
}

/** Что-known о событии — то, что кладём в книгу транзакций. */
interface WebhookRecord {
  readonly accountId: string | null;
  readonly planId: string | null;
  readonly status: 'pending' | 'duplicate' | 'completed';
  readonly credits: number | null;
  readonly periodEnd: string | null;
}

/**
 * Записать событие в книгу транзакций (`source = 'webhook'`).
 *
 * Если строка уже была — событие вернулось после того, как его не сумели
 * привязать к аккаунту, — мы обновляем её, а не заводим вторую: `external_id`
 * один на все доставки. `COALESCE` сохраняет то, что уже известно (например
 * кредиты, проставленные оператором), и дописывает новое.
 *
 * Новая строка вставляется с `ON CONFLICT (external_id) DO NOTHING`: параллельная
 * доставка из другого процесса не должна ронять нашу транзакцию — она проиграет
 * первому и увидит готовую строку на следующем входе.
 */
async function recordWebhookEvent(
  sql: SqlExecutor,
  prior: TransactionStamp | null,
  event: BillingWebhookEvent,
  record: WebhookRecord,
): Promise<void> {
  const completed = record.status === 'completed';

  if (prior !== null) {
    await sql`
      UPDATE billing_transactions
         SET account_id = COALESCE(${record.accountId}, account_id),
             plan_id = COALESCE(${record.planId}, plan_id),
             credits = COALESCE(${record.credits}, credits),
             period_end = COALESCE(${record.periodEnd}, period_end),
             provider_ref = COALESCE(${event.providerRef}, provider_ref),
             status = ${record.status},
             completed_at = CASE WHEN ${completed} THEN NOW() ELSE completed_at END,
             updated_at = NOW()
       WHERE id = ${prior.id}
    `;
    return;
  }

  await sql`
    INSERT INTO billing_transactions
      (account_id, kind, plan_id, credits, period_end, external_id, provider_ref, status, source)
    VALUES
      (${record.accountId}, 'plan', ${record.planId}, ${record.credits}, ${record.periodEnd},
       ${event.eventId}, ${event.providerRef}, ${record.status}, 'webhook')
    ON CONFLICT (external_id) DO NOTHING
  `;
}

/**
 * Применить событие провайдера к базе.
 *
 * Подписку отменяем без возврата кредитов: списанное за период уже потрачено
 * на генерации, а возвраты — отдельная операция админки (`/api/admin/credits`).
 *
 * Всё в одной транзакции: либо подписка обновлена и кредиты начислены вместе
 * со строкой журнала, либо ничего — иначе повтор webhook удвоит баланс.
 *
 * Каждое привязанное к деньгам событие оставляет строку в
 * `billing_transactions` (`external_id = event.id`, `source = 'webhook'`):
 * начислили — `completed`, уже было — `duplicate`, не поняли, чьё это —
 * `pending`, чтобы админ разобрался. До появления книги такие «непонятные»
 * события жили только в памяти процесса и пропадали при перезапуске.
 */
export async function applyBillingEvent(
  sql: SqlExecutor,
  event: BillingWebhookEvent,
): Promise<ApplyEventResult> {
  if (event.kind === 'ignored') {
    return { kind: 'ignored' };
  }

  return sql.begin(async (tx) => {
    // Сначала сериализуемся по external_id: транзакционный advisory lock держится
    // до коммита/отката и отпускается сам. lockTransactionByExternalId блокирует
    // строку книги `FOR UPDATE`, но когда строки ещё нет (первая доставка),
    // блокировать нечего — две параллельные транзакции обе увидели бы «строки
    // нет», обе начислили кредиты, а INSERT ... ON CONFLICT DO NOTHING только
    // спрятал вторую строку, оставив двойное начисление. Advisory lock закрывает
    // этот интервал: вторая транзакция подождёт первую и уже увидит готовую
    // строку. hashtextextended — bigint: для int4 hashtext коллизии между
    // разными event.id вероятнее (32 бит), и чужие события могли бы мешать друг
    // другу, а не сериализоваться по своему external_id.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${event.eventId}, ${0}))`;

    const prior = await lockTransactionByExternalId(tx, event.eventId);
    if (prior !== null && prior.status !== 'pending') {
      return { kind: 'duplicate' } as const;
    }

    const accountId = await resolveAccountId(tx, event);
    const existing =
      accountId === null ? null : await loadSubscription(tx, accountId, event.providerRef);
    const action = decideBillingAction(event, existing);

    // Grant без provider_ref нечем связать с повторной доставкой — начислять
    // опасно; аккаунта нет — начислять некому. Правило здесь одно на всё решение
    // (и его же пересказывают проверки ниже, чтобы типы сошлись).
    const resolved =
      accountId !== null && (action.kind !== 'grant' || event.providerRef !== null);

    const disposition = decideWebhookTransaction({
      // Подпись проверена провайдером: на битой он бросает ошибку до вызова нас.
      signatureValid: true,
      resolved,
      action,
    });

    if (!disposition.record) {
      return { kind: 'ignored' } as const;
    }

    const planId = event.planId ?? existing?.planId ?? null;
    const plan =
      action.kind === 'grant' && planId !== null ? await getBillingPlan(tx, planId) : null;
    const delta = plan?.creditsPerPeriod ?? 0;

    await recordWebhookEvent(tx, prior, event, {
      accountId,
      planId,
      status: disposition.status,
      credits: action.kind === 'grant' && delta > 0 ? delta : null,
      periodEnd: event.currentPeriodEnd,
    });

    if (accountId === null) {
      return { kind: 'unresolved' } as const;
    }
    if (disposition.status === 'duplicate') {
      return { kind: 'duplicate' } as const;
    }
    if (action.kind === 'cancel') {
      await markCanceled(tx, accountId, event.providerRef);
      return { kind: 'canceled' } as const;
    }
    if (event.providerRef === null) {
      return { kind: 'unresolved' } as const;
    }

    const locked = await tx<{ credits: unknown }>`
      SELECT credits FROM accounts WHERE id = ${accountId} FOR UPDATE
    `;
    const balance = toInt(locked[0]?.credits) + delta;

    await upsertSubscription(tx, {
      accountId,
      providerRef: event.providerRef,
      planId,
      status: action.kind === 'grant' ? action.status : 'active',
      currentPeriodEnd:
        action.kind === 'grant' ? action.currentPeriodEnd : event.currentPeriodEnd,
      creditsSnapshot: delta,
    });

    if (delta !== 0) {
      await tx`
        UPDATE accounts
        SET credits = credits + ${delta},
            plan_id = COALESCE(${planId}, plan_id),
            updated_at = NOW()
        WHERE id = ${accountId}
      `;
      await tx`
        INSERT INTO credit_transactions (account_id, delta, reason)
        VALUES (${accountId}, ${delta}, 'grant')
      `;
    }

    return { kind: 'granted', delta, balance } as const;
  });
}
