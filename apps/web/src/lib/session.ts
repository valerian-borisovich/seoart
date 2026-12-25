/**
 * Кто сейчас за запросом и как сессия живёт в cookie.
 *
 * Правило разделения: страницы и route handler'ы не читают базу в обход пакета
 * auth — они берут токен из cookie и спрашивают человека у `getSessionUser`.
 * Сама проверка пароля сюда не попадает: она в @seoart/auth.
 */

import { cookies } from 'next/headers';
import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { getSessionUser, SESSION_COOKIE_NAME, type SessionActor } from '@seoart/auth';
import { getDb } from '@seoart/db';
import { getEnv, SESSION_TTL_DAYS } from '@seoart/shared';
import { SESSION_COOKIE_SAME_SITE, secureCookies } from './cookie-security';

/** Срок cookie в секундах: тот же месяц, что у сессии в базе. */
const COOKIE_MAX_AGE = SESSION_TTL_DAYS * 24 * 60 * 60;

/**
 * Владелец сессии из cookie, или `null`.
 *
 * Токен просрочен, отозван или битый — ответ тот же `null`: различать эти
 * случаи странице не за чем, а логином занимается requireActor.
 */
export async function getCurrentActor(): Promise<SessionActor | null> {
  // Просим Next отдать страницу целиком запросу: сравнение токена с `new Date()`
  // в пакете auth — значение по определению мгновенное, и на пререндере оно
  // ругается «unstable value».
  await connection();

  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (token === undefined || token === '') {
    return null;
  }
  return getSessionUser(getDb(), token);
}

/**
 * То же, но без сессии человека уводит на /login.
 *
 * Middleware проверяет лишь бы cookie был: он не ходит в базу и не знает,
 * живой ли токен. Настоящая проверка — здесь.
 */
export async function requireActor(): Promise<SessionActor> {
  const actor = await getCurrentActor();
  if (actor !== null) {
    return actor;
  }
  redirect('/login');
}

/**
 * Ставит сессионный cookie после входа.
 *
 * `secure` — по протоколу `APP_URL`, а не по `NODE_ENV`: прод без домена
 * открыт по http, и там `Secure` означал бы «cookie не сохраняется», то есть
 * вход не держался бы вовсе. Подробно — в `./cookie-security`.
 *
 * `sameSite` — `lax`: переход по ссылке из письма или поиска должен нести
 * cookie в кабинет, а изменяющие запросы с чужих страниц закрывает проверка
 * происхождения (`src/lib/csrf.ts`).
 */
export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: SESSION_COOKIE_SAME_SITE,
    path: '/',
    secure: secureCookies(getEnv().APP_URL),
    maxAge: COOKIE_MAX_AGE,
  });
}

/** Стирает cookie при выходе. Тот же path и тот же `secure`, что при установке, иначе браузер не поймёт. */
export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: SESSION_COOKIE_SAME_SITE,
    path: '/',
    secure: secureCookies(getEnv().APP_URL),
    maxAge: 0,
  });
}
