/**
 * Подтверждение email по ссылке из письма.
 *
 * Токен одноразовый: `used_at` ставим в той же транзакции, что и
 * `email_verified_at`, поэтому вторая попытка пройти по той же ссылке
 * невозможна.
 *
 * Подтверждение — ещё и момент реферальной выплаты (раздел 6.2 аудита, П9):
 * пока адрес не принадлежит человеку, «пригласивший» получил бы кредиты за
 * почтовый ящик-однодневку. Поэтому бонус начисляется здесь, после claim'а,
 * общей `grantReferralBonusTx` — с идемпотентностью и лимитом на пригласившего.
 * Для аккаунтов, созданных входом через провайдера, письма нет, и их бонус
 * начислен на регистрации; здесь их просто не за что подтверждать.
 */

import { and, eq, gt, isNull } from 'drizzle-orm';
import { accounts, emailTokens, users, type Db } from '@seoart/db';
import { AppError } from '@seoart/shared';
import { grantReferralBonusTx } from './referral';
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
 * Начисление бонуса идёт после claim'а той же транзакцией: разовость выдачи
 * держится на атомарности claim'а (второй подтверждать нечего), а проверка
 * «уже начисляли?» внутри `grantReferralBonusTx` — страховка на случай, что
 * подтверждение появится из другого места.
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

    await grantReferralBonusForUser(tx, row.userId);

    return { userId: row.userId };
  });
}

/**
 * Реферальный бонус новичку и пригласившему, если аккаунт пришёл по коду.
 *
 * Читает `accounts.referred_by` одним JOIN'ом `users → accounts`: у токена есть
 * только `user_id`, а правило живёт на аккаунте. `referredBy === null` —
 * человек пришёл без кода, начислять некому и не за что.
 */
async function grantReferralBonusForUser(
  tx: Parameters<Parameters<Db['transaction']>[0]>[0],
  userId: string,
): Promise<void> {
  const rows = await tx
    .select({ accountId: users.accountId, referredBy: accounts.referredBy })
    .from(users)
    .innerJoin(accounts, eq(accounts.id, users.accountId))
    .where(eq(users.id, userId))
    .limit(1);

  const account = rows[0];
  if (account === undefined || account.referredBy === null) {
    return;
  }

  await grantReferralBonusTx(tx, {
    accountId: account.accountId,
    referrerAccountId: account.referredBy,
  });
}
