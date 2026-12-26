/**
 * POST /api/auth/register — создаёт аккаунт и отправляет письмо с подтверждением.
 *
 * Сессию не выдаём: email ещё не подтверждён, а вход после регистрации человек
 * сделает сам (или по ссылке из письма). Правила регистрации — в @seoart/auth.
 *
 * Занятый email наружу не показываем (пункт 6.3 аудита, «энумерация email»):
 * форма регистрации с `?error=conflict` была бы справочником «кто у нас уже
 * зарегистрирован». Доменная `registerAccount` по-прежнему бросает `conflict` —
 * на неё опирается OAuth-связывание, — но ручка на этот код отвечает ровно тем
 * же, что и при успехе, и отправляет письмо со сменой пароля: человек, который
 * не помнил о своём аккаунте, получает ссылку туда, куда ему на самом деле
 * нужно.
 */

import { registerAccount, requestPasswordReset } from '@seoart/auth';
import { getDb, type Db } from '@seoart/db';
import { toAppError } from '@seoart/shared';
import type { NextRequest } from 'next/server';
// Импорт из `src/lib` — относительный, а не через алиас `@/`: в `vitest.config.mts`
// этого пакета нет `resolve.alias`, поэтому тест, который импортирует роут
// напрямую (`route.test.ts`), алиас бы не разрешил. В остальном `app/**` живёт на `@/`.
import { fail, ok, readFields } from '../../../../lib/auth-request';

/** Ответ «заявка принята»: один и тот же для созданного и для занятого email. */
const REGISTERED_PATH = '/login?registered=1';

/**
 * Единый ответ ручки: «мы приняли заявку».
 *
 * Вызывается из обеих веток — «аккаунт создан» и «email уже занят» — с пустым
 * payload, чтобы ответ нельзя было различить ни статусом, ни набором полей,
 * ни их значениями, ни адресом редиректа. Идентификаторы аккаунта в ответ не
 * попадают вовсе: раньше в ветке «email занят» на их месте стояли `null`, и по
 * одному этому клиент отличал занятый адрес от нового — та же энумерация,
 * только в JSON. Клиенту (форме регистрации) эти поля не нужны: после ответа
 * он уходит на `/login?registered=1`.
 */
function registered(request: NextRequest): Response {
  return ok(request, REGISTERED_PATH);
}

/** Email занят — решаем по коду доменной ошибки, а не по тексту сообщения. */
function isEmailTaken(error: unknown): boolean {
  return toAppError(error).code === 'conflict';
}

/**
 * Письмо со сменой пароля на занятый адрес.
 *
 * Ошибку почты не поднимаем: наружу всё равно должен уйти тот же успех, что и
 * обычно, а 502 выдал бы и «email занят», и состояние SMTP — ровно та утечка,
 * от которой и уходили. О существовании адреса `requestPasswordReset` судит
 * сама и молча ничего не отправляет, если адреса нет.
 */
async function sendResetLinkQuietly(db: Db, email: string): Promise<void> {
  try {
    await requestPasswordReset(db, email);
  } catch (error) {
    console.error(
      'register-conflict-reset-mail-failed',
      error instanceof Error ? error.message : error,
    );
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  const fields = await readFields(request);
  const db = getDb();

  try {
    await registerAccount(db, {
      email: fields.email ?? '',
      password: fields.password ?? '',
      accountName: fields.accountName,
      referralCode: fields.referralCode,
    });

    return registered(request);
  } catch (error) {
    if (!isEmailTaken(error)) {
      return fail(request, error, '/register');
    }

    await sendResetLinkQuietly(db, fields.email ?? '');
    return registered(request);
  }
}
