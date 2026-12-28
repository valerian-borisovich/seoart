/**
 * POST /api/articles/[id]/decline — отклонить статью в статусе review.
 *
 * Тело: { reason: string }.
 *
 * Поведение:
 *   - status = 'failed';
 *   - decline_reason = reason;
 *   - error = 'declined' (маркер: отказ — не техническая ошибка пайплайна);
 *   - current_version_id не меняется: откат к версии — отдельный API.
 *
 * Ответы:
 *   200 { id, status: 'failed', declineReason }
 *   401 нет сессии
 *   404 статьи нет / чужая
 *   409 статус не review
 *   422 { error: reason_must_be_string | reason_empty | reason_too_long }
 */

import { getDb } from '@seoart/db';
import { notifyArticleDeclined } from '@seoart/auth';
import { validateReason } from '@/lib/editor-copy';
import { getCurrentActor } from '@/lib/session';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const body: unknown = await request.json().catch(() => null);
  const reason =
    typeof body === 'object' && body !== null
      ? (body as { reason?: unknown }).reason
      : undefined;
  const reasonError = validateReason(reason);
  if (reasonError !== null) {
    return Response.json({ error: reasonError }, { status: 422 });
  }
  const safeReason = reason as string;

  const { id } = await context.params;
  const db = getDb();

  const rows: Array<{ id: string; status: string }> = await db.$client`
    SELECT a.id, a.status
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    WHERE a.id = ${id} AND p.account_id = ${actor.account.id}
    LIMIT 1
  `;
  const article = rows[0];
  if (article === undefined) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  if (article.status !== 'review') {
    return Response.json({ error: 'conflict' }, { status: 409 });
  }

  // Кредит за статью не возвращаем: токены на генерацию уже потрачены, и
  // откат статуса их не оплачивает. Если решение изменится — готовый
  // идемпотентный ход в `refundPageCredit` (`@/lib/pseo`): вызвать его здесь,
  // в одной транзакции с этим UPDATE.
  //
  // WHERE с id + status = 'review' + account — защита от TOCTOU: если
  // статус успел смениться между SELECT и UPDATE — 0 строк, 409.
  const updated = (await db.$client`
    UPDATE articles a
    SET status = 'failed',
        decline_reason = ${safeReason},
        error = 'declined'
    WHERE a.id = ${id}
      AND a.status = 'review'
      AND EXISTS (
        SELECT 1 FROM projects p
        WHERE p.id = a.project_id AND p.account_id = ${actor.account.id}
      )
    RETURNING a.id
  `) as unknown as Array<{ id: string }>;
  if (updated.length === 0) {
    return Response.json({ error: 'conflict' }, { status: 409 });
  }

  // Письмо владельцу: ошибки SMTP не роняют запрос.
  await notifyArticleDeclined(db, id, safeReason, process.env.APP_URL ?? 'http://localhost:3000').catch(
    (err: unknown) => {
      console.error('notify-decline-failed', err instanceof Error ? err.message : err);
    },
  );

  return Response.json(
    { id, status: 'failed', declineReason: reason },
    { status: 200 },
  );
}
