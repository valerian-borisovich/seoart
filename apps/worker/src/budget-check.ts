/**
 * Одноразовая живая проверка бюджетной связки (не тест, запуск руками):
 * реальный SQL репозитория + чистое решение по аккаунту из dev-базы.
 *
 *   docker compose -f docker-compose.dev.yml run --rm --no-deps worker \
 *     sh -c 'cd /app/apps/worker && pnpm exec tsx src/budget-check.ts <accountId>'
 *
 * Сети в OpenRouter не касается: здесь только Postgres и арифметика.
 */

import { getDb } from '@seoart/db';
import { getEnv } from '@seoart/shared';
import { budgetDecision, expectedArticleClientUsd } from './budget';
import { createRepository } from './repository';

async function main(): Promise<void> {
  const accountId =
    process.argv[2] ?? '66154a54-e142-41de-b190-c5ce1f3f0ed6';
  const env = getEnv();
  const db = getDb();
  const repo = createRepository(db);

  try {
    const budget = await repo.accountBudget(accountId);
    if (budget === null) {
      console.log(`аккаунт ${accountId} не найден`);
      return;
    }
    const expected = await repo.expectedArticleCost(accountId);
    const expectedClientUsd = expectedArticleClientUsd(
      expected.medianClientUsd,
      env.CLIENT_MARKUP_PERCENT,
    );
    const decision = budgetDecision({
      budgetUsd: budget.budgetUsd,
      spentUsd: budget.spentUsd,
      expectedClientUsd,
      policy: budget.policy,
    });

    console.log(
      JSON.stringify(
        {
          accountId,
          budgetUsd: budget.budgetUsd,
          spentUsd: budget.spentUsd,
          policy: budget.policy,
          periodStart: budget.periodStart.toISOString(),
          expected: {
            medianClientUsd: expected.medianClientUsd,
            sampleSize: expected.sampleSize,
          },
          expectedClientUsd,
          markupPercent: env.CLIENT_MARKUP_PERCENT,
          freeModels: { strong: env.FREE_MODEL_STRONG, fast: env.FREE_MODEL_FAST },
          decision,
        },
        null,
        2,
      ),
    );
  } finally {
    await db.$client.end({ timeout: 1 });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
