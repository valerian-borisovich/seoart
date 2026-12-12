/**
 * POST /api/auth/register — создаёт аккаунт и отправляет письмо с подтверждением.
 *
 * Сессию не выдаём: email ещё не подтверждён, а вход после регистрации человек
 * сделает сам (или по ссылке из письма). Правила регистрации — в @seoart/auth.
 */

import { registerAccount } from '@seoart/auth';
import { getDb } from '@seoart/db';
import type { NextRequest } from 'next/server';
import { fail, ok, readFields } from '@/lib/auth-request';
import { publicOrigin } from '@/lib/public-origin';

export async function POST(request: NextRequest): Promise<Response> {
  const fields = await readFields(request);

  try {
    const created = await registerAccount(
      getDb(),
      {
        email: fields.email ?? '',
        password: fields.password ?? '',
        accountName: fields.accountName,
        referralCode: fields.referralCode,
      },
      { origin: publicOrigin(request) },
    );

    return ok(
      request,
      '/login?registered=1',
      {
        userId: created.userId,
        accountId: created.accountId,
        // Что сталося с `?ref=`: none | invalid | unknown | applied. Неверный
        // код не отменяет регистрацию, но клиент обязан увидеть, что бонуса
        // не будет.
        referral: created.referral.status,
        referralBonus: created.referral.status === 'applied' ? created.referral.bonusCredits : 0,
      },
    );
  } catch (error) {
    return fail(request, error, '/register');
  }
}
