/**
 * Сброс пароля: письмо со ссылкой на 1 час, ссылка работает один раз.
 *
 * Два правила безопасности из раздела 12 дизайна:
 *  — «письма нет для несуществующего адреса» не показываем: отказ по любому
 *    email дал бы список зарегистрированных ящиков;
 *  — после смены пароля отзываем все сессии: кто бы ни вошёл со старым
 *    паролем, он должен оказаться за дверью.
 */

import { and, eq, gt, isNull } from 'drizzle-orm';
import { PASSWORD_RESET_TTL_HOURS, sendPasswordResetEmail } from '@seoart/agents';
import { emailTokens, sessions, users, type Db } from '@seoart/db';
import { AppError } from '@seoart/shared';
import { passwordResetLink } from './links';
import { assertPasswordPolicy, hashPassword } from './password';
import { generateToken, hashToken, hoursFromNow } from './tokens';
import { emailSchema, parseInput, tokenSchema } from './validation';

/**
 * Отправляет письмо со сменой пароля. Если такого email нет — молча выходим:
 * наружу уходит тот же успех, что и для существующего адреса.
 */
/** Необязательные детали: origin запроса для ссылки в письме. */
export interface ResetOptions {
  readonly origin?: string;
}

export async function requestPasswordReset(
  db: Db,
  email: string,
  options: ResetOptions = {},
): Promise<void> {
  const clean = parseInput(emailSchema, email);

  const rows = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.email, clean))
    .limit(1);

  const user = rows[0];
  if (user === undefined) {
    return;
  }

  const resetToken = generateToken();
  await db.insert(emailTokens).values({
    userId: user.id,
    kind: 'reset',
    tokenHash: resetToken.hash,
    expiresAt: hoursFromNow(PASSWORD_RESET_TTL_HOURS),
  });

  await sendPasswordResetEmail({
    to: user.email,
    link: passwordResetLink(resetToken.token, options.origin),
  });
}

/**
 * Меняет пароль по токену из письма: хеш обновляется, токен гаснет,
 * все сессии пользователя удаляются.
 *
 * @throws AppError('validation_error') — токен не годится или пароль короткий.
 */
export async function confirmPasswordReset(
  db: Db,
  token: string,
  newPassword: string,
): Promise<void> {
  const clean = parseInput(tokenSchema, token);
  assertPasswordPolicy(newPassword);

  // Хеш считаем до транзакции: bcrypt медленный, держать её открытой незачем.
  const passwordHash = await hashPassword(newPassword);
  const now = new Date();

  await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: emailTokens.id, userId: emailTokens.userId })
      .from(emailTokens)
      .where(
        and(
          eq(emailTokens.kind, 'reset'),
          eq(emailTokens.tokenHash, hashToken(clean)),
          isNull(emailTokens.usedAt),
          gt(emailTokens.expiresAt, now),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      throw new AppError(
        'validation_error',
        'Ссылка для смены пароля недействительна, уже использована или истекла',
      );
    }

    await tx.update(users).set({ passwordHash }).where(eq(users.id, row.userId));
    await tx.update(emailTokens).set({ usedAt: now }).where(eq(emailTokens.id, row.id));
    // Сессии удаляем здесь же, а не вызовом revokeAllSessions: той же транзакцией,
    // чтобы не было момента «пароль новый, а старая сессия ещё жива».
    await tx.delete(sessions).where(eq(sessions.userId, row.userId));
  });
}
