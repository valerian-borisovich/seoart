/**
 * Вход по email и паролю.
 *
 * Проверка пароля — доменное правило, поэтому она здесь, а не в web: route
 * handler остаётся тонким (разобрать запрос, вызвать функцию, поставить
 * cookie). Наружу уходит либо сессия, либо `AppError('unauthorized')` —
 * один и тот же текст для «нет такого email» и «не тот пароль», чтобы отказ
 * не выдавал список зарегистрированных адресов.
 */

import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { accounts, users, type Db } from '@seoart/db';
import { AppError } from '@seoart/shared';
import { verifyPassword } from './password';
import { createSession, type CreatedSession, type SessionActor } from './sessions';
import { emailSchema, parseInput, passwordSchema } from './validation';

/** Данные входа. Нормализуем email; пароль сравниваем с хешем из базы. */
export interface LoginInput {
  readonly email: string;
  readonly password: string;
}

/** Итог входа: сессия для cookie плюс человек с его клиентом — показывать в UI. */
export interface LoggedIn extends CreatedSession {
  readonly actor: SessionActor;
}

const loginInputSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

/**
 * Проверяет пароль и выпускает сессию.
 *
 * Пароль проверяем первым и только потом смотрим на подтверждение адреса:
 * иначе по разным ответам ручка выдавала бы, какие email у нас зарегистрированы
 * и подтверждены ли они.
 *
 * @throws AppError('validation_error') — пустой email или пароль.
 * @throws AppError('unauthorized') — аккаунта нет или пароль не подошёл.
 * @throws AppError('email_not_verified') — пароль верный, но адрес не подтверждён.
 */
export async function loginWithPassword(db: Db, input: LoginInput): Promise<LoggedIn> {
  const data = parseInput(loginInputSchema, input);

  const rows = await db
    .select({ user: users, account: accounts })
    .from(users)
    .innerJoin(accounts, eq(accounts.id, users.accountId))
    .where(eq(users.email, data.email))
    .limit(1);

  const found = rows[0];
  if (found === undefined) {
    throw new AppError('unauthorized', 'Неверный email или пароль');
  }

  if (!(await verifyPassword(data.password, found.user.passwordHash))) {
    throw new AppError('unauthorized', 'Неверный email или пароль');
  }

  // Адрес не подтверждён — сессии нет: в кабинет без подтверждения попадать
  // нельзя, ссылка уже лежит в письме, которое ушло при регистрации.
  if (found.user.emailVerifiedAt === null) {
    throw new AppError('email_not_verified', 'Подтвердите email, чтобы войти', {
      details: { reason: 'email_not_verified' },
    });
  }

  const session = await createSession(db, found.user.id);
  return { token: session.token, expiresAt: session.expiresAt, actor: found };
}
