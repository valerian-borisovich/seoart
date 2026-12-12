/**
 * GET /api/auth/verify?token=... — подтверждение email по ссылке из письма.
 *
 * GET, а не POST: ссылку открывает браузер одним переходом. Страница /verify
 * информационная — она только ведёт на этот обработчик, чтобы токен не сгорал
 * от предвыборки ссылки браузером.
 */

import { verifyEmail } from '@seoart/auth';
import { getDb } from '@seoart/db';
import type { NextRequest } from 'next/server';
import { fail, ok } from '@/lib/auth-request';

export async function GET(request: NextRequest): Promise<Response> {
  const token = request.nextUrl.searchParams.get('token') ?? '';

  try {
    const verified = await verifyEmail(getDb(), token);
    return ok(request, '/login?verified=1', { userId: verified.userId });
  } catch (error) {
    return fail(request, error, '/login');
  }
}
