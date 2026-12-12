/**
 * GET /api/webhooks/[id]/deliveries — журнал доставок одного webhook'а.
 *
 * Отдаёт: id, event, requestUrl, responseStatus, ok, error, attempts, createdAt.
 * По убыванию created_at.
 *
 * Ответы:
 *   200 { deliveries: [...] } — список (может быть пустым)
 *   401 { error }             — нет сессии
 *   404 { error }             — webhook не найден или чужой
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';

interface DeliveryRow {
  id: string;
  event: string;
  request_url: string;
  response_status: number | null;
  ok: boolean;
  error: string | null;
  attempts: number;
  created_at: string;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  const db = getDb();

  // Сначала проверяем, что webhook наш — иначе 404, а не пустой список:
  // это защищает от перебора чужих id по ответам.
  const own: Array<{ id: string }> = await db.$client`
    SELECT w.id FROM webhooks w
    JOIN projects p ON p.id = w.project_id
    WHERE w.id = ${id} AND p.account_id = ${actor.account.id}
    LIMIT 1
  `;
  if (own.length === 0) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  const rows: DeliveryRow[] = await db.$client`
    SELECT id, event, request_url, response_status, ok, error, attempts, created_at
    FROM webhook_deliveries
    WHERE webhook_id = ${id}
    ORDER BY created_at DESC
  `;

  return Response.json(
    {
      deliveries: rows.map((row) => ({
        id: row.id,
        event: row.event,
        requestUrl: row.request_url,
        responseStatus: row.response_status,
        ok: row.ok,
        error: row.error,
        attempts: row.attempts,
        createdAt: row.created_at,
      })),
    },
    { status: 200 },
  );
}
