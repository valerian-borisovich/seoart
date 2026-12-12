import { index, integer, pgTable, text, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { plans } from './billing';
import { timestamptz, timestamps } from './common';
import { budgetPolicy, emailTokenKind, userRole } from './enums';

/**
 * Клиент: владелец проектов, кредитов и подписки.
 * Все права проверяются по account_id (раздел 7 дизайна).
 */
export const accounts = pgTable('accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  planId: text('plan_id').references(() => plans.id, { onDelete: 'set null' }),
  credits: integer('credits').notNull().default(0),
  /**
   * Политика при исчерпании денежного бюджета (`plans.budget_usd`):
   * `free` — дорабатывать на бесплатных моделях, `pause` — не ставить задачи
   * в очередь. Значение меняет админка; по умолчанию мягкий режим, чтобы
   * перерасход бюджета не останавливал клиента молча.
   */
  budgetPolicy: budgetPolicy('budget_policy').notNull().default('free'),
  trialUsedAt: timestamptz('trial_used_at'),
  /**
   * Персональный реферальный код: 8 символов алфавита `A–Z0–9`
   * (`REFERRAL_CODE_LENGTH` и `REFERRAL_CODE_ALPHABET` в `@seoart/auth`).
   *
   * Значение выдаёт `registerAccount` — и только он: у колонки нет
   * `$defaultFn`, чтобы генерация осталась в одном месте вместе с проверкой
   * занятости. Аккаунт без кода — ошибка вставки, а не молча NULL: код
   * участвует в чужих начислениях и обязан быть у каждого.
   */
  referralCode: text('referral_code').notNull().unique(),
  /**
   * Кто пригласил аккаунт — аккаунт же, а не человек: кредиты принадлежат
   * аккаунту. NULL — пришли сами или код не распознан. Удалив пригласившего,
   * приглашение не переписываем: `set null` лишь снимает вешалку, бонус
   * остаётся в журнале `credit_transactions`.
   */
  referredBy: uuid('referred_by').references((): AnyPgColumn => accounts.id, {
    onDelete: 'set null',
  }),
  ...timestamps(),
});

/** Учётная запись человека. Один пользователь принадлежит одному аккаунту. */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  accountId: uuid('account_id')
    .notNull()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRole('role').notNull().default('owner'),
  emailVerifiedAt: timestamptz('email_verified_at'),
  ...timestamps(),
});

/**
 * Сессия входа. Храним не сам токен, а его хэш: утечка таблицы
 * не должна давать доступ к аккаунтам.
 */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamptz('expires_at').notNull(),
    ...timestamps(),
  },
  (table) => [index('sessions_token_hash_idx').on(table.tokenHash)],
);

/** Одноразовые токены писем: подтверждение почты и сброс пароля. */
export const emailTokens = pgTable(
  'email_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: emailTokenKind('kind').notNull(),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    usedAt: timestamptz('used_at'),
    ...timestamps(),
  },
  (table) => [index('email_tokens_token_hash_idx').on(table.tokenHash)],
);
