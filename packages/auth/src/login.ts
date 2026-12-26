/**
 * Вход по email и паролю.
 *
 * Проверка пароля — доменное правило, поэтому она здесь, а не в web: route
 * handler остаётся тонким (разобрать запрос, вызвать функцию, поставить
 * cookie). Наружу уходит либо сессия, либо `AppError('unauthorized')` —
 * один и тот же текст и примерно одинаковое время для «нет такого email» и
 * «не тот пароль», чтобы отказ не выдавал список зарегистрированных адресов.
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
 * Фиктивный bcrypt-хеш для отказа «такого email нет».
 *
 * bcrypt со стоимостью 12 — это сотни миллисекунд чистого CPU. Если при
 * неизвестном адресе их не считать вовсе, отказ приходит почти мгновенно, а при
 * неверном пароле — с задержкой. Разницу в разы меряют даже через прокси, и по
 * ней бот за вечер восстанавливает список зарегистрированных ящиков, не угадывая
 * ни одного пароля. Поэтому и в этой ветке гоняем введённый пароль против
 * пустышки и только потом бросаем ту же `unauthorized` — время обеих веток
 * становится одинаковым.
 *
 * Хеш настоящий (bcryptjs, cost 12), но принадлежит несуществующему паролю и не
 * привязан ни к одной учётной записи: войти по нему нельзя, он нужен только ради
 * равного времени ответа.
 */
export const DUMMY_PASSWORD_HASH = '$2b$12$n.lGfPUdUJcKTBNz/Uzahu3uSJ6fCRRFDmKRbo9jcv2SbPAVP.fnW';

/**
 * Проверяет пароль и выпускает сессию.
 *
 * Пароль проверяем первым и только потом смотрим на подтверждение адреса:
 * иначе по разным ответам ручка выдавала бы, какие email у нас зарегистрированы
 * и подтверждены ли они. Отказ «аккаунта нет» тоже считает bcrypt (см.
 * `DUMMY_PASSWORD_HASH`) — иначе единый текст сообщения не спасает: адреса
 * выдаются временем ответа.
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
    // Сравнение «вхолостую»: без него отказ по неизвестному адресу приходит
    // заметно быстрее, и по этой задержке перечисляют зарегистрированные email.
    await verifyPassword(data.password, DUMMY_PASSWORD_HASH);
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
