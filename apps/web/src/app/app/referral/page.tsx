import type { Metadata } from 'next';

import { getDb } from '@seoart/db';
import { getEnv } from '@seoart/shared';
import { getDictionary } from '@/lib/i18n';
import {
  buildReferralOverview,
  fillTemplate,
  formatInviteDate,
  loadInvitedAccounts,
  REFERRAL_BONUS_CREDITS,
} from '@/lib/referral';
import { requireActor } from '@/lib/session';

import { ReferralClient } from './referral-client';

// Код, баланс и список приглашённых зависят от сессии и от состояния БД —
// страница отдаётся на каждый запрос.
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return { title: `${dictionary.referral.app.heading} · ${dictionary.product.name}` };
}

/**
 * `/app/referral` — реферальная программа в личном кабинете.
 *
 * В отличие от витрины `/referral`, здесь настоящие данные аккаунта: его
 * персональный код, ссылка из него, список тех, кто по ней зарегистрировался,
 * и сумма заработанных бонусов. Начисления делает `registerAccount`
 * (`@seoart/auth`); страница ничего не пишет и только показывает.
 */
export default async function ReferralDashboardPage(): Promise<React.ReactNode> {
  const actor = await requireActor();
  const dictionary = await getDictionary();
  const copy = dictionary.referral.app;

  const overview = buildReferralOverview({
    appUrl: getEnv().APP_URL,
    code: actor.account.referralCode,
    credits: actor.account.credits,
    invited: await loadInvitedAccounts(getDb(), actor.account.id),
  });

  // Даты приводим к человеческому виду на сервере: месяцы живут в словаре, а
  // клиенту не нужно знать ни про ICU, ни про таймзону сервера.
  const invitedRows = overview.invited.map((invitee) => ({
    email: invitee.email,
    registeredAt: formatInviteDate(invitee.createdAt, dictionary.common),
  }));

  const stats = [
    { label: copy.balanceLabel, value: String(overview.credits) },
    { label: copy.invitedLabel, value: String(overview.invitedCount) },
    { label: copy.bonusLabel, value: String(overview.bonusCredits) },
  ];

  return (
    <>
      <header className="space-y-3">
        <h1 className="text-title">{copy.heading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">
          {fillTemplate(copy.lead, { bonus: REFERRAL_BONUS_CREDITS })}
        </p>
      </header>

      <ReferralClient
        code={overview.code}
        link={overview.link}
        stats={stats}
        invited={invitedRows}
        copy={copy}
      />

      <p className="max-w-(--measure) text-caption leading-relaxed text-tertiary">{copy.footnote}</p>
    </>
  );
}
