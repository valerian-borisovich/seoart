/**
 * POST /api/auth/login — проверяет пароль и выдаёт сессионный cookie.
 *
 * Проверки пароля здесь нет намеренно: она делает `loginWithPassword` из
 * @seoart/auth. Задача ручки — разобрать тело, поставить cookie и выбрать
 * форму ответа (JSON или redirect).
 */

import { loginWithPassword } from '@seoart/auth';
import { getDb } from '@seoart/db';
import type { NextRequest } from 'next/server';
import { fail, ok, readFields } from '@/lib/auth-request';
import { setSessionCookie } from '@/lib/session';

export async function POST(request: NextRequest): Promise<Response> {
  const fields = await readFields(request);

  try {
    const session = await loginWithPassword(getDb(), {
      email: fields.email ?? '',
      password: fields.password ?? '',
    });

    await setSessionCookie(session.token);

    return ok(request, '/app', {
      email: session.actor.user.email,
      expiresAt: session.expiresAt.toISOString(),
    });
  } catch (error) {
    return fail(request, error, '/login');
  }
}
