/**
 * Подтверждение email по ссылке из письма.
 *
 * Токен одноразовый: `used_at` ставим в той же транзакции, что и
 * `email_verified_at`, поэтому вторая попытка пройти по той же ссылке
 * невозможна.
 */

import { and, eq, gt, isNull } from 'drizzle-orm';
import { emailTokens, users, type Db } from '@seoart/db';
import { AppError } from '@seoart/shared';
import { hashToken } from './tokens';
import { parseInput, tokenSchema } from './validation';

/** Итог подтверждения: кому подтвердили почту. */
export interface VerifiedEmail {
  readonly userId: string;
}

/**
 * Подтверждает email.
 *
 * Claim токена — один `UPDATE ... WHERE used_at IS NULL RETURNING`, а не
 * «сначала SELECT, потом UPDATE»: два параллельных запроса по одной ссылке
 * иначе прочитали бы `used_at IS NULL` оба и оба прошли бы подтверждение.
 * Postgres блокирует вторую транзакцию на этой строке, а после коммита первой
 * перечитывает условие и не находит подходящей строки — вторая попытка
 * получает 0 строк и отказ.
 *
 * @throws AppError('validation_error') — токена нет, он уже использован или истёк.
 */
export async function verifyEmail(db: Db, token: string): Promise<VerifiedEmail> {
  const clean = parseInput(tokenSchema, token);
  const now = new Date();

  return db.transaction(async (tx) => {
    const claimed = await tx
      .update(emailTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(emailTokens.kind, 'verify'),
          eq(emailTokens.tokenHash, hashToken(clean)),
          isNull(emailTokens.usedAt),
          gt(emailTokens.expiresAt, now),
        ),
      )
      .returning({ userId: emailTokens.userId });

    const row = claimed[0];
    if (row === undefined) {
      throw new AppError(
        'validation_error',
        'Ссылка подтверждения недействительна, уже использована или истекла',
      );
    }

    await tx.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, row.userId));

    return { userId: row.userId };
  });
}
