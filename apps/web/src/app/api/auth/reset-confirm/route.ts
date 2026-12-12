/**
 * POST /api/auth/reset-confirm — новый пароль по токену из письма.
 *
 * Токен одноразовый, а все сессии пользователя после смены пароля удаляются в
 * той же транзакции: старому входу, кто бы его ни сделал, остаётся перелогиниться.
 */

import { confirmPasswordReset } from '@seoart/auth';
import { getDb } from '@seoart/db';
import type { NextRequest } from 'next/server';
import { fail, ok, readFields } from '@/lib/auth-request';

export async function POST(request: NextRequest): Promise<Response> {
  const fields = await readFields(request);

  try {
    await confirmPasswordReset(getDb(), fields.token ?? '', fields.password ?? '');
  } catch (error) {
    return fail(request, error, '/reset-password');
  }

  return ok(request, '/login?reset=1', { changed: true });
}
