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
 * @throws AppError('validation_error') — токена нет, он уже использован или истёк.
 */
export async function verifyEmail(db: Db, token: string): Promise<VerifiedEmail> {
  const clean = parseInput(tokenSchema, token);
  const now = new Date();

  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: emailTokens.id, userId: emailTokens.userId })
      .from(emailTokens)
      .where(
        and(
          eq(emailTokens.kind, 'verify'),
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
        'Ссылка подтверждения недействительна, уже использована или истекла',
      );
    }

    await tx.update(users).set({ emailVerifiedAt: now }).where(eq(users.id, row.userId));
    await tx.update(emailTokens).set({ usedAt: now }).where(eq(emailTokens.id, row.id));

    return { userId: row.userId };
  });
}
