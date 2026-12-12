/**
 * POST /api/auth/logout — отзывает сессию и снимает cookie.
 *
 * Выход всегда успешен: сессии мог уже не быть (истёк, её отозвали после
 * смены пароля), а показывать человеку ошибку на «выйти» незачем.
 */

import { revokeSession, SESSION_COOKIE_NAME } from '@seoart/auth';
import { getDb } from '@seoart/db';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { fail, ok } from '@/lib/auth-request';
import { clearSessionCookie } from '@/lib/session';

export async function POST(request: NextRequest): Promise<Response> {
  try {
    const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
    await revokeSession(getDb(), token ?? '');
    await clearSessionCookie();
  } catch (error) {
    return fail(request, error, '/login');
  }

  return ok(request, '/login', { revoked: true });
}
