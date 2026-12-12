/**
 * GET /api/referral — реферальная карточка аккаунта.
 *
 * Отдаёт:
 *   200 { code, link, invited: [{ email, createdAt }], invitedCount,
 *         bonusCredits, credits }
 *   401 { error: 'unauthorized' } — нет сессии или токен просрочен.
 *
 * `link` строится из `APP_URL`, а не из хоста запроса: ссылка уходит в чужие
 * мессенджеры и должна быть той же, что видит человек в кабинете. Правила
 * начисления — в `@seoart/auth`, здесь только выдача.
 */

import { getDb } from '@seoart/db';
import { getEnv } from '@seoart/shared';
import { getCurrentActor } from '@/lib/session';
import { buildReferralOverview, loadInvitedAccounts } from '@/lib/referral';

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const overview = buildReferralOverview({
    appUrl: getEnv().APP_URL,
    code: actor.account.referralCode,
    credits: actor.account.credits,
    invited: await loadInvitedAccounts(getDb(), actor.account.id),
  });

  return Response.json(overview, { status: 200 });
}
