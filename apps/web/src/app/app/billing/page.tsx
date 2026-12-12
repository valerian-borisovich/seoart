import type { Metadata } from 'next';

import { getDb } from '@seoart/db';
import { createBillingProvider } from '@seoart/shared';

import {
  getAccountBilling,
  listBillingPlans,
  loadAccountBudget,
  sqlOf,
} from '@/lib/billing';
import { getBillingCopy } from '@/lib/billing-copy';
import { getLocale } from '@/lib/i18n';
import { requireActor } from '@/lib/session';
import { BudgetBlock } from '@/components/billing/budget-block';

import { BillingClient, type BillingQueryStatus } from './billing-client';

/** Что могло стоять в `?status=` после возврата из формы оплаты. */
function parseQueryStatus(raw: string | string[] | undefined): BillingQueryStatus {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === 'success' || value === 'cancelled') {
    return value;
  }
  return null;
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return { title: getBillingCopy(locale).heading };
}

// Баланс, подписка и тарифная сетка меняются от запроса к запросу.
export const instant = false;

/**
 * `/app/billing` — тарифы, кнопка Subscribe, денежный бюджет тарифа, подписка
 * и журнал кредитов.
 *
 * Страница знает о платежах ровно два факта: настроен ли провайдер
 * (`checkoutReady`) и что лежит в базе. Она не считает цены и не решает,
 * сколько дать кредитов, — только показывает прочитанное.
 */
export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getBillingCopy(locale);
  const query = await searchParams;

  const sql = sqlOf(getDb());
  const [plans, billing, budget] = await Promise.all([
    listBillingPlans(sql),
    getAccountBilling(sql, actor.account.id),
    loadAccountBudget(sql, actor.account.id),
  ]);

  const provider = createBillingProvider();

  return (
    <>
      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{copy.lead}</p>
      </header>

      <BudgetBlock budget={budget} copy={copy} locale={locale} />

      <BillingClient
        plans={plans}
        billing={billing}
        copy={copy}
        checkoutReady={provider.checkoutReady}
        webhookReady={provider.webhookReady}
        queryStatus={parseQueryStatus(query.status)}
        locale={locale}
      />
    </>
  );
}
