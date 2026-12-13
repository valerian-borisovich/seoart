import { pgEnum } from 'drizzle-orm/pg-core';

/** Роль пользователя в аккаунте. */
export const userRole = pgEnum('user_role', ['owner', 'admin']);

/** Назначение токена из письма. */
export const emailTokenKind = pgEnum('email_token_kind', ['verify', 'reset']);

/**
 * Провайдер внешнего входа: чей именно id лежит в
 * `user_identities.provider_user_id`. Первая волна — Google и GitHub; Apple
 * добавят вместе с его client secret (JWT, перевыпуск раз в полгода).
 *
 * Значений ровно два намеренно: enum — это договор с кодом, и пустой список
 * «провайдеров, которых ещё не обкатали» только создаёт иллюзию поддержки.
 */
export const authProvider = pgEnum('auth_provider', ['google', 'github']);

/** Агент пишет статьи сам или ждёт подтверждения. */
export const projectMode = pgEnum('project_mode', ['review', 'autopilot']);

/** Стадии обработки сайта проекта. */
export const projectStatus = pgEnum('project_status', [
  'new',
  'crawling',
  'ready',
  'error',
]);

/** Интент ключевого запроса. */
export const keywordIntent = pgEnum('keyword_intent', [
  'informational',
  'commercial',
  'transactional',
  'navigational',
]);

/** Откуда взялась категория таксономии. */
export const taxonomySource = pgEnum('taxonomy_source', [
  'manual',
  'generated',
]);

/** Откуда взялась страница Link Hub. */
export const linkHubSource = pgEnum('link_hub_source', [
  'sitemap',
  'gsc',
  'manual',
]);

/** Откуда взят headline: вручную, из Headlines API или сгенерирован. */
export const headlineSource = pgEnum('headline_source', [
  'manual',
  'api',
  'generated',
]);

/** Судьба headline: в плане, использован, пропущен. */
export const headlineStatus = pgEnum('headline_status', [
  'planned',
  'used',
  'skipped',
]);

/** Откуда взялся ключевик. */
export const keywordSource = pgEnum('keyword_source', [
  'ddg',
  'suggest',
  'sitemap',
  'manual',
]);

/** Судьба идеи: в плане, статья написана, идея отложена. */
export const ideaStatus = pgEnum('idea_status', ['planned', 'used', 'skipped']);

/** Жизненный цикл статьи. */
export const articleStatus = pgEnum('article_status', [
  'planned',
  'generating',
  'review',
  'ready',
  'published',
  'failed',
]);

/** Шаг пайплайна генерации (раздел 8 дизайна). */
export const pipelineStep = pgEnum('pipeline_step', [
  'crawl',
  'research',
  'outline',
  'write',
  'fact-check',
  'internal-links',
  'cover-image',
  'meta',
]);

/** Результат запуска шага. */
export const stepStatus = pgEnum('step_status', [
  'running',
  'succeeded',
  'failed',
]);

/** Основание движения кредитов. */
export const creditReason = pgEnum('credit_reason', [
  'grant',
  'spend',
  'refund',
  'adjust',
]);

/** Состояние подписки в платёжном провайдере. */
export const subscriptionStatus = pgEnum('subscription_status', [
  'active',
  'past_due',
  'canceled',
  'incomplete',
]);

/**
 * О чём транзакция биллинга: зачисление кредитов или выдача/продление
 * лицензии (плана). См. `billing_transactions`.
 */
export const billingTransactionKind = pgEnum('billing_transaction_kind', [
  'credits',
  'plan',
]);

/**
 * Судьба транзакции биллинга.
 *
 * `pending` — событие есть, деньги ещё не выданы: неразобранный webhook или
 * ручная заявка, которую оператор подтвердит руками. `completed` — применено.
 * `rejected` — оператор отказал. `duplicate` — такой платёж уже учтён,
 * начислять второй раз нельзя.
 */
export const billingTransactionStatus = pgEnum('billing_transaction_status', [
  'pending',
  'completed',
  'rejected',
  'duplicate',
]);

/** Откуда взялась транзакция биллинга: провайдер сам или админ. */
export const billingTransactionSource = pgEnum('billing_transaction_source', [
  'webhook',
  'manual',
]);

/**
 * Что делать, когда денежный бюджет тарифа исчерпан.
 *
 * `free` — продолжить на бесплатных моделях (`FREE_MODEL_STRONG`/`FREE_MODEL_FAST`):
 * статья дописывается, деньги не тратятся, кредит за статью списывается так же.
 * `pause` — жёсткая пауза: задачи не ставятся в очередь, пока клиент не купит
 * кредиты или не дождётся нового периода. Выбор за админкой (`accounts.budget_policy`).
 */
export const budgetPolicy = pgEnum('budget_policy', ['free', 'pause']);
