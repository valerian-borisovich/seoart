/**
 * POST /api/billing/checkout — создать сессию оплаты для своего аккаунта.
 *
 * Тело: `{ planId: string }`.
 *
 * Роут ничего не решает о деньгах: план берётся из БД, сумма и кредиты — из
 * строки плана, идентификатор аккаунта — из сессии. Клиент не может ни выбрать
 * чужой аккаунт, ни попросить «Growth за 1 доллар».
 *
 * Ответы:
 *   200 { url, sessionId }                  — редирект браузера на форму оплаты
 *   400 { error: 'invalid_body' | 'plan_not_sellable' }
 *   401 { error: 'unauthorized' }
 *   404 { error: 'plan_not_found' }
 *   503 { error: 'billing_not_configured' } — ключа оплаты нет (норма для dev)
 *   502 { error: 'billing_provider_error' } — провайдер отказал
 */

import { getDb } from '@seoart/db';
import { createBillingProvider } from '@seoart/shared';

import {
  billingBaseUrl,
  CHECKOUT_HTTP,
  parseCheckoutBody,
  sqlOf,
  startCheckout,
} from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }

  const parsed = parseCheckoutBody(body);
  if (!parsed.ok) {
    const http = CHECKOUT_HTTP.invalid_body;
    const code = parsed.code === 'plan_id' ? 'plan_id' : http.code;
    return Response.json({ error: code }, { status: http.status });
  }

  const outcome = await startCheckout(sqlOf(getDb()), createBillingProvider(), {
    accountId: actor.account.id,
    email: actor.user.email,
    planId: parsed.planId,
    appUrl: billingBaseUrl(request),
  });

  if (outcome.kind !== 'ok') {
    const http = CHECKOUT_HTTP[outcome.kind];
    return Response.json({ error: http.code, message: outcome.message }, { status: http.status });
  }

  return Response.json({ url: outcome.url, sessionId: outcome.sessionId }, { status: 200 });
}
