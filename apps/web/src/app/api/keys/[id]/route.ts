/**
 * DELETE /api/keys/[id] — отозвать ключ публичного API.
 *
 * Помечает `revoked_at = NOW()` только для ключа **своего** аккаунта.
 * Чужой ключ неотличим от несуществующего — 404 в обоих случаях.
 *
 * Повторный вызов идемпотентен: у уже отозванного ключа `revoked_at`
 * уже не null, WHERE `revoked_at IS NULL` не находит строк → 404.
 *
 * Ответы:
 *   204                 — ключ отозван
 *   401 { error }       — нет сессии
 *   404 { error }       — ключа нет или он чужого аккаунта
 */

import { getDb } from '@seoart/db';
import { revokeKey } from '@/lib/api-key';
import { getCurrentActor } from '@/lib/session';

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  if (!(await revokeKey(getDb(), actor.account.id, id))) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  return new Response(null, { status: 204 });
}

/** 303: браузер после POST обязан открыть новый URL, а не кэшированный GET. */
function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location } });
}

/**
 * POST /api/keys/[id] — прокси на DELETE для кнопки «Отозвать».
 *
 * HTML-формы умеют только GET и POST; кнопка отправляет POST с
 * `_method=DELETE` в теле. Отвечаем 303-редиректом на страницу настроек:
 * JSON или пустой 204 браузер показал бы вместо страницы (белый экран), а так
 * человек возвращается к списку ключей с баннером «отозван» или «не найден».
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  let methodOverride: string | undefined;
  try {
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(await request.text());
      methodOverride = params.get('_method') ?? undefined;
    }
  } catch {
    // Тело не распарсилось — дальше некуда: ниже ответим 405.
  }

  if (methodOverride !== 'DELETE') {
    return Response.json({ error: 'not_found' }, { status: 405 });
  }

  const actor = await getCurrentActor();
  if (actor === null) {
    return redirect('/login?error=unauthorized');
  }

  const { id } = await context.params;
  const revoked = await revokeKey(getDb(), actor.account.id, id);
  return redirect(revoked ? '/app/settings?revoked=1' : '/app/settings?error=key_not_found');
}