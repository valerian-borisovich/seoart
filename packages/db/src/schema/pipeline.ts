import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  numeric,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { accounts } from './accounts';
import { articles } from './articles';
import { timestamptz, timestamps } from './common';
import { pipelineStep, stepStatus } from './enums';
import { projects } from './projects';

/**
 * Запуск одного шага пайплайна у одной статьи.
 * attempt растёт при ретраях, поэтому запись о каждом попытке сохраняется:
 * по ней видно, где пайплайн падает стабильно.
 */
export const stepRuns = pgTable(
  'step_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    articleId: uuid('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    step: pipelineStep('step').notNull(),
    attempt: integer('attempt').notNull().default(1),
    status: stepStatus('status').notNull().default('running'),
    error: text('error'),
    startedAt: timestamptz('started_at').notNull().defaultNow(),
    finishedAt: timestamptz('finished_at'),
    ...timestamps(),
  },
  (table) => [
    unique('step_runs_article_id_step_attempt_key').on(
      table.articleId,
      table.step,
      table.attempt,
    ),
  ],
);

/**
 * Журнал обращений к моделям — по нему считаются затраты и списание кредитов.
 * step здесь обычный text, а не enum: шаг может прийти из чужой очереди,
 * и падать из-за нового имени шага в логе затрат не нужно.
 */
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    articleId: uuid('article_id').references(() => articles.id, {
      onDelete: 'set null',
    }),
    step: text('step'),
    model: text('model').notNull(),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 })
      .notNull()
      .default(sql`0`),
    /**
     * Цена для клиента за этот вызов: `cost_usd` + наценка сверху
     * (`clientCostUsd` в `@seoart/shared`). Храним посчитанное, а не выводим
     * на лету: отчёт по истории не должен меняться, когда в админке поменяют
     * `CLIENT_MARKUP_PERCENT`. У бесплатных моделей (`:free`) всегда 0.
     */
    clientCostUsd: numeric('client_cost_usd', { precision: 12, scale: 6 })
      .notNull()
      .default(sql`0`),
    /**
     * Наценка в процентах, с которой посчитана `client_cost_usd`. Без неё строку
     * нельзя пересчитать или объяснить клиенту: 20% от чего — видно только из
     * снимка. 0 по умолчанию — строки, записанные до появления наценки.
     */
    markupPercent: integer('markup_percent').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    index('llm_calls_account_id_created_at_idx').on(
      table.accountId,
      table.createdAt,
    ),
  ],
);
