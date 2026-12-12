/**
 * POST /api/auth/reset-request — письмо со ссылкой на смену пароля.
 *
 * Ответ одинаковый для известного и неизвестного адреса: иначе ручка стала бы
 * справочником «кто у нас зарегистрирован». Молча не делать ничего, но
 * улыбнуться — это правило `requestPasswordReset`.
 */

import { requestPasswordReset } from '@seoart/auth';
import { getDb } from '@seoart/db';
import type { NextRequest } from 'next/server';
import { fail, ok, readFields } from '@/lib/auth-request';
import { publicOrigin } from '@/lib/public-origin';

export async function POST(request: NextRequest): Promise<Response> {
  const fields = await readFields(request);

  try {
    await requestPasswordReset(getDb(), fields.email ?? '', {
      origin: publicOrigin(request),
    });
  } catch (error) {
    return fail(request, error, '/reset-password');
  }

  return ok(request, '/reset-password?sent=1', { sent: true });
}
