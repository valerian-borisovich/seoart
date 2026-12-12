/**
 * Денежный бюджет тарифа: решение «какими моделями писать следующую статью».
 *
 * Здесь только арифметика и развилка — ни базы, ни очередей, ни сети. Причина
 * та же, что и у `@seoart/shared/client-pricing`: правило должно читаться и
 * проверяться без контейнеров, а планировщик (`scheduler.ts`) лишь подставляет
 * в него цифры из базы.
 *
 * Три возможных исхода (`BudgetDecision`):
 *
 * - `normal` — на одну статью хватает бюджета: пишем обычными моделями из
 *   `OPENROUTER_MODEL_STRONG` / `OPENROUTER_MODEL_FAST`;
 * - `free` — бюджета не хватает, а политика аккаунта мягкая
 *   (`accounts.budget_policy = 'free'`): статью всё равно пишем, но бесплатными
 *   моделями (`FREE_MODEL_STRONG` / `FREE_MODEL_FAST`), кредит при этом
 *   списывается как обычно — кредит считается со статьи, а не с денег;
 * - `pause` — политика жёсткая (`'pause'`): статью не создаём вовсе, кредит не
 *   списываем, слот проекта откладываем.
 *
 * Почему порог именно «ожидаемая цена статьи ≤ остаток бюджета», а не
 * «бюджет ещё не исчерпан»: последняя статья периода не должна вылезать за
 * бюджет. Если остатка на неё не хватает, мы заранее уходим на бесплатные
 * модели (или в паузу), а не получаем перерасход постфактум.
 */

import {
  AppError,
  DEFAULT_CLIENT_MARKUP_PERCENT,
  clientCostUsd,
  remainingBudgetUsd,
  type BudgetPolicy,
} from '@seoart/shared';

/** Исход проверки бюджета перед постановкой статьи в очередь. */
export const BUDGET_DECISIONS = ['normal', 'free', 'pause'] as const;

export type BudgetDecision = (typeof BUDGET_DECISIONS)[number];

/**
 * Запасная ожидаемая цена статьи, долларами, **нашей реальной** стоимостью.
 *
 * Когда истории затрат у аккаунта нет (новый аккаунт, все строки `llm_calls`
 * удалены), медиану считать не из чего, а решение о переходе на бесплатные
 * модели надо принимать уже сейчас. 0.10 — порядок величины одного прогона
 * пайплайна на платных моделях: восемь шагов, из них три «тяжёлых»
 * (`outline`, `write`, `fact-check`) на сильной модели и четыре дешёвых на
 * быстрой; по живым прогонам это давало сотые доли доллара за шаг и около
 * десяти центов за статью. Значение завышать нельзя: завышенная оценка раньше
 * срока угоняет клиента на бесплатные модели, занижать тоже: он успеет
 * перерасходовать бюджет.
 */
export const FALLBACK_ARTICLE_REAL_COST_USD = 0.1;

/** Вход решения: только деньги и политика аккаунта, ничего живого. */
export interface BudgetDecisionInput {
  /** Бюджет периода: `COALESCE(subscriptions.budget_snapshot, plans.budget_usd, 0)`. */
  readonly budgetUsd: number;
  /** Сколько уже потрачено за период: сумма `llm_calls.client_cost_usd`. */
  readonly spentUsd: number;
  /** Ожидаемая клиентская цена одной статьи (медиана истории или запасная). */
  readonly expectedClientUsd: number;
  /** `accounts.budget_policy`: куда уходить, когда денег на статью не хватает. */
  readonly policy: BudgetPolicy;
}

/** Ожидаемая цена статьи: медиана истории или запасная оценка (см. константу). */
export function expectedArticleClientUsd(
  medianUsd: number | null,
  markupPercent: number = DEFAULT_CLIENT_MARKUP_PERCENT,
): number {
  if (medianUsd !== null && Number.isFinite(medianUsd) && medianUsd >= 0) {
    return medianUsd;
  }
  return clientCostUsd(FALLBACK_ARTICLE_REAL_COST_USD, markupPercent);
}

/**
 * Какими моделями писать следующую статью (или не писать вовсе).
 *
 * Границы:
 *  - `expectedClientUsd === остаток` — остаётся `normal`: ровно на статью хватает;
 *  - остаток 0 при нулевом бюджете — **не** `normal`, даже если ожидаемая цена
 *    тоже 0: остатка нет, и решение отдаёт политике (см. `isBudgetExhausted`
 *    в `@seoart/shared`: тариф с $0 бюджета живёт только на бесплатных моделях).
 *
 * @throws AppError('validation_error') — отрицательные, NaN или Infinity в суммах.
 */
export function budgetDecision(input: BudgetDecisionInput): BudgetDecision {
  assertMoney(input.expectedClientUsd, 'expectedClientUsd');
  // `remainingBudgetUsd` сама проверяет `budgetUsd`/`spentUsd` и не уходит в минус.
  const leftUsd = remainingBudgetUsd(input.budgetUsd, input.spentUsd);
  if (leftUsd > 0 && input.expectedClientUsd <= leftUsd) {
    return 'normal';
  }
  return input.policy === 'pause' ? 'pause' : 'free';
}

/**
 * Проверка денежного входа: конечное число не меньше нуля.
 *
 * Своя, а не импорт из `@seoart/shared`: там функция приватная, а пакет править
 * нельзя. Сообщение и код ошибки — те же, что у соседних денежных функций, чтобы
 * вызывающий код разбирал их одинаково.
 */
function assertMoney(value: number, label: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new AppError(
      'validation_error',
      `${label}: ожидалось конечное число не меньше 0, получено ${String(value)}`,
      { details: { label, value: String(value) } },
    );
  }
}
