/**
 * Данные админки: `/admin`, `GET /api/admin/overview`, `POST /api/admin/credits`,
 * `POST /api/admin/budget-policy`, `PATCH /api/admin/plans/:id`,
 * `POST/PATCH /api/admin/licenses`, `POST /api/admin/transactions` (+ confirm/reject).
 *
 * Разделение такое: чистые функции (разбор тела, приведение строк БД, суммы,
 * форматирование) проверяются юнит-тестами без базы и без HTTP, а
 * `loadAdminOverview` и функции применения — тонкие обёртки над SQL: их
 * проверяет прогон curl. Применение новых команд написано поверх `SqlExecutor`
 * (тот же слой, что у `lib/billing`), поэтому тесты могут подменить базу
 * заглушкой и увидеть текст запросов.
 *
 * Денежный бюджет периода: `COALESCE(subscriptions.budget_snapshot,
 * plans.budget_usd, 0)` — снимок на периоде важнее текущей тарифной сетки;
 * потраченным считается сумма сохранённой клиентской цены
 * (`llm_calls.client_cost_usd`) с начала периода
 * (`current_period_end − 1 месяц`, а без подписки — последние 30 дней).
 *
 * `drizzle-orm` в web не завязан: запросы идут через `db.$client` (сырой SQL
 * postgres.js), как в остальных роутах.
 */

import { randomUUID } from 'node:crypto';

import {
  BUDGET_POLICIES,
  DEFAULT_BUDGET_POLICY,
  decideConfirm,
  decideReject,
  isBillingTransactionKind,
  priceUsdToCents,
  type BillingTransactionKind,
  type BillingTransactionSource,
  type BillingTransactionStatus,
  type BudgetPolicy,
} from '@seoart/shared';

import type { Db } from '@seoart/db';

import type { SqlExecutor } from './billing';

/** Основания движения кредитов — значения enum `credit_reason`. */
export const CREDIT_REASONS = ['grant', 'spend', 'refund', 'adjust'] as const;

export type CreditReasonKey = (typeof CREDIT_REASONS)[number];

/**
 * Потолок одной ручной операции. Опечатка в форме («1000000 вместо 100») не
 * должна накручивать аккаунту миллион кредитов: столько не выдаёт ни один
 * тариф, значит это ошибка ввода.
 */
export const CREDIT_DELTA_LIMIT = 100_000;

/** Сколько последних строк журнала кредитов и вызовов LLM отдаём на страницу. */
export const RECENT_LIMIT = 12;

/** Сколько аккаунтов показывает таблица: выше — только поиском, не в MVP. */
export const ACCOUNTS_LIMIT = 200;

/** Сколько аккаунтов отдаёт поиск по почте: десять — это читается без скролла. */
export const ACCOUNT_SEARCH_LIMIT = 10;

/** scale(12,6) у `llm_calls.cost_usd`: в долларе храним шесть знаков. */
const USD_SCALE = 1_000_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Формат uuid: им проверяют `accountId` из тела запроса. */
export function isUuid(raw: unknown): raw is string {
  return typeof raw === 'string' && UUID_RE.test(raw);
}

/** Основание из тела — одно из четырёх известных? Иначе это мусорный текст. */
export function isCreditReason(raw: unknown): raw is CreditReasonKey {
  return typeof raw === 'string' && (CREDIT_REASONS as readonly string[]).includes(raw);
}

/** Политика бюджета из тела запроса — одно из значений enum `budget_policy`? */
export function isBudgetPolicy(raw: unknown): raw is BudgetPolicy {
  return typeof raw === 'string' && (BUDGET_POLICIES as readonly string[]).includes(raw);
}

/**
 * Политика из строки БД: незнакомое значение (миграция enum опередила код)
 * показываем политикой по умолчанию `free`, а не роняем страницу.
 */
export function budgetPolicyOf(raw: unknown): BudgetPolicy {
  return isBudgetPolicy(raw) ? raw : DEFAULT_BUDGET_POLICY;
}

/**
 * Целое из значения postgres.js (число, строка «5», `null`). Мусор — 0.
 * Знак сохраняем: `delta` бывает отрицательным.
 */
export function toInt(raw: unknown): number {
  const parsed =
    typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.trunc(parsed);
}

/** Тот же `toInt`, но отрицательное читается как 0: счётчики не бывают < 0. */
export function toCount(raw: unknown): number {
  return Math.max(0, toInt(raw));
}

/**
 * Долларов из значения numeric → целое число микроцентов (1e-6 USD).
 *
 * Считаем в целых, потому что float на `0.1 + 0.2` даёт хвост
 * `0.30000000000000004`, а себестоимость складываем по десяткам строк.
 * Мусор, `null` и отрицательное — 0: себестоимость не бывает отрицательной.
 */
export function usdMicro(raw: unknown): number {
  const parsed =
    typeof raw === 'number' ? raw : Number.parseFloat(String(raw ?? '').trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
  }
  return Math.round(parsed * USD_SCALE);
}

/** Обратный ход: микроценты → строка долларов без хвостовых нулей. */
export function fromUsdMicro(micro: unknown): string {
  const total = toCount(micro);
  const whole = Math.floor(total / USD_SCALE);
  const fraction = String(total % USD_SCALE)
    .padStart(6, '0')
    .replace(/0+$/u, '');
  return fraction === '' ? String(whole) : `${whole}.${fraction}`;
}

/** Сумма себестоимости по строкам numeric: точное сложение, результат — строка. */
export function sumUsd(values: readonly unknown[]): string {
  return fromUsdMicro(values.reduce<number>((total, value) => total + usdMicro(value), 0));
}

/** Себестоимость для таблицы: `$1.234567`, максимум 6 знаков, мусор → `$0`. */
export function formatCost(raw: unknown): string {
  return `$${fromUsdMicro(usdMicro(raw))}`;
}

/**
 * Разница двух денег в микродолларах, не ниже нуля: маржа и остаток бюджета
 * отрицательными не бывают, а мусор и перерасход не должны рисовать «минус»
 * (перерасход виден по нулевому остатку — как и решает `remainingBudgetUsd`
 * в `@seoart/shared`).
 */
export function diffUsdMicro(minuend: unknown, subtrahend: unknown): string {
  return fromUsdMicro(Math.max(0, usdMicro(minuend) - usdMicro(subtrahend)));
}

/**
 * Момент времени → ISO-строка. postgres.js отдаёт `Date`, из JSON приходит
 * строка; пустое и битое — пустая строка, а не `Invalid Date`.
 */
export function isoOf(raw: unknown): string {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? '' : raw.toISOString();
  }
  if (typeof raw === 'string' && raw !== '') {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
  }
  return '';
}

/**
 * Сдвиг кредита со знаком: «+10», «−3».
 *
 * Минус берём «длинным» (U+2212), а не дефисом: в таблице числа с дефисом
 * читаются как тире, а знак минус — как вычитание.
 */
export function formatDelta(delta: number): string {
  const value = toInt(delta);
  if (value > 0) {
    return `+${value}`;
  }
  if (value < 0) {
    return `−${Math.abs(value)}`;
  }
  return '0';
}

/** Момент для таблиц: «2026-11-24 15:04» (UTC); пустое и битое — «—». */
export function formatMoment(raw: unknown): string {
  const iso = isoOf(raw);
  if (iso === '') {
    return '—';
  }
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

/** Машинные коды отказа админки; тексты — `AdminCopy.errors`. */
export type AdminErrorCode =
  | 'body'
  | 'accountId'
  | 'delta'
  | 'reason'
  | 'unauthorized'
  | 'forbidden'
  | 'notFound'
  | 'insufficient'
  | 'network';

/**
 * Разбор тела POST: значение или код ошибки.
 *
 * `field` — имя поля, на котором разбор споткнулся (для новых команд админки):
 * по HTTP это всё та же 400, но оператору и интерфейсу проще чинить конкретное
 * поле, чем гадать, что в теле не так.
 */
export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AdminErrorCode; readonly field?: string };

/** Команда ручной выдачи/списания кредита. */
export interface CreditsCommand {
  readonly accountId: string;
  readonly delta: number;
  readonly reason: CreditReasonKey;
}

/**
 * Целое `delta` из числа или строки («-5»).
 *
 * Дробь, `NaN`, `Infinity`, булево, пустая строка и ноль — отказ: ноль дал бы
 * пустую запись в журнале, а дробь кредит не описывает (кредит — это статья).
 */
function parseDelta(raw: unknown): number | null {
  if (typeof raw === 'boolean' || raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'number') {
    return Number.isInteger(raw) ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const text = raw.trim();
  if (text === '' || !/^[+-]?\d+$/u.test(text)) {
    return null;
  }
  const parsed = Number.parseInt(text, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Разбор тела `POST /api/admin/credits`: `{accountId, delta, reason}`.
 *
 * Порядок проверок — от общего к частному: сначала «это вообще объект», потом
 * аккаунт, дельта, основание. Возвращаем первый код: человеку проще чинить
 * одну ошибку за раз. Неизвестные поля игнорируем — их присылает браузер из
 * формы, ругаться из-за них незачем.
 */
export function parseCreditsCommand(body: unknown): ParseResult<CreditsCommand> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'body' };
  }

  const fields = body as Record<string, unknown>;

  if (!isUuid(fields['accountId'])) {
    return { ok: false, error: 'accountId' };
  }

  const delta = parseDelta(fields['delta']);
  if (delta === null || delta === 0) {
    return { ok: false, error: 'delta' };
  }
  if (Math.abs(delta) > CREDIT_DELTA_LIMIT) {
    return { ok: false, error: 'delta' };
  }

  const reason = fields['reason'];
  if (!isCreditReason(reason)) {
    return { ok: false, error: 'reason' };
  }

  return { ok: true, value: { accountId: fields['accountId'], delta, reason } };
}

/** Команда смены политики бюджета аккаунта. */
export interface BudgetPolicyCommand {
  readonly accountId: string;
  readonly policy: BudgetPolicy;
}

/**
 * Разбор тела `POST /api/admin/budget-policy`: `{accountId, policy}`.
 *
 * Неизвестное значение `policy` отвечает кодом `body`, а не новым кодом:
 * словарь `admin-copy` выведен из `AdminErrorCode` (`Record<AdminErrorCode,
 * string>`), и новый код требовал бы правки текстов админки; по HTTP это всё
 * равно 400 — тело не разобрано. Порядок проверок, как в кредитах: объект →
 * аккаунт → политика; неизвестные поля игнорируем.
 */
export function parseBudgetPolicyCommand(body: unknown): ParseResult<BudgetPolicyCommand> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'body' };
  }

  const fields = body as Record<string, unknown>;

  if (!isUuid(fields['accountId'])) {
    return { ok: false, error: 'accountId' };
  }

  const policy = fields['policy'];
  if (!isBudgetPolicy(policy)) {
    return { ok: false, error: 'body' };
  }

  return { ok: true, value: { accountId: fields['accountId'], policy } };
}

/** Строка `accounts` со счётчиками глазами SQL (числа приходят строками). */
export interface AccountRow {
  readonly id: string;
  readonly name: string;
  /**
   * Почта владельца: `users.email` самого раннего пользователя аккаунта.
   * `null` — у аккаунта нет ни одного пользователя (заведён скриптом), тогда
   * `toAccountView` подставляет имя.
   */
  readonly email: unknown;
  readonly credits: unknown;
  readonly projects: unknown;
  readonly articles: unknown;
  readonly llm_calls: unknown;
  readonly cost_usd: unknown;
  /** Сумма сохранённой клиентской цены (`llm_calls.client_cost_usd`). */
  readonly client_cost_usd: unknown;
  /** Бюджет периода: `COALESCE(budget_snapshot, plans.budget_usd, 0)`. */
  readonly budget_usd: unknown;
  /** Потрачено клиентских долларов с начала периода. */
  readonly budget_spent_usd: unknown;
  /** `accounts.budget_policy`: `free` | `pause`. */
  readonly budget_policy: unknown;
}

/** Аккаунт в карточке и в поиске админки. */
export interface AccountView {
  readonly id: string;
  readonly name: string;
  /**
   * Почта владельца — то, чем аккаунт различается вживую (`gmail.com` у нас
   * несколько). У аккаунта без пользователя совпадает с `name`.
   */
  readonly email: string;
  readonly credits: number;
  readonly projects: number;
  readonly articles: number;
  readonly llmCalls: number;
  /** Суммарная себестоимость вызовов LLM, строка numeric («1.234567»). */
  readonly costUsd: string;
  /** Суммарная цена для клиента (сумма `client_cost_usd`), строка numeric. */
  readonly clientCostUsd: string;
  /** Маржа: `clientCostUsd − costUsd`, не ниже нуля. */
  readonly marginUsd: string;
  /** Бюджет периода: снимок подписки или бюджет тарифа, «0» без подписки. */
  readonly budgetUsd: string;
  /** Потрачено клиентских долларов в текущем периоде. */
  readonly budgetSpentUsd: string;
  /** Остаток бюджета: `budgetUsd − budgetSpentUsd`, не ниже нуля. */
  readonly budgetRemainingUsd: string;
  /** Политика при исчерпании бюджета. */
  readonly budgetPolicy: BudgetPolicy;
}

/** Строка `llm_calls` вместе с аккаунтом. */
export interface LlmCallRow {
  readonly id: string;
  /** `llm_calls.account_id` — по нему список фильтруется под выбранный аккаунт. */
  readonly account_id: string;
  readonly account_name: string;
  readonly step: string | null;
  readonly model: string | null;
  readonly prompt_tokens: unknown;
  readonly completion_tokens: unknown;
  readonly cost_usd: unknown;
  /** Сохранённая цена для клиента этого вызова. */
  readonly client_cost_usd: unknown;
  /** Наценка в процентах, с которой она посчитана (0 — строка до наценки). */
  readonly markup_percent: unknown;
  readonly created_at: unknown;
}

/** Вызов LLM в списке «последние». */
export interface LlmCallView {
  readonly id: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly step: string | null;
  readonly model: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costUsd: string;
  /** Цена для клиента (сохранённая колонка), строка numeric. */
  readonly clientCostUsd: string;
  /** Наценка, процентов: по ней видно, чем считалась клиентская цена. */
  readonly markupPercent: number;
  readonly createdAt: string;
}

/** Строка `credit_transactions` вместе с аккаунтом. */
export interface CreditTxRow {
  readonly id: string;
  /** `credit_transactions.account_id` — фильтр журнала по выбранному аккаунту. */
  readonly account_id: string;
  readonly account_name: string;
  readonly delta: unknown;
  readonly reason: unknown;
  readonly created_at: unknown;
}

/** Движение кредита в журнале. */
export interface CreditTxView {
  readonly id: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly delta: number;
  readonly reason: CreditReasonKey;
  readonly createdAt: string;
}

/** Итоги по показанной таблице аккаунтов. */
export interface AdminTotals {
  readonly accounts: number;
  readonly credits: number;
  readonly projects: number;
  readonly articles: number;
  readonly llmCalls: number;
  readonly costUsd: string;
  /** Суммарная цена для клиента по показанным аккаунтам. */
  readonly clientCostUsd: string;
  /** Суммарная маржа: `clientCostUsd − costUsd`, не ниже нуля. */
  readonly marginUsd: string;
}

/** Сводка для страницы и ответа API. */
export interface AdminOverview {
  readonly accounts: readonly AccountView[];
  readonly totals: AdminTotals;
  readonly llmCalls: readonly LlmCallView[];
  readonly creditTransactions: readonly CreditTxView[];
}

/**
 * Почта для поиска и карточки: `users.email` или имя аккаунта, если
 * пользователя нет (строку завели сидом или скриптом). Пустая строка в почте
 * — то же самое, что `null`: показывать нечего, берём имя.
 */
function emailOf(raw: unknown, fallback: string): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  return text === '' ? fallback : text;
}

/** Строка БД → строка таблицы: числа из строк, себестоимость — нормализованная строка. */
export function toAccountView(row: AccountRow): AccountView {
  return {
    id: row.id,
    name: row.name,
    email: emailOf(row.email, row.name),
    credits: toInt(row.credits),
    projects: toCount(row.projects),
    articles: toCount(row.articles),
    llmCalls: toCount(row.llm_calls),
    costUsd: fromUsdMicro(usdMicro(row.cost_usd)),
    clientCostUsd: fromUsdMicro(usdMicro(row.client_cost_usd)),
    marginUsd: diffUsdMicro(row.client_cost_usd, row.cost_usd),
    budgetUsd: fromUsdMicro(usdMicro(row.budget_usd)),
    budgetSpentUsd: fromUsdMicro(usdMicro(row.budget_spent_usd)),
    budgetRemainingUsd: diffUsdMicro(row.budget_usd, row.budget_spent_usd),
    budgetPolicy: budgetPolicyOf(row.budget_policy),
  };
}

/** Строка `llm_calls` → объект списка: `null` шага остаётся `null`, модель — строка. */
export function toLlmCallView(row: LlmCallRow): LlmCallView {
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: row.account_name,
    step: row.step,
    model: row.model ?? '',
    promptTokens: toCount(row.prompt_tokens),
    completionTokens: toCount(row.completion_tokens),
    costUsd: fromUsdMicro(usdMicro(row.cost_usd)),
    clientCostUsd: fromUsdMicro(usdMicro(row.client_cost_usd)),
    markupPercent: toCount(row.markup_percent),
    createdAt: isoOf(row.created_at),
  };
}

/**
 * Строка журнала → объект списка.
 *
 * Основание из БД обязано быть одним из четырёх; незнакомое (миграция
 * добавила значение раньше, чем мы его знаем) показываем как `adjust` —
 * нейтральное «ручная правка», а не падение страницы.
 */
export function toCreditTxView(row: CreditTxRow): CreditTxView {
  return {
    id: row.id,
    accountId: row.account_id,
    accountName: row.account_name,
    delta: toInt(row.delta),
    reason: isCreditReason(row.reason) ? row.reason : 'adjust',
    createdAt: isoOf(row.created_at),
  };
}

/** Итоги по аккаунтам: сколько денег и работы у каждого, себестоимость — суммой. */
export function totalsOf(accounts: readonly AccountView[]): AdminTotals {
  const costUsd = sumUsd(accounts.map((account) => account.costUsd));
  const clientCostUsd = sumUsd(accounts.map((account) => account.clientCostUsd));
  return {
    accounts: accounts.length,
    credits: accounts.reduce((total, account) => total + account.credits, 0),
    projects: accounts.reduce((total, account) => total + account.projects, 0),
    articles: accounts.reduce((total, account) => total + account.articles, 0),
    llmCalls: accounts.reduce((total, account) => total + account.llmCalls, 0),
    costUsd,
    clientCostUsd,
    marginUsd: diffUsdMicro(clientCostUsd, costUsd),
  };
}

/** Списание, которое уведёт баланс в минус? Граница (в ноль) разрешена. */
export function goesNegative(balance: unknown, delta: number): boolean {
  return toInt(balance) + delta < 0;
}

/**
 * Поиск аккаунтов по почте: подстрока без регистра, не больше `limit` штук.
 *
 * Пустой запрос — пустой ответ: страница без выбранного аккаунта остаётся
 * пустой, и список вариантов появляется только после ввода. Ищем только по
 * `email`, потому что у аккаунта без пользователя в `email` лежит имя
 * (`emailOf`), и по нему аккаунт находится тем же вводом. Порядок входящего
 * списка сохраняется: он «свежие раньше».
 */
export function filterAccountsByEmail(
  accounts: readonly AccountView[],
  query: string,
  limit: number = ACCOUNT_SEARCH_LIMIT,
): AccountView[] {
  const size = toCount(limit);
  const needle = query.trim().toLowerCase();
  if (size === 0 || needle === '') {
    return [];
  }

  const found: AccountView[] = [];
  for (const account of accounts) {
    if (found.length >= size) {
      break;
    }
    if (account.email.toLowerCase().includes(needle)) {
      found.push(account);
    }
  }
  return found;
}

/**
 * Сводка оператора: аккаунты со счётчиками, себестоимость, клиентская цена,
 * бюджет и последние строки двух журналов.
 *
 * `articles` жёстко привязан к `projects` (своего `account_id` у статьи нет),
 * поэтому статьи считаются через join. Счётчики — подзапросы: один обход
 * `accounts`, а не четыре склейки с GROUP BY.
 *
 * Бюджет периода: снимок `budget_snapshot` важнее текущей тарифной сетки
 * (изменив бюджет Growth, уже оплаченный период не трогаем), поэтому
 * `COALESCE(s.budget_snapshot, plan.budget_usd, 0)`. Подписка берётся одна —
 * действующая (`active` или `past_due`), самый свежий период; у аккаунта без
 * подписки план берётся из `accounts.plan_id`, а отсчёт «потрачено» идёт от
 * `now() − 30 дней` (периода нет — считаем скользящий месяц).
 *
 * Почта берётся отдельным `LEFT JOIN LATERAL ... LIMIT 1`: `accounts.name` —
 * это домен, и три `gmail.com` им не различить, а искать аккаунт в админке
 * принято по почте. Берём самого раннего пользователя: он заводил аккаунт, и
 * второй вход (учётка коллеги) не должен менять подпись аккаунта от загрузки к
 * загрузке.
 */
export async function loadAdminOverview(db: Db): Promise<AdminOverview> {
  const accountRows: AccountRow[] = await db.$client`
    SELECT a.id,
           a.name,
           u.email,
           a.credits,
           (SELECT count(*)::int FROM projects p WHERE p.account_id = a.id) AS projects,
           (SELECT count(*)::int
              FROM articles ar
              JOIN projects p2 ON p2.id = ar.project_id
             WHERE p2.account_id = a.id) AS articles,
           (SELECT count(*)::int FROM llm_calls l WHERE l.account_id = a.id) AS llm_calls,
           COALESCE((SELECT sum(l2.cost_usd) FROM llm_calls l2 WHERE l2.account_id = a.id), 0)
             AS cost_usd,
           COALESCE((SELECT sum(l3.client_cost_usd) FROM llm_calls l3 WHERE l3.account_id = a.id), 0)
             AS client_cost_usd,
           COALESCE(s.budget_snapshot, plan.budget_usd, 0) AS budget_usd,
           COALESCE((
             SELECT sum(l4.client_cost_usd)
               FROM llm_calls l4
              WHERE l4.account_id = a.id
                AND l4.created_at >= COALESCE(s.current_period_end - interval '1 month',
                                              now() - interval '30 days')
           ), 0) AS budget_spent_usd,
           a.budget_policy
      FROM accounts a
      LEFT JOIN LATERAL (
        SELECT s0.plan_id, s0.budget_snapshot, s0.current_period_end
          FROM subscriptions s0
         WHERE s0.account_id = a.id
           AND s0.status IN ('active', 'past_due')
         ORDER BY s0.current_period_end DESC NULLS LAST, s0.created_at DESC
         LIMIT 1
      ) s ON true
      LEFT JOIN LATERAL (
        SELECT u0.email
          FROM users u0
         WHERE u0.account_id = a.id
         ORDER BY u0.created_at ASC NULLS LAST, u0.email
         LIMIT 1
      ) u ON true
      LEFT JOIN plans plan ON plan.id = COALESCE(s.plan_id, a.plan_id)
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ${ACCOUNTS_LIMIT}
  `;

  const callRows: LlmCallRow[] = await db.$client`
    SELECT l.id,
           l.account_id,
           a.name AS account_name,
           l.step,
           l.model,
           l.prompt_tokens,
           l.completion_tokens,
           l.cost_usd,
           l.client_cost_usd,
           l.markup_percent,
           l.created_at
      FROM llm_calls l
      JOIN accounts a ON a.id = l.account_id
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT ${RECENT_LIMIT}
  `;

  const txRows: CreditTxRow[] = await db.$client`
    SELECT t.id,
           t.account_id,
           a.name AS account_name,
           t.delta,
           t.reason,
           t.created_at
      FROM credit_transactions t
      JOIN accounts a ON a.id = t.account_id
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT ${RECENT_LIMIT}
  `;

  const accounts = accountRows.map(toAccountView);

  return {
    accounts,
    totals: totalsOf(accounts),
    llmCalls: callRows.map(toLlmCallView),
    creditTransactions: txRows.map(toCreditTxView),
  };
}

/** Результат ручной операции: применено, аккаунта нет или баланс уйдёт в минус. */
export type ApplyCreditsResult =
  | { readonly kind: 'applied'; readonly transaction: CreditTxView; readonly balance: number }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'insufficient'; readonly balance: number };

/**
 * Выдача или списание кредитов: `UPDATE accounts` и запись в журнал — в одной
 * транзакции, чтобы сальдо и история не разъехались.
 *
 * Счёт блокируется (`FOR UPDATE`) до чтения баланса: две параллельные выдачи
 * не должны прочитать одно и то же сальдо и записать два «последних» числа.
 * Отказ возвращаем значением, а не исключением: к этому моменту в транзакции
 * ещё нет ни одной записи, откатывать нечего.
 */
export async function applyCreditAdjustment(
  db: Db,
  command: CreditsCommand,
): Promise<ApplyCreditsResult> {
  return db.$client.begin(async (tx) => {
    const locked: Array<{ credits: unknown }> = await tx`
      SELECT credits FROM accounts WHERE id = ${command.accountId} FOR UPDATE
    `;
    const account = locked[0];
    if (account === undefined) {
      return { kind: 'notFound' } as const;
    }

    const balance = toInt(account.credits);
    if (goesNegative(balance, command.delta)) {
      return { kind: 'insufficient', balance } as const;
    }

    const inserted: Array<{
      id: string;
      account_id: string;
      delta: unknown;
      reason: unknown;
      created_at: unknown;
    }> = await tx`
      INSERT INTO credit_transactions (account_id, delta, reason)
      VALUES (${command.accountId}, ${command.delta}, ${command.reason})
      RETURNING id, account_id, delta, reason, created_at
    `;
    await tx`
      UPDATE accounts
      SET credits = credits + ${command.delta}, updated_at = NOW()
      WHERE id = ${command.accountId}
    `;

    const row = inserted[0];
    if (row === undefined) {
      return { kind: 'notFound' } as const;
    }

    // Имя аккаунта — из уже заблокированной строки: журнал показываем читаемо.
    const names: Array<{ name: string }> = await tx`
      SELECT name FROM accounts WHERE id = ${command.accountId}
    `;

    return {
      kind: 'applied',
      transaction: toCreditTxView({
        ...row,
        account_name: names[0]?.name ?? '',
      }),
      balance: balance + command.delta,
    } as const;
  });
}

/** Результат смены политики бюджета: применено или аккаунта нет. */
export type SetBudgetPolicyResult = 'applied' | 'notFound';

/**
 * Смена `accounts.budget_policy`: один `UPDATE` с `RETURNING id` — строки
 * хватает, чтобы отличить «аккаунта нет» от «применено», отдельный транзакционный
 * ритуал здесь не нужен: изменЯется одно поле, журнала нет.
 */
export async function setAccountBudgetPolicy(
  db: Db,
  input: BudgetPolicyCommand,
): Promise<SetBudgetPolicyResult> {
  const updated: Array<{ id: string }> = await db.$client`
    UPDATE accounts
       SET budget_policy = ${input.policy},
           updated_at = NOW()
     WHERE id = ${input.accountId}
    RETURNING id
  `;
  return updated[0] === undefined ? 'notFound' : 'applied';
}

// ── Планы, лицензии и транзакции: разбор команд ─────────────────────────────

/** Потолок numeric(10,2) в центах: 99 999 999.99 — больше в колонку не влезет. */
const MAX_USD_CENTS = 9_999_999_999;

/** Потолок короткого текста (номер платёжки, причина отказа). */
const TEXT_LIMIT = 250;

/** Формат `planId`: тот же, что проверяет checkout (`lib/billing.ts`). */
const PLAN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Тело запроса → набор полей; не объект (массив, строка, `null`) → `null`. */
function fieldsOf(body: unknown): Record<string, unknown> | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return null;
  }
  return body as Record<string, unknown>;
}

/**
 * Деньги для колонок numeric(10,2): число или строка → та же строка без
 * пробелов. Отрицательное, дробь тоньше цента, мусор и потолок за пределами
 * колонки → `null`. Считает `priceUsdToCents` из shared — тот же разбор, что у
 * checkout, чтобы «цена для Stripe» и «цена в тарифной сетке» не разошлись.
 */
export function parseUsd(raw: unknown): string | null {
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    return null;
  }
  const text = String(raw).trim();
  const cents = priceUsdToCents(text);
  if (cents === null || cents > MAX_USD_CENTS) {
    return null;
  }
  return text;
}

/** Целое ≥ 0: тот же разбор, что у `delta`, но минус и ноль отброшены. */
export function parseNonNegativeInt(raw: unknown): number | null {
  const value = parseDelta(raw);
  if (value === null || value < 0) {
    return null;
  }
  return value;
}

/**
 * Необязательный текст (номер платёжки, причина). Три исхода: `null` — поля не
 * прислали; `undefined` — прислали, но не строка, пусто или слишком длинно
 * (то есть ошибка ввода); строка — значение без пробелов по краям.
 */
function optionalText(raw: unknown, limit: number = TEXT_LIMIT): string | null | undefined {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== 'string') {
    return undefined;
  }
  const text = raw.trim();
  if (text === '' || text.length > limit) {
    return undefined;
  }
  return text;
}

/** Конец периода: ISO-строка или epoch-секунды → ISO; пустое и битое → `null`. */
export function parsePeriodEnd(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const date = new Date(raw * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const iso = isoOf(raw);
  return iso === '' ? null : iso;
}

/** Правка тарифа: `null` в поле означает «его не присылали», а не «сбросить». */
export interface PlanPatch {
  readonly priceUsd: string | null;
  readonly budgetUsd: string | null;
  readonly creditsPerPeriod: number | null;
  readonly maxProjects: number | null;
  readonly isActive: boolean | null;
}

/**
 * Разбор тела `PATCH /api/admin/plans/:id`.
 *
 * Правки идут только в `plans`: снимки существующих подписок
 * (`credits_snapshot`, `budget_snapshot`) не трогаем — оплаченный период выдан
 * по прежним числам, и менять его задним числом нельзя. Пустое тело — 400:
 * «ничего не меняем» — это не запрос на запись.
 */
export function parsePlanPatch(body: unknown): ParseResult<PlanPatch> {
  const fields = fieldsOf(body);
  if (fields === null) {
    return { ok: false, error: 'body' };
  }

  let priceUsd: string | null = null;
  let budgetUsd: string | null = null;
  let creditsPerPeriod: number | null = null;
  let maxProjects: number | null = null;
  let isActive: boolean | null = null;

  if (fields['priceUsd'] !== undefined && fields['priceUsd'] !== null) {
    priceUsd = parseUsd(fields['priceUsd']);
    if (priceUsd === null) {
      return { ok: false, error: 'body', field: 'priceUsd' };
    }
  }

  if (fields['budgetUsd'] !== undefined && fields['budgetUsd'] !== null) {
    budgetUsd = parseUsd(fields['budgetUsd']);
    if (budgetUsd === null) {
      return { ok: false, error: 'body', field: 'budgetUsd' };
    }
  }

  if (fields['creditsPerPeriod'] !== undefined && fields['creditsPerPeriod'] !== null) {
    creditsPerPeriod = parseNonNegativeInt(fields['creditsPerPeriod']);
    if (creditsPerPeriod === null) {
      return { ok: false, error: 'body', field: 'creditsPerPeriod' };
    }
  }

  if (fields['maxProjects'] !== undefined && fields['maxProjects'] !== null) {
    maxProjects = parseNonNegativeInt(fields['maxProjects']);
    if (maxProjects === null) {
      return { ok: false, error: 'body', field: 'maxProjects' };
    }
  }

  if (fields['isActive'] !== undefined && fields['isActive'] !== null) {
    if (typeof fields['isActive'] !== 'boolean') {
      return { ok: false, error: 'body', field: 'isActive' };
    }
    isActive = fields['isActive'];
  }

  if (
    priceUsd === null &&
    budgetUsd === null &&
    creditsPerPeriod === null &&
    maxProjects === null &&
    isActive === null
  ) {
    return { ok: false, error: 'body' };
  }

  return { ok: true, value: { priceUsd, budgetUsd, creditsPerPeriod, maxProjects, isActive } };
}

/** Выдача лицензии вручную: кому, какой тариф, до какого числа. */
export interface LicenseCommand {
  readonly accountId: string;
  readonly planId: string;
  readonly periodEnd: string;
  readonly reference: string | null;
}

/**
 * Разбор тела `POST /api/admin/licenses`.
 *
 * `reference` — номер платёжки или счёта, по которому узнают повтор: он уходит
 * в `subscriptions.provider_ref` с уникальным индексом, поэтому вторая выдача
 * с тем же номером не начислит кредиты ещё раз. Не прислали — генерируем сами,
 * и тогда «повтор той же выдачи» поймать нечем по определению.
 */
export function parseLicenseCommand(body: unknown): ParseResult<LicenseCommand> {
  const fields = fieldsOf(body);
  if (fields === null) {
    return { ok: false, error: 'body' };
  }
  if (!isUuid(fields['accountId'])) {
    return { ok: false, error: 'accountId' };
  }

  const rawPlanId = fields['planId'];
  const planId = typeof rawPlanId === 'string' ? rawPlanId.trim() : '';
  if (!PLAN_ID_RE.test(planId)) {
    return { ok: false, error: 'body', field: 'planId' };
  }

  const periodEnd = parsePeriodEnd(fields['periodEnd']);
  if (periodEnd === null) {
    return { ok: false, error: 'body', field: 'periodEnd' };
  }

  const reference = optionalText(fields['reference']);
  if (reference === undefined) {
    return { ok: false, error: 'body', field: 'reference' };
  }

  return { ok: true, value: { accountId: fields['accountId'], planId, periodEnd, reference } };
}

/** Перенос конца периода лицензии — единственная правка лицензии. */
export interface LicensePeriodPatch {
  readonly periodEnd: string;
}

/**
 * Разбор тела `PATCH /api/admin/licenses/:id`: `{periodEnd}`.
 *
 * Принимаем и `currentPeriodEnd` — так поле называется в таблице и в ответе,
 * оператор копирует имя из JSON. Кредиты и бюджет перенос даты не меняет:
 * период уже оплачен и начислен.
 */
export function parseLicensePeriodPatch(body: unknown): ParseResult<LicensePeriodPatch> {
  const fields = fieldsOf(body);
  if (fields === null) {
    return { ok: false, error: 'body' };
  }

  const periodEnd = parsePeriodEnd(fields['periodEnd'] ?? fields['currentPeriodEnd']);
  if (periodEnd === null) {
    return { ok: false, error: 'body', field: 'periodEnd' };
  }

  return { ok: true, value: { periodEnd } };
}

/** Ручная заявка на транзакцию биллинга: `pending`, которую подтвердит человек. */
export interface TransactionCommand {
  readonly accountId: string;
  readonly kind: BillingTransactionKind;
  readonly planId: string | null;
  readonly credits: number | null;
  readonly amountUsd: string | null;
  readonly periodEnd: string | null;
  readonly reason: string | null;
}

/**
 * Разбор тела `POST /api/admin/transactions`.
 *
 * `kind = 'credits'` — движение кредита: `credits` обязано быть целым и
 * ненулевым (минус разрешён: «списать то, что начислили зря»).
 * `kind = 'plan'` — выдача лицензии: обязателен `planId`, а `credits`
 * необязателен — `null` означает «столько, сколько в тарифе».
 */
export function parseTransactionCommand(body: unknown): ParseResult<TransactionCommand> {
  const fields = fieldsOf(body);
  if (fields === null) {
    return { ok: false, error: 'body' };
  }
  if (!isUuid(fields['accountId'])) {
    return { ok: false, error: 'accountId' };
  }

  const kind = fields['kind'];
  if (!isBillingTransactionKind(kind)) {
    return { ok: false, error: 'body', field: 'kind' };
  }

  const rawPlanId = fields['planId'];
  const planId = typeof rawPlanId === 'string' ? rawPlanId.trim() : '';
  if (kind === 'plan' && !PLAN_ID_RE.test(planId)) {
    return { ok: false, error: 'body', field: 'planId' };
  }

  let credits: number | null = null;
  if (fields['credits'] !== undefined && fields['credits'] !== null) {
    credits = parseDelta(fields['credits']);
    if (credits === null || Math.abs(credits) > CREDIT_DELTA_LIMIT) {
      return { ok: false, error: 'delta', field: 'credits' };
    }
  }
  if (kind === 'credits' && (credits === null || credits === 0)) {
    return { ok: false, error: 'delta', field: 'credits' };
  }

  let amountUsd: string | null = null;
  if (fields['amountUsd'] !== undefined && fields['amountUsd'] !== null) {
    amountUsd = parseUsd(fields['amountUsd']);
    if (amountUsd === null) {
      return { ok: false, error: 'body', field: 'amountUsd' };
    }
  }

  let periodEnd: string | null = null;
  if (fields['periodEnd'] !== undefined && fields['periodEnd'] !== null) {
    periodEnd = parsePeriodEnd(fields['periodEnd']);
    if (periodEnd === null) {
      return { ok: false, error: 'body', field: 'periodEnd' };
    }
  }

  const reason = optionalText(fields['reason']);
  if (reason === undefined) {
    return { ok: false, error: 'body', field: 'reason' };
  }

  return {
    ok: true,
    value: {
      accountId: fields['accountId'],
      kind,
      planId: planId === '' ? null : planId,
      credits,
      amountUsd,
      periodEnd,
      reason,
    },
  };
}

/** Причина отказа: без «почему» запись в журнале бесполезна для разбора. */
export interface RejectCommand {
  readonly reason: string;
}

export function parseRejectCommand(body: unknown): ParseResult<RejectCommand> {
  const fields = fieldsOf(body);
  if (fields === null) {
    return { ok: false, error: 'body' };
  }

  const reason = optionalText(fields['reason']);
  if (reason === null || reason === undefined) {
    return { ok: false, error: 'reason' };
  }

  return { ok: true, value: { reason } };
}

/**
 * Тело ответа 400 для отказа разбора: машинный код и, если известно, имя поля.
 * Одно место на все новые команды, чтобы интерфейсу не пришлось угадывать форму
 * ответа.
 */
export function errorBodyOf(refusal: {
  readonly error: AdminErrorCode;
  readonly field?: string;
}): Record<string, string> {
  return refusal.field === undefined
    ? { error: refusal.error }
    : { error: refusal.error, field: refusal.field };
}

// ── Планы, лицензии и транзакции: строки БД ─────────────────────────────────

/** Строка `plans` (числа из postgres.js приходят строками). */
export interface PlanAdminRow {
  readonly id: string;
  readonly name: string;
  readonly price_usd: unknown;
  readonly budget_usd: unknown;
  readonly credits_per_period: unknown;
  readonly max_projects: unknown;
  readonly is_active: unknown;
}

/** Тариф в ответе админки. */
export interface PlanAdminView {
  readonly id: string;
  readonly name: string;
  readonly priceUsd: string;
  readonly budgetUsd: string;
  readonly creditsPerPeriod: number;
  readonly maxProjects: number;
  readonly isActive: boolean;
}

export function toPlanAdminView(row: PlanAdminRow): PlanAdminView {
  return {
    id: row.id,
    name: row.name,
    priceUsd: fromUsdMicro(usdMicro(row.price_usd)),
    budgetUsd: fromUsdMicro(usdMicro(row.budget_usd)),
    creditsPerPeriod: toCount(row.credits_per_period),
    maxProjects: toCount(row.max_projects),
    isActive: row.is_active === true,
  };
}

/** Строка `subscriptions` — лицензии админки. */
export interface LicenseRow {
  readonly id: string;
  readonly account_id: string | null;
  readonly provider: string;
  readonly provider_ref: string;
  readonly plan_id: string | null;
  readonly status: unknown;
  readonly current_period_end: unknown;
  readonly credits_snapshot: unknown;
  readonly budget_snapshot: unknown;
}

/** Лицензия в ответе админки. */
export interface LicenseView {
  readonly id: string;
  readonly accountId: string | null;
  readonly provider: string;
  readonly providerRef: string;
  readonly planId: string | null;
  readonly status: string;
  /** ISO-строка конца периода; `''` — периода нет. */
  readonly currentPeriodEnd: string;
  readonly creditsSnapshot: number;
  readonly budgetSnapshot: string;
}

export function toLicenseView(row: LicenseRow): LicenseView {
  return {
    id: row.id,
    accountId: row.account_id,
    provider: row.provider,
    providerRef: row.provider_ref,
    planId: row.plan_id,
    status: typeof row.status === 'string' ? row.status : 'incomplete',
    currentPeriodEnd: isoOf(row.current_period_end),
    creditsSnapshot: toCount(row.credits_snapshot),
    budgetSnapshot: fromUsdMicro(usdMicro(row.budget_snapshot)),
  };
}

// ── Чтение списков: планы и лицензии ──────────────────────────────────────────

/**
 * Список тарифов для админки: все строки `plans` в порядке имени.
 * Ответ — массив `PlanAdminView`.
 */
export async function loadPlansForAdmin(sql: SqlExecutor): Promise<PlanAdminView[]> {
  const rows = await sql<PlanAdminRow>`
    SELECT id, name, price_usd, budget_usd, credits_per_period, max_projects, is_active
      FROM plans
     ORDER BY name
  `;
  return rows.map(toPlanAdminView);
}

/**
 * Список лицензий для админки: все строки `subscriptions` в порядке даты.
 * Ответ — массив `LicenseView`.
 */
export async function loadLicensesForAdmin(sql: SqlExecutor): Promise<LicenseView[]> {
  const rows = await sql<LicenseRow>`
    SELECT id, account_id, provider, provider_ref, plan_id, status,
           current_period_end, credits_snapshot, budget_snapshot
      FROM subscriptions
     ORDER BY current_period_end DESC NULLS LAST, provider_ref
  `;
  return rows.map(toLicenseView);
}

/** Строка `billing_transactions`. */
export interface BillingTxRow {
  readonly id: string;
  readonly account_id: string | null;
  readonly kind: unknown;
  readonly plan_id: string | null;
  readonly credits: unknown;
  readonly amount_usd: unknown;
  readonly period_end: unknown;
  readonly external_id: string | null;
  readonly provider_ref: string | null;
  readonly status: unknown;
  readonly source: unknown;
  readonly reason: string | null;
  readonly created_at: unknown;
  readonly completed_at: unknown;
}

/** Транзакция биллинга в ответе админки. */
export interface BillingTxView {
  readonly id: string;
  readonly accountId: string | null;
  readonly kind: BillingTransactionKind;
  readonly planId: string | null;
  readonly credits: number | null;
  readonly amountUsd: string | null;
  /** ISO-строка конца периода; `''` — периода нет (движение кредита). */
  readonly periodEnd: string;
  readonly externalId: string | null;
  readonly providerRef: string | null;
  readonly status: BillingTransactionStatus;
  readonly source: BillingTransactionSource;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly completedAt: string;
}

/**
 * Статус из строки БД.
 *
 * Enum защищает значения на уровне базы, но читающий код не должен падать, если
 * миграция опередила выкладку: незнакомое читаем как `pending` — такую строку
 * видно в очереди, и никто не посчитает её закрытой.
 */
export function toBillingTxStatus(raw: unknown): BillingTransactionStatus {
  if (raw === 'completed' || raw === 'rejected' || raw === 'duplicate') {
    return raw;
  }
  return 'pending';
}

/** Вид транзакции: `null` в деньгах остаётся `null`, моменты — ISO или «». */
export function toBillingTxView(row: BillingTxRow): BillingTxView {
  return {
    id: row.id,
    accountId: row.account_id,
    // Незнакомый вид читаем как `credits`: он не порождает лицензию, значит
    // ошибиться в меньшую сторону безопаснее.
    kind: isBillingTransactionKind(row.kind) ? row.kind : 'credits',
    planId: row.plan_id,
    credits: row.credits === null ? null : toInt(row.credits),
    amountUsd: row.amount_usd === null ? null : fromUsdMicro(usdMicro(row.amount_usd)),
    periodEnd: isoOf(row.period_end),
    externalId: row.external_id,
    providerRef: row.provider_ref,
    status: toBillingTxStatus(row.status),
    source: row.source === 'webhook' ? 'webhook' : 'manual',
    reason: row.reason,
    createdAt: isoOf(row.created_at),
    completedAt: isoOf(row.completed_at),
  };
}

/**
 * Основание для журнала кредитов по подтверждённой транзакции: плюс — выдача,
 * минус — ручная корректировка (в `credit_reason` «возврата долга» нет).
 */
export function creditReasonForDelta(delta: number): 'grant' | 'adjust' {
  return delta > 0 ? 'grant' : 'adjust';
}

/**
 * `provider_ref` подписки, которую порождает ручная транзакция: он выводится из
 * id транзакции, поэтому повторное подтверждение упирается в уникальный индекс
 * и не может выдать лицензию дважды.
 */
export function manualProviderRef(transactionId: string): string {
  return `manual_tx_${transactionId}`;
}

// ── Планы, лицензии и транзакции: применение ─────────────────────────────────

/**
 * След оператора в `admin_actions`.
 *
 * Пишем в той же транзакции, что и правку: либо изменение видно вместе с его
 * причиной, либо ничего нет. `actorUserId` бывает `null` — тогда автор не
 * человек, а система, и это надо отличать в разборе.
 *
 * Payload сериализуем в JSON явно: postgres.js умеет класть в `jsonb` либо
 * свой обёрнутый `sql.json(...)`, либо готовую строку, а `SqlExecutor` —
 * тонкий слой без обёрток, поэтому строка.
 */
async function logAdminAction(
  sql: SqlExecutor,
  entry: {
    readonly actorUserId: string | null;
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly payload?: unknown;
  },
): Promise<void> {
  await sql`
    INSERT INTO admin_actions (actor_user_id, action, target_type, target_id, payload)
    VALUES (
      ${entry.actorUserId}::uuid, ${entry.action}, ${entry.targetType}, ${entry.targetId},
      ${JSON.stringify(entry.payload ?? {})}::jsonb
    )
  `;
}

/** Итог правки тарифа: применено или плана нет. */
export type UpdatePlanResult =
  | { readonly kind: 'applied'; readonly plan: PlanAdminView }
  | { readonly kind: 'notFound' };

/**
 * Правка тарифной сетки.
 *
 * `COALESCE(параметр, колонка)` — «не прислали, значит оставить как было»:
 * один запрос на любое сочетание полей вместо динамической сборки `SET`.
 * Снимки существующих подписок не трогаем намеренно (см. `parsePlanPatch`).
 */
export async function updatePlan(
  sql: SqlExecutor,
  planId: string,
  patch: PlanPatch,
  actorUserId: string | null,
): Promise<UpdatePlanResult> {
  const rows = await sql<PlanAdminRow>`
    UPDATE plans
       SET price_usd = COALESCE(${patch.priceUsd}::numeric(10, 2), price_usd),
           budget_usd = COALESCE(${patch.budgetUsd}::numeric(10, 2), budget_usd),
           credits_per_period = COALESCE(${patch.creditsPerPeriod}::int, credits_per_period),
           max_projects = COALESCE(${patch.maxProjects}::int, max_projects),
           is_active = COALESCE(${patch.isActive}::boolean, is_active),
           updated_at = NOW()
     WHERE id = ${planId}
     RETURNING id, name, price_usd, budget_usd, credits_per_period, max_projects, is_active
  `;
  const row = rows[0];
  if (row === undefined) {
    return { kind: 'notFound' };
  }

  await logAdminAction(sql, {
    actorUserId,
    action: 'plan.update',
    targetType: 'plan',
    targetId: planId,
    payload: patch,
  });

  return { kind: 'applied', plan: toPlanAdminView(row) };
}

/**
 * Итог выдачи лицензии.
 *
 * `duplicate` — такой `reference` уже выдан, кредиты второй раз не начислены;
 * в ответе видно, какой номер уже занят.
 */
export type IssueLicenseResult =
  | {
      readonly kind: 'issued';
      readonly subscription: LicenseView;
      readonly transaction: BillingTxView;
      readonly credits: number;
      readonly balance: number;
    }
  | { readonly kind: 'duplicate'; readonly providerRef: string }
  | { readonly kind: 'noAccount' }
  | { readonly kind: 'planNotFound' };

/**
 * Выдача лицензии вручную: подписка `provider = 'manual'` + зачисление кредитов
 * + строка транзакции — в одной транзакции.
 *
 * Снимки (`credits_snapshot`, `budget_snapshot`) берутся из тарифа в момент
 * выдачи, как это делает webhook: тариф поправят позже, а выданное должно
 * остаться выданным. Повтор с тем же `reference` ловится уникальным индексом
 * `provider_ref`, поэтому начисление не проходит дважды.
 *
 * `xmax = 0` — способ отличить вставку от конфликта на том же `provider_ref`:
 * у новой строки `xmax` ещё не проставлен.
 */
export async function issueLicense(
  sql: SqlExecutor,
  command: LicenseCommand,
  actorUserId: string | null,
): Promise<IssueLicenseResult> {
  return sql.begin(async (tx) => {
    const planRows = await tx<PlanAdminRow>`
      SELECT id, name, price_usd, budget_usd, credits_per_period, max_projects, is_active
        FROM plans
       WHERE id = ${command.planId}
       LIMIT 1
    `;
    const plan = planRows[0];
    if (plan === undefined) {
      return { kind: 'planNotFound' } as const;
    }

    const locked = await tx<{ credits: unknown }>`
      SELECT credits FROM accounts WHERE id = ${command.accountId} FOR UPDATE
    `;
    const account = locked[0];
    if (account === undefined) {
      return { kind: 'noAccount' } as const;
    }

    const providerRef = command.reference ?? `manual_${randomUUID()}`;
    const credits = toCount(plan.credits_per_period);
    const balance = toInt(account.credits) + credits;

    const inserted = await tx<{ id: string; inserted: unknown }>`
      INSERT INTO subscriptions
        (account_id, provider, provider_ref, plan_id, status, current_period_end,
         credits_snapshot, budget_snapshot)
      VALUES
        (${command.accountId}, 'manual', ${providerRef}, ${command.planId}, 'active',
         ${command.periodEnd}::timestamptz, ${credits}, ${plan.budget_usd}::numeric(10, 2))
      ON CONFLICT (provider_ref) DO UPDATE SET provider_ref = EXCLUDED.provider_ref
      RETURNING id, (xmax = 0) AS inserted
    `;
    const subscriptionRow = inserted[0];
    if (subscriptionRow === undefined || subscriptionRow.inserted !== true) {
      return { kind: 'duplicate', providerRef } as const;
    }

    if (credits > 0) {
      await tx`
        UPDATE accounts
           SET credits = credits + ${credits},
               plan_id = COALESCE(${command.planId}, plan_id),
               updated_at = NOW()
         WHERE id = ${command.accountId}
      `;
      await tx`
        INSERT INTO credit_transactions (account_id, delta, reason)
        VALUES (${command.accountId}, ${credits}, 'grant')
      `;
    }

    const transactions = await tx<BillingTxRow>`
      INSERT INTO billing_transactions
        (account_id, kind, plan_id, credits, amount_usd, period_end, provider_ref,
         status, source, reason, created_by_user_id, completed_at, completed_by_user_id)
      VALUES
        (${command.accountId}, 'plan', ${command.planId}, ${credits},
         ${plan.price_usd}::numeric(10, 2), ${command.periodEnd}::timestamptz, ${providerRef},
         'completed', 'manual', ${command.reference}, ${actorUserId}::uuid, NOW(),
         ${actorUserId}::uuid)
      RETURNING id, account_id, kind, plan_id, credits, amount_usd, period_end, external_id,
                provider_ref, status, source, reason, created_at, completed_at
    `;
    const transactionRow = transactions[0];
    if (transactionRow === undefined) {
      throw new Error('issue_license: вставка billing_transactions не вернула строку');
    }

    await logAdminAction(tx, {
      actorUserId,
      action: 'license.issue',
      targetType: 'license',
      targetId: subscriptionRow.id,
      payload: {
        accountId: command.accountId,
        planId: command.planId,
        periodEnd: command.periodEnd,
        reference: command.reference,
        credits,
      },
    });

    return {
      kind: 'issued',
      subscription: {
        id: subscriptionRow.id,
        accountId: command.accountId,
        provider: 'manual',
        providerRef,
        planId: command.planId,
        status: 'active',
        currentPeriodEnd: command.periodEnd,
        creditsSnapshot: credits,
        budgetSnapshot: fromUsdMicro(usdMicro(plan.budget_usd)),
      },
      transaction: toBillingTxView(transactionRow),
      credits,
      balance,
    } as const;
  });
}

/** Итог переноса даты лицензии: применено или лицензии нет. */
export type MoveLicenseResult =
  | { readonly kind: 'applied'; readonly subscription: LicenseView }
  | { readonly kind: 'notFound' };

/**
 * Перенос `current_period_end`: одна правка даты, кредиты и бюджет не
 * трогаются — период уже начислен, а за «лишние» дни кредита не выдаются.
 * Старое значение уходит в аудит, чтобы по `admin_actions` было видно, сколько
 * и кому дорисовали.
 */
export async function moveLicensePeriod(
  sql: SqlExecutor,
  licenseId: string,
  periodEnd: string,
  actorUserId: string | null,
): Promise<MoveLicenseResult> {
  const before = await sql<Pick<LicenseRow, 'id' | 'current_period_end'>>`
    SELECT id, current_period_end FROM subscriptions WHERE id = ${licenseId} LIMIT 1
  `;
  if (before[0] === undefined) {
    return { kind: 'notFound' };
  }

  const updated = await sql<LicenseRow>`
    UPDATE subscriptions
       SET current_period_end = ${periodEnd}::timestamptz,
           updated_at = NOW()
     WHERE id = ${licenseId}
     RETURNING id, account_id, provider, provider_ref, plan_id, status, current_period_end,
               credits_snapshot, budget_snapshot
  `;
  const row = updated[0];
  if (row === undefined) {
    return { kind: 'notFound' };
  }

  await logAdminAction(sql, {
    actorUserId,
    action: 'license.period_move',
    targetType: 'license',
    targetId: licenseId,
    payload: { from: isoOf(before[0].current_period_end), to: periodEnd },
  });

  return { kind: 'applied', subscription: toLicenseView(row) };
}

/** Итог ручного создания транзакции: создана, аккаунта нет или плана нет. */
export type CreateTxResult =
  | { readonly kind: 'created'; readonly transaction: BillingTxView }
  | { readonly kind: 'noAccount' }
  | { readonly kind: 'planNotFound' };

/**
 * Заявка на транзакцию в статусе `pending`: деньги ещё не выданы, их выдаст
 * подтверждение. Так живут «зависшие» платежи и тестовые начисления: запись
 * появляется сразу, а решение по ней — отдельно и с аудитором.
 */
export async function createPendingTransaction(
  sql: SqlExecutor,
  command: TransactionCommand,
  actorUserId: string | null,
): Promise<CreateTxResult> {
  return sql.begin(async (tx) => {
    const accounts = await tx<{ id: string }>`
      SELECT id FROM accounts WHERE id = ${command.accountId} LIMIT 1
    `;
    if (accounts[0] === undefined) {
      return { kind: 'noAccount' } as const;
    }

    if (command.kind === 'plan' && command.planId !== null) {
      const plans = await tx<{ id: string }>`SELECT id FROM plans WHERE id = ${command.planId} LIMIT 1`;
      if (plans[0] === undefined) {
        return { kind: 'planNotFound' } as const;
      }
    }

    const inserted = await tx<BillingTxRow>`
      INSERT INTO billing_transactions
        (account_id, kind, plan_id, credits, amount_usd, period_end, status, source, reason,
         created_by_user_id)
      VALUES
        (${command.accountId}, ${command.kind}, ${command.planId}, ${command.credits},
         ${command.amountUsd}::numeric(10, 2), ${command.periodEnd}::timestamptz, 'pending',
         'manual', ${command.reason}, ${actorUserId}::uuid)
      RETURNING id, account_id, kind, plan_id, credits, amount_usd, period_end, external_id,
                provider_ref, status, source, reason, created_at, completed_at
    `;
    const row = inserted[0];
    if (row === undefined) {
      throw new Error('transaction_create: вставка billing_transactions не вернула строку');
    }

    await logAdminAction(tx, {
      actorUserId,
      action: 'transaction.create',
      targetType: 'billing_transaction',
      targetId: row.id,
      payload: command,
    });

    return { kind: 'created', transaction: toBillingTxView(row) } as const;
  });
}

/**
 * Итог подтверждения транзакции.
 *
 * `settled` — транзакция уже улажена (`completed` или `duplicate`): повторный
 * подтверждение ничего не делает и отвечает как в первый раз. `refused` —
 * отказано оператором, подтвердить нельзя. `noCredits` — в заявке нет суммы,
 * выдавать нечего; `noPlan` — у транзакции вида «лицензия» пропал тариф.
 */
export type ConfirmTxResult =
  | {
      readonly kind: 'applied';
      readonly transaction: BillingTxView;
      readonly balance: number;
    }
  | { readonly kind: 'settled'; readonly transaction: BillingTxView }
  | { readonly kind: 'refused'; readonly transaction: BillingTxView }
  | { readonly kind: 'noAccount'; readonly transaction: BillingTxView }
  | { readonly kind: 'noPlan'; readonly transaction: BillingTxView }
  | { readonly kind: 'noCredits'; readonly transaction: BillingTxView }
  | {
      readonly kind: 'insufficient';
      readonly transaction: BillingTxView;
      readonly balance: number;
    }
  | { readonly kind: 'notFound' };

/**
 * Подтвердить транзакцию: выдать то, что в ней заявлено.
 *
 * Строка блокируется (`FOR UPDATE`) на всё время работы: параллельное
 * подтверждение или ретрай webhook'а увидит уже `completed` статус и уйдёт ни с
 * чем. Лицензия создаётся по `provider_ref = manual_tx_<id транзакции>` — если
 * такая подписка уже есть, значит выдача состоялась раньше, и кредиты мы не
 * начисляем (то же правило «не начислить дважды», что и у webhook).
 */
export async function confirmTransaction(
  sql: SqlExecutor,
  transactionId: string,
  actorUserId: string | null,
): Promise<ConfirmTxResult> {
  return sql.begin(async (tx) => {
    const rows = await tx<BillingTxRow>`
      SELECT id, account_id, kind, plan_id, credits, amount_usd, period_end, external_id,
             provider_ref, status, source, reason, created_at, completed_at
        FROM billing_transactions
       WHERE id = ${transactionId}
       FOR UPDATE
    `;
    const row = rows[0];
    if (row === undefined) {
      return { kind: 'notFound' } as const;
    }

    const view = toBillingTxView(row);
    const decision = decideConfirm(view.status);
    if (decision.kind === 'settled') {
      return { kind: 'settled', transaction: view } as const;
    }
    if (decision.kind === 'refused') {
      return { kind: 'refused', transaction: view } as const;
    }

    if (view.accountId === null) {
      return { kind: 'noAccount', transaction: view } as const;
    }

    const locked = await tx<{ credits: unknown }>`
      SELECT credits FROM accounts WHERE id = ${view.accountId} FOR UPDATE
    `;
    const account = locked[0];
    if (account === undefined) {
      return { kind: 'noAccount', transaction: view } as const;
    }

    const balance = toInt(account.credits);
    let credits = view.credits;
    let amountUsd = view.amountUsd;
    let providerRef = view.providerRef;
    let periodEnd: string | null = view.periodEnd === '' ? null : view.periodEnd;

    if (view.kind === 'plan') {
      const planRows = await tx<PlanAdminRow>`
        SELECT id, name, price_usd, budget_usd, credits_per_period, max_projects, is_active
          FROM plans
         WHERE id = ${view.planId}
         LIMIT 1
      `;
      const plan = planRows[0];
      if (plan === undefined) {
        return { kind: 'noPlan', transaction: view } as const;
      }

      credits = view.credits ?? toCount(plan.credits_per_period);
      providerRef = manualProviderRef(view.id);
      amountUsd = view.amountUsd ?? fromUsdMicro(usdMicro(plan.price_usd));

      const subscription = await tx<{ current_period_end: unknown; inserted: unknown }>`
        INSERT INTO subscriptions
          (account_id, provider, provider_ref, plan_id, status, current_period_end,
           credits_snapshot, budget_snapshot)
        VALUES
          (${view.accountId}, 'manual', ${providerRef}, ${view.planId}, 'active',
           COALESCE(${periodEnd}::timestamptz, NOW() + interval '1 month'), ${credits},
           ${plan.budget_usd}::numeric(10, 2))
        ON CONFLICT (provider_ref) DO UPDATE SET provider_ref = EXCLUDED.provider_ref
        RETURNING current_period_end, (xmax = 0) AS inserted
      `;
      const subscriptionRow = subscription[0];
      if (subscriptionRow === undefined || subscriptionRow.inserted !== true) {
        return { kind: 'settled', transaction: view } as const;
      }
      periodEnd = isoOf(subscriptionRow.current_period_end);
    }

    if (credits === null) {
      return { kind: 'noCredits', transaction: view } as const;
    }
    if (goesNegative(balance, credits)) {
      return { kind: 'insufficient', transaction: view, balance } as const;
    }

    if (credits !== 0) {
      await tx`
        UPDATE accounts
           SET credits = credits + ${credits},
               plan_id = COALESCE(${view.kind === 'plan' ? view.planId : null}, plan_id),
               updated_at = NOW()
         WHERE id = ${view.accountId}
      `;
      await tx`
        INSERT INTO credit_transactions (account_id, delta, reason)
        VALUES (${view.accountId}, ${credits}, ${creditReasonForDelta(credits)})
      `;
    }

    const completed = await tx<BillingTxRow>`
      UPDATE billing_transactions
         SET status = 'completed',
             credits = COALESCE(${credits}, credits),
             amount_usd = COALESCE(${amountUsd}::numeric(10, 2), amount_usd),
             provider_ref = COALESCE(${providerRef}, provider_ref),
             period_end = COALESCE(${periodEnd}::timestamptz, period_end),
             completed_at = NOW(),
             completed_by_user_id = ${actorUserId}::uuid,
             updated_at = NOW()
       WHERE id = ${transactionId}
       RETURNING id, account_id, kind, plan_id, credits, amount_usd, period_end, external_id,
                 provider_ref, status, source, reason, created_at, completed_at
    `;
    const completedRow = completed[0];
    if (completedRow === undefined) {
      throw new Error('transaction_confirm: обновление billing_transactions не вернуло строку');
    }

    await logAdminAction(tx, {
      actorUserId,
      action: 'transaction.confirm',
      targetType: 'billing_transaction',
      targetId: transactionId,
      payload: { kind: view.kind, credits, accountId: view.accountId, balance: balance + credits },
    });

    return {
      kind: 'applied',
      transaction: toBillingTxView(completedRow),
      balance: balance + credits,
    } as const;
  });
}

/** Итог отказа: применено, уже улажено, нельзя (выдано) или строки нет. */
export type RejectTxResult =
  | { readonly kind: 'applied'; readonly transaction: BillingTxView }
  | { readonly kind: 'settled'; readonly transaction: BillingTxView }
  | { readonly kind: 'refused'; readonly transaction: BillingTxView }
  | { readonly kind: 'notFound' };

/**
 * Отклонить транзакцию: `pending → rejected` с причиной.
 *
 * Выданное отказом не откатывается — для возврата кредитов есть
 * `POST /api/admin/credits`, у которого своя запись в журнале.
 */
export async function rejectTransaction(
  sql: SqlExecutor,
  transactionId: string,
  reason: string,
  actorUserId: string | null,
): Promise<RejectTxResult> {
  return sql.begin(async (tx) => {
    const rows = await tx<BillingTxRow>`
      SELECT id, account_id, kind, plan_id, credits, amount_usd, period_end, external_id,
             provider_ref, status, source, reason, created_at, completed_at
        FROM billing_transactions
       WHERE id = ${transactionId}
       FOR UPDATE
    `;
    const row = rows[0];
    if (row === undefined) {
      return { kind: 'notFound' } as const;
    }

    const view = toBillingTxView(row);
    const decision = decideReject(view.status);
    if (decision.kind === 'settled') {
      return { kind: 'settled', transaction: view } as const;
    }
    if (decision.kind === 'refused') {
      return { kind: 'refused', transaction: view } as const;
    }

    const updated = await tx<BillingTxRow>`
      UPDATE billing_transactions
         SET status = 'rejected',
             reason = ${reason},
             updated_at = NOW()
       WHERE id = ${transactionId}
       RETURNING id, account_id, kind, plan_id, credits, amount_usd, period_end, external_id,
                 provider_ref, status, source, reason, created_at, completed_at
    `;
    const updatedRow = updated[0];
    if (updatedRow === undefined) {
      throw new Error('transaction_reject: обновление billing_transactions не вернуло строку');
    }

    await logAdminAction(tx, {
      actorUserId,
      action: 'transaction.reject',
      targetType: 'billing_transaction',
      targetId: transactionId,
      payload: { reason },
    });

    return { kind: 'applied', transaction: toBillingTxView(updatedRow) } as const;
  });
}
