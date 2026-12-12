/**
 * POST /api/billing/webhook — события платёжного провайдера.
 *
 * Роут принимает сырое тело (`request.text()`), а не JSON: подпись Stripe
 * считается от байтов, как они пришли, и любой пересобранный JSON её ломает.
 *
 * Порядок:
 *   1. есть ли `STRIPE_WEBHOOK_SECRET` — иначе 503, webhook не настроен;
 *   2. проверка `Stripe-Signature` (HMAC SHA256 от `<timestamp>.<rawBody>`) —
 *      битая подпись даёт 400, и Stripe её повторяет;
 *   3. событие уже обрабатывали по `event.id` — отдаём 200 без повторных
 *      начислений;
 *   4. применяем событие к базе (upsert подписки, начисление кредитов) и
 *      записываем его в книгу транзакций `billing_transactions`: начислили →
 *      `completed`, уже было → `duplicate`, не поняли, чьё это → `pending`
 *      (её видно админке, и она не теряется при перезапуске).
 *
 * Валидная подпись всегда уходит с 2xx: иначе провайдер считает доставку
 * неудачной и шлёт событие заново до бесконечности.
 */

import { getDb } from '@seoart/db';
import {
  createBillingProvider,
  toAppError,
  WEBHOOK_SIGNATURE_HEADER,
} from '@seoart/shared';

import { applyBillingEvent, billingEvents, sqlOf } from '@/lib/billing';

export async function POST(request: Request): Promise<Response> {
  const provider = createBillingProvider();
  if (!provider.webhookReady) {
    return Response.json(
      { error: 'billing_not_configured', message: 'STRIPE_WEBHOOK_SECRET не задан' },
      { status: 503 },
    );
  }

  const rawBody = await request.text();

  let event;
  try {
    event = await provider.handleWebhook({
      rawBody,
      signatureHeader: request.headers.get(WEBHOOK_SIGNATURE_HEADER),
    });
  } catch (error) {
    const appError = toAppError(error);
    return Response.json(appError.toJSON(), { status: appError.httpStatus });
  }

  if (billingEvents.has(event.eventId)) {
    return Response.json(
      { received: true, duplicate: true, kind: 'ignored', eventId: event.eventId },
      { status: 200 },
    );
  }

  const result = await applyBillingEvent(sqlOf(getDb()), event);

  // Событие, которое мы не сумели привязать к аккаунту, в журнал не попадает:
  // у провайдера есть шанс повторить доставку после того, как данные починят.
  if (result.kind !== 'unresolved') {
    billingEvents.remember(event.eventId);
  }

  return Response.json(
    { received: true, duplicate: false, eventId: event.eventId, ...result },
    { status: 200 },
  );
}
