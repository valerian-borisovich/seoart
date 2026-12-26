/**
 * Реферальный бонус: одно начисление на два места — при подтверждении email
 * (`verifyEmail`) и сразу при регистрации, если адрес подтверждён провайдером
 * входа (`registerAccount` с `verifiedEmail: true`).
 *
 * Почему функция одна и живёт отдельно от `register.ts`/`verify.ts`: правила
 * («раз в жизнь аккаунту», «лимит на пригласившего», одинаковая сумма)
 * обязаны совпадать в обоих путях до копейки. Скопировать их в два места —
 * значит рано или поздно разъехаться, и спор «почему одному пришло, другому нет»
 * станет разбором двух реализаций вместо одной.
 *
 * Идемпотентность — не по флагу на аккаунте, а по журналу `credit_transactions`:
 * журнал уже обязателен для каждого начисления, а значит не бывает состояния
 * «начислили, но не записали» — и наоборот.
 */

import { and, count, eq, sql } from 'drizzle-orm';
import { accounts, creditTransactions, type Db } from '@seoart/db';

/**
 * Реферальный бонус: столько кредитов получает каждая из сторон — и тот, кто
 * пригласил, и тот, кто пришёл по коду.
 *
 * Почему 5: пробный кредит (1) — одна статья, её хватает, чтобы посмотреть на
 * результат, но не чтобы составить мнение о серии. Пять статей — минимальный
 * пакет, в котором виден ритм блога; при этом бонус остаётся порядком меньше
 * месячной выдачи платного тарифа, поэтому «нареистрировать» себя на тариф
 * дешевле, чем заплатить. Число правится здесь и больше нигде: и в начислении,
 * и в подсказках интерфейса оно берётся из этой константы.
 */
export const REFERRAL_BONUS_CREDITS = 5;

/**
 * Сколько раз «привести друга» засчитывается одному пригласившему аккаунту.
 *
 * Это потолок награды за реферальную программу, а не за молчание о ней:
 * сверх лимита пригласивший не получает ничего, а новичок — получает (его мы
 * наказывать за щедрость чужого аккаунта не за что). Значение 10: десять
 * приглашенных × 5 кредитов = 50 кредитов — больше месячной выдачи среднего
 * платного тарифа, то есть мотивация «завести десять фейков и жить на бонусах
 * целый месяц бесплатно» перестаёт быть выгодной. Число — анти-абьюз порог, его
 * повышают осознанно вместе с лимитом регистраций по IP.
 */
export const REFERRAL_BONUS_MAX_PER_ACCOUNT = 10;

/** Подключение или открытая транзакция: запрос только читает. */
type Reader = Pick<Db, 'select'>;

/** Контекст транзакции drizzle: тот же, что получает колбэк `db.transaction`. */
type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Итог начисления: что реально произошло — нужно вызывающему для логов и тестов. */
export interface ReferralBonusGrant {
  /**
   * Бонус новичку зачтён сейчас. `false` — у аккаунта уже есть начисление
   * бонусной суммы: повторное подтверждение не должно плодить кредиты.
   */
  readonly granted: boolean;
  /**
   * Сколько кредитов получил пригласивший: 0 — лимит `REFERRAL_BONUS_MAX_PER_ACCOUNT`
   * исчерпан, сверх него бонус не начисляем.
   */
  readonly referrerBonus: number;
}

/**
 * Идентификатор реферального начисления в журнале: `reason='grant'` и
 * `delta = REFERRAL_BONUS_CREDITS`.
 *
 * Почему по сумме, а не по отдельному основанию (`reason='referral'`):
 * enum `credit_reason` намеренно не расширяем — изменение enum требует DDL-
 * миграции, а её цена (пересборка снапшотов drizzle, перекос journal) не
 * покрывается правилом «бонус один раз». Отличимость держится на числах:
 * trial — это `grant` на `TRIAL_CREDIT` (1), реферальный бонус — `grant` на 5;
 * периодические выдачи тарифа — `grant` на 1/30/100 (сетка `plans`);
 * списания — `spend`, возвраты — `refund`, ручные правки — `adjust`.
 * Строка «grant на 5» в текущем коде встречается только здесь.
 *
 * Ограничение правила: если появится третий источник `'grant'` ровно на 5
 * (например, акционная выдача или тариф с `creditsPerPeriod = 5`, или
 * ручная выдача админа на 5 кредитов) — он будет засчитан как рефералка,
 * и тогда правило придётся заменить явным основанием (своей колонкой или
 * новым enum-значением вместе с миграцией). Держать это в уме обязательно:
 * проверка суммы — соглашение, а не ограничение схемы.
 */
const referralBonusEntry = and(
  eq(creditTransactions.reason, 'grant'),
  eq(creditTransactions.delta, REFERRAL_BONUS_CREDITS),
);

/** Сколько бонусных начислений уже есть у аккаунта в журнале. */
async function referralGrantCount(reader: Reader, accountId: string): Promise<number> {
  const rows = await reader
    .select({ value: count() })
    .from(creditTransactions)
    .where(and(eq(creditTransactions.accountId, accountId), referralBonusEntry));
  // Драйвер отдаёт count() как число или строку (int8) — приводим к числу,
  // чтобы сравнение с лимитом не зависело от типа, который вернул postgres.
  return Number(rows[0]?.value ?? 0);
}

/**
 * Начисляет реферальный бонус обеим сторонам — один раз на аккаунт-новичка.
 *
 * Порядок проверок:
 * 1. у новичка уже есть `grant` на бонусную сумму → выходим, повторный verify
 *    или гонка не начисляют второй раз;
 * 2. лимит на пригласившего: счёт его бонусных `grant`-строк, и если их уже
 *    `REFERRAL_BONUS_MAX_PER_ACCOUNT` — пригласивший не получает ничего,
 *    новичок получает всегда (решение раздела 6.2 аудита).
 *
 * Идемпотентность здесь — страховка: сам вход в функцию защищён сверху
 * (claim verify-токена — атомарный `UPDATE ... WHERE used_at IS NULL RETURNING`,
 * а OAuth-регистрация проходит одной транзакцией), но правило «раз в жизни»
 * не должно держаться на аккуратности вызывающих кодов.
 *
 * Оговорка про лимит: счёт не под блокировкой, поэтому два параллельных
 * подтверждения разных новичков при одном пригласившем могут оба пройти
 * проверку и дать +1 сверх лимита. Строгость потребовала бы advisory lock —
 * цена: блокировка на каждом verify; перебор в одну выдачу мы считаем
 * приемлемым, масштабируется абьюз лимитом регистраций по IP.
 */
export async function grantReferralBonusTx(
  tx: Transaction,
  input: { readonly accountId: string; readonly referrerAccountId: string },
): Promise<ReferralBonusGrant> {
  const alreadyForNewcomer = await referralGrantCount(tx, input.accountId);
  if (alreadyForNewcomer > 0) {
    return { granted: false, referrerBonus: 0 };
  }

  const alreadyForReferrer = await referralGrantCount(tx, input.referrerAccountId);
  const referrerBonus =
    alreadyForReferrer < REFERRAL_BONUS_MAX_PER_ACCOUNT ? REFERRAL_BONUS_CREDITS : 0;

  // Баланс и журнал — одной транзакцией с вызывающим кодом: расход между
  // `accounts.credits` и `credit_transactions` — это спор о кредитах без следов.
  await tx
    .update(accounts)
    .set({ credits: sql`${accounts.credits} + ${REFERRAL_BONUS_CREDITS}` })
    .where(eq(accounts.id, input.accountId));
  await tx
    .insert(creditTransactions)
    .values({ accountId: input.accountId, delta: REFERRAL_BONUS_CREDITS, reason: 'grant' });

  if (referrerBonus > 0) {
    await tx
      .update(accounts)
      .set({ credits: sql`${accounts.credits} + ${referrerBonus}` })
      .where(eq(accounts.id, input.referrerAccountId));
    await tx
      .insert(creditTransactions)
      .values({ accountId: input.referrerAccountId, delta: referrerBonus, reason: 'grant' });
  }

  return { granted: true, referrerBonus };
}
