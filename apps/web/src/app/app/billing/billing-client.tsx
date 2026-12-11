'use client';

import { useState } from 'react';

import {
  formatDateTime,
  isFreePlanPrice,
  usdLabel,
  type AccountBilling,
  type Plan,
} from '@/lib/billing';
import { checkoutErrorText, type BillingCopy } from '@/lib/billing-copy';

/** Возврат из формы оплаты: `?status=success|cancelled`. */
export type BillingQueryStatus = 'success' | 'cancelled' | null;

interface Props {
  readonly plans: readonly Plan[];
  readonly billing: AccountBilling;
  readonly copy: BillingCopy;
  /** Ложь, если `STRIPE_SECRET_KEY` пуст: кнопка остаётся, но объясняем зачем. */
  readonly checkoutReady: boolean;
  readonly webhookReady: boolean;
  readonly queryStatus: BillingQueryStatus;
  readonly locale: 'en' | 'ru';
}

/**
 * Карточки тарифов, подписка и журнал кредитов.
 *
 * Кнопка не прячется при незаблокированном платеже: она ведёт к честному
 * 503 с текстом «оплата не настроена». Так разработчик видит и кнопку, и
 * причину, по которой она не работает, а не пустую страницу.
 */
export function BillingClient({
  plans,
  billing,
  copy,
  checkoutReady,
  webhookReady,
  queryStatus,
  locale,
}: Props) {
  const [pendingPlan, setPendingPlan] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const subscribe = async (planId: string): Promise<void> => {
    setPendingPlan(planId);
    setError(null);
    try {
      const response = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ planId }),
      });
      const data: { url?: string; error?: string } = await response.json().catch(() => ({}));

      if (response.ok && typeof data.url === 'string') {
        window.location.assign(data.url);
        return;
      }

      setPendingPlan(null);
      setError(checkoutErrorText(data.error ?? 'unknown', copy));
    } catch {
      setPendingPlan(null);
      setError(copy.errors.network);
    }
  };

  const statusBanner =
    queryStatus === 'success'
      ? { title: copy.paidTitle, text: copy.paidText, tone: 'success' as const }
      : queryStatus === 'cancelled'
        ? { title: copy.cancelledTitle, text: copy.cancelledText, tone: 'warning' as const }
        : null;

  return (
    <div className="space-y-8">
      {statusBanner !== null ? (
        <div
          role="status"
          className={`rounded-card border p-4 ${
            statusBanner.tone === 'success'
              ? 'border-success-border bg-success-bg'
              : 'border-warning-border bg-warning-bg'
          }`}
        >
          <p className="text-item-body font-medium text-primary">{statusBanner.title}</p>
          <p className="mt-1 text-item-body text-secondary">{statusBanner.text}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-3 inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
          >
            {copy.refreshCta}
          </button>
        </div>
      ) : null}

      {!checkoutReady || !webhookReady ? (
        <div
          role="status"
          className="rounded-card border border-warning-border bg-warning-bg p-4"
        >
          <p className="text-item-body font-medium text-primary">{copy.notConfiguredTitle}</p>
          <p className="mt-1 text-item-body text-secondary">{copy.notConfiguredText}</p>
        </div>
      ) : null}

      <section className="grid gap-6 sm:grid-cols-2">
        <div className="rounded-card border border-subtle bg-surface p-6">
          <p className="text-caption text-secondary">{copy.balanceLabel}</p>
          <p className="mt-2 text-title tabular-nums text-primary">
            {billing.credits}
          </p>
        </div>

        <div className="rounded-card border border-subtle bg-surface p-6">
          <h2 className="text-item-title text-primary">{copy.subscriptionHeading}</h2>
          {billing.subscription === null ? (
            <p className="mt-2 text-item-body text-secondary">{copy.noSubscription}</p>
          ) : (
            <dl className="mt-3 space-y-2 text-item-body">
              <div className="flex justify-between gap-4">
                <dt className="text-secondary">{copy.subscriptionPlanLabel}</dt>
                <dd className="font-medium text-primary">
                  {billing.subscription.planId ?? '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-secondary">{copy.subscriptionStatusLabel}</dt>
                <dd className="font-medium text-primary">
                  {copy.statuses[billing.subscription.status]}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-secondary">{copy.subscriptionPeriodEndLabel}</dt>
                <dd className="font-medium text-primary">
                  {formatDateTime(billing.subscription.currentPeriodEnd, locale) || '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-secondary">{copy.subscriptionSnapshotLabel}</dt>
                <dd className="font-medium text-primary">
                  {billing.subscription.creditsSnapshot ?? '—'}
                </dd>
              </div>
            </dl>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lede font-semibold text-primary">{copy.plansHeading}</h2>

        {error !== null ? (
          <div
            role="alert"
            className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger"
          >
            {error}
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-3">
          {plans.map((plan) => {
            const free = isFreePlanPrice(plan.priceUsd);
            const current = billing.planId === plan.id;
            const price = usdLabel(plan.priceUsd);

            return (
              <article
                key={plan.id}
                className={`flex flex-col justify-between gap-4 rounded-card border p-6 ${
                  current
                    ? 'border-subtle bg-surface-key shadow-[inset_0_2px_0_var(--color-accent)]'
                    : 'border-subtle bg-surface'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-item-title text-primary">{plan.name}</h3>
                    {current ? (
                      <span className="rounded-card bg-surface-sunken px-2 py-0.5 text-meta font-medium text-secondary">
                        {copy.currentPlanBadge}
                      </span>
                    ) : null}
                  </div>
                  <p className="text-title tabular-nums text-primary">
                    {price === '' ? copy.priceUnknown : price}
                    {free ? null : (
                      <span className="text-item-body font-normal text-tertiary">{copy.perMonth}</span>
                    )}
                  </p>
                  <ul className="space-y-1 text-item-body text-secondary">
                    <li>
                      {plan.creditsPerPeriod} {copy.creditsUnit}
                    </li>
                    <li>
                      {plan.maxProjects} {copy.projectsUnit}
                    </li>
                  </ul>
                </div>

                {free ? (
                  <span className="flex min-h-11 items-center justify-center rounded-card border border-subtle px-3 text-center text-item-body text-secondary">
                    {copy.freeBadge}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void subscribe(plan.id)}
                    disabled={pendingPlan !== null}
                    className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
                  >
                    {pendingPlan === plan.id ? copy.processingCta : copy.chooseCta}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lede font-semibold text-primary">{copy.historyHeading}</h2>
        {billing.transactions.length === 0 ? (
          <p className="rounded-card border border-dashed border-strong p-8 text-item-body text-secondary">
            {copy.historyEmpty}
          </p>
        ) : (
          <ul className="divide-y divide-subtle rounded-card border border-subtle bg-surface">
            {billing.transactions.map((transaction) => (
              <li
                key={transaction.id}
                className="flex items-center justify-between gap-4 px-4 py-3 text-item-body"
              >
                <span className="text-secondary">
                  {copy.historyReasons[
                    transaction.reason as keyof BillingCopy['historyReasons']
                  ] ?? transaction.reason}
                  <span className="text-tertiary">
                    {' · '}
                    {formatDateTime(transaction.createdAt, locale)}
                  </span>
                </span>
                <span
                  className={`font-medium tabular-nums ${
                    transaction.delta >= 0 ? 'text-success' : 'text-primary'
                  }`}
                >
                  {transaction.delta >= 0 ? `+${transaction.delta}` : transaction.delta}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
