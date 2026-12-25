/**
 * POST /api/tools/broken-links — проверить список URL server-side.
 * Требуется вход (401 без сессии).
 *
 * Ввод: `{ "urls": "..." }` — строка со списком (по строкам или запятыми).
 * Лимит 20 URL, только публичные http(s) — `checkPublicHttpUrl` отсекает
 * приватные адреса, localhost, не-http схемы. Проверка сама идёт через
 * SSRF-безопасный `safeFetch` в `checkBrokenLinks`: DNS каждого адреса
 * проверяется, IP закрепляется, редиректы (до 3) — с повторной проверкой.
 *
 * Ответ: `{ results: [{ url, status, ok, error? }] }`, где `error` — только
 * короткие коды `timeout` / `network` / `blocked` (без сырого текста сети).
 *
 * Статусы:
 *   200 — все проверены
 *   400 — битый ввод (пусто / >20 / приватный/мусорный URL)
 *   401 — не авторизован
 */

import { checkPublicHttpUrl } from '@/lib/public-url';
import { checkBrokenLinks } from '@/lib/broken-links';
import { getCurrentActor } from '@/lib/session';
import { parseUrlList } from '@/lib/tools/url-list';

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'empty' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return Response.json({ error: 'empty' }, { status: 400 });
  }
  const raw = (body as Record<string, unknown>).urls;
  if (typeof raw !== 'string') {
    return Response.json({ error: 'empty' }, { status: 400 });
  }

  const parsed = parseUrlList(raw);
  if (!parsed.ok) {
    return Response.json({ error: parsed.error, detail: parsed.detail }, { status: 400 });
  }

  // Двойная проверка на стороне API: parseUrlList уже валидирует, но на
  // границе сети повторяем — защита от будущих рефакторингов.
  for (const url of parsed.urls) {
    const check = checkPublicHttpUrl(url);
    if (!check.ok) {
      return Response.json({ error: 'invalid_url', detail: check.reason }, { status: 400 });
    }
  }

  const results = await checkBrokenLinks(parsed.urls);
  return Response.json({ results }, { status: 200 });
}
