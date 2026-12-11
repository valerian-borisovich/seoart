import { BUDGET_ROLLING_DAYS, formatDateTime, type AccountBudget } from '@/lib/billing';
import type { BillingCopy } from '@/lib/billing-copy';
import { formatCost } from '@/lib/admin-data';

interface Props {
  readonly budget: AccountBudget;
  readonly copy: BillingCopy;
  readonly locale: 'en' | 'ru';
}

/** Подстановка `{days}` в строку словаря (свой файл, без чужих хелперов). */
function fillDays(template: string, days: number): string {
  return template.split('{days}').join(String(days));
}

/**
 * Блок «Бюджет тарифа» на `/app/billing`: потолок периода, сколько потрачено,
 * сколько осталось и что включится при исчерпании.
 *
 * Чистое отображение: состояние и арифметика — в `lib/billing.ts`
 * (`loadAccountBudget`), здесь только разбор строки на четыре числа. Клиенту
 * показываем те же цифры, что видит оператор в админке, — расхождения быть не
 * может, потому что запрос один и тот же по правилу.
 *
 * «Колодцы» цифр — `bg-surface-sunken` (§2.1), поэтому подписи в них идут
 * `text-secondary`, а не `text-tertiary`: пара tertiary-on-sunken запрещена (§2.4).
 */
export function BudgetBlock({ budget, copy, locale }: Props) {
  const noLimit = budget.budgetUsd === '0';
  const period =
    budget.periodEnd === null
      ? fillDays(copy.budgetPeriodRolling, BUDGET_ROLLING_DAYS)
      : formatDateTime(budget.periodEnd, locale);

  const cells = 'rounded-card bg-surface-sunken px-4 py-3';

  return (
    <section className="space-y-4 rounded-card border border-subtle bg-surface p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-item-title">{copy.budgetHeading}</h2>
          <p className="max-w-2xl text-item-body text-secondary">{copy.budgetHint}</p>
        </div>
        {budget.exhausted ? (
          <span className="rounded-card border border-warning-border bg-warning-bg px-3 py-1 font-mono text-meta-xs text-warning">
            {copy.budgetExhausted}
          </span>
        ) : null}
      </div>

      <dl className="grid gap-4 sm:grid-cols-4">
        <div className={cells}>
          <dt className="text-caption text-secondary">{copy.budgetPlanLabel}</dt>
          <dd className="mt-1 text-subhead text-primary">
            {budget.planName ?? budget.planId ?? '—'}
          </dd>
        </div>
        <div className={cells}>
          <dt className="text-caption text-secondary">{copy.budgetLimitLabel}</dt>
          <dd className="mt-1 text-subhead tabular-nums text-primary">
            {noLimit ? copy.budgetNoLimit : formatCost(budget.budgetUsd)}
          </dd>
        </div>
        <div className={cells}>
          <dt className="text-caption text-secondary">{copy.budgetSpentLabel}</dt>
          <dd className="mt-1 text-subhead tabular-nums text-primary">
            {formatCost(budget.spentUsd)}
          </dd>
        </div>
        <div className={cells}>
          <dt className="text-caption text-secondary">{copy.budgetRemainingLabel}</dt>
          <dd className="mt-1 text-subhead tabular-nums text-primary">
            {formatCost(budget.remainingUsd)}
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-baseline justify-between gap-3 text-item-body">
        <span className="text-tertiary">{period}</span>
        <span className="text-tertiary">
          {copy.budgetModeLabel}:{' '}
          <span className="text-primary">{copy.budgetPolicies[budget.policy]}</span>
        </span>
      </div>

      {noLimit ? <p className="text-item-body text-secondary">{copy.budgetNoLimitHint}</p> : null}
    </section>
  );
}
