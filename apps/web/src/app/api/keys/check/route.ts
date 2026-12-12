/**
 * POST /api/keys/check — серверная проверка ключа публичного API.
 *
 * Ключ приходит заголовком `x-api-key` (ни в теле, ни в URL). Сервер ходит
 * в публичный API (`GET ${APP_URL}/api/v1/articles?limit=1`) с тем же
 * заголовком и возвращает `{ ok: true, articles }` или `{ ok: false, error }`.
 *
 * Ключ нигде не логируется и в ответ не возвращается: только один заголовок
 * одного запроса.
 */

import { getEnv } from '@seoart/shared';
import { buildCheckUrl, parseCheckResponse } from '@/lib/key-check';

export async function POST(request: Request): Promise<Response> {
  const key = (request.headers.get('x-api-key') ?? '').trim();
  if (key === '') {
    return Response.json(
      { ok: false, error: 'missing_api_key' },
      { status: 401 },
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(buildCheckUrl(getEnv().APP_URL), {
      headers: { 'x-api-key': key },
      cache: 'no-store',
    });
  } catch {
    // Сеть недоступна (упал dev-контейнер, DNS): это не «ключ плохой».
    return Response.json(
      { ok: false, error: 'service_unavailable' },
      { status: 503 },
    );
  }

  let payload: unknown = null;
  try {
    payload = await upstream.json();
  } catch {
    // Ненужное тело не ломает разбор: parseCheckResponse вернёт 'unknown'.
  }

  const { result, httpStatus } = parseCheckResponse(upstream.status, payload);
  return Response.json(result, { status: httpStatus });
}
