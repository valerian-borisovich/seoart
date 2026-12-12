/**
 * Сессии входа (раздел 12 дизайна): токен живёт в httpOnly cookie, в базе —
 * только его хеш, срок 30 дней.
 *
 * Функции ничего не знают про HTTP: cookie читает и ставит route handler,
 * здесь — выпуск, проверка и отзыв.
 */

import { and, eq, gt } from 'drizzle-orm';
import { accounts, sessions, users, type Db } from '@seoart/db';
import { SESSION_TTL_DAYS } from '@seoart/shared';
import { generateToken, hashToken, hoursFromNow } from './tokens';

/** Имя cookie, под которым сессионный токен отдаётся браузеру. */
export const SESSION_COOKIE_NAME = 'seoart_session';

/** Человек: строка таблицы `users` вместе с паролем — пароль не отдаём наружу. */
export type User = typeof users.$inferSelect;

/** Клиент-владелец: строка таблицы `accounts`. */
export type Account = typeof accounts.$inferSelect;

/** Что отдаём проверившему сессию: пользователя и его аккаунт одним запросом. */
export interface SessionActor {
  readonly user: User;
  readonly account: Account;
}

/** Выпущенная сессия: токен — только сюда, в базу он не попадает. */
export interface CreatedSession {
  readonly token: string;
  readonly expiresAt: Date;
}

/** Новый срок действия сессии по умолчанию — SESSION_TTL_DAYS. */
function sessionExpiresAt(): Date {
  return hoursFromNow(SESSION_TTL_DAYS * 24);
}

/**
 * Выпускает сессию для пользователя. Вход по паролю — на стороне вызывающего:
 * сначала `verifyPassword`, потом эта функция.
 */
export async function createSession(db: Db, userId: string): Promise<CreatedSession> {
  const { token, hash } = generateToken();
  const expiresAt = sessionExpiresAt();
  await db.insert(sessions).values({ userId, tokenHash: hash, expiresAt });
  return { token, expiresAt };
}

/**
 * Пользователь по токену сессии. `null` — токена нет, он просрочен,
 * сессия отозвана или пользователь удалён.
 */
export async function getSessionUser(db: Db, token: string): Promise<SessionActor | null> {
  if (token === '') {
    return null;
  }

  const rows = await db
    .select({ user: users, account: accounts })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .innerJoin(accounts, eq(accounts.id, users.accountId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    return null;
  }
  return row;
}

/** Отзыв одной сессии — выход из одного браузера. */
export async function revokeSession(db: Db, token: string): Promise<void> {
  if (token === '') {
    return;
  }
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

/**
 * Отзыв всех сессий пользователя — после смены пароля и при блокировке:
 * старый хеш пароля уже не у кого-то «в кармане», а у нас нет способа это
 * проверить, поэтому выходит весь аккаунт.
 */
export async function revokeAllSessions(db: Db, userId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}
