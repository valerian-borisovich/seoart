/**
 * Ставит в очередь `seoart:article.generate` задачу для уже существующей статьи.
 *
 *   docker compose -f docker-compose.dev.yml run --rm --no-deps worker \
 *     pnpm --filter @seoart/worker enqueue:generate -- <articleId> [--attempts 3] [--free-only]
 *
 * Нужен для ручного перезапуска («сгенерируй эту статью заново») и для проверки
 * связки «Redis → воркер → база» на конкретной статье: `jobId` детерминирован
 * из `articleId`, поэтому повторный запуск не создаёт вторую задачу.
 *
 * `--free-only` ставит задачу в режиме бесплатных моделей — так же, как это
 * делает планировщик при исчерпанном денежном бюджете тарифа.
 *
 * `projectId` берётся из базы, а не из аргументов: обработчик сверяет его со
 * статьёй, и рука, которая печатает два uuid подряд, — лишний источник правды.
 */

import { getDb } from '@seoart/db';
import { createRepository } from './repository';
import {
  createArticleGenerateQueue,
  enqueueArticleGenerate,
  type ArticleGenerateJobData,
} from './queues';

/** `--attempts 2` → 2; не задано → undefined (возьмёт default очереди). */
function parseAttempts(argv: readonly string[]): number | undefined {
  const index = argv.indexOf('--attempts');
  if (index < 0) {
    return undefined;
  }
  const raw = argv[index + 1];
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(value) && value >= 1 ? value : undefined;
}

/** Флаг `--free-only`: только бесплатные модели, как при исчерпанном бюджете. */
function parseFreeOnly(argv: readonly string[]): boolean {
  return argv.includes('--free-only');
}

function parseArticleId(argv: readonly string[]): string | undefined {
  return argv.find((argument) => !argument.startsWith('--'));
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const articleId = parseArticleId(argv);
  if (articleId === undefined) {
    throw new Error('нужен articleId: pnpm --filter @seoart/worker enqueue:generate -- <articleId>');
  }

  const db = getDb();
  try {
    const article = await createRepository(db).loadArticle(articleId);
    if (article === null) {
      throw new Error(`статья ${articleId} не найдена — сначала создайте её (планировщик или INSERT)`);
    }

    const attempts = parseAttempts(argv);
    const freeOnly = parseFreeOnly(argv);
    const data: ArticleGenerateJobData = {
      articleId,
      projectId: article.projectId,
      ...(attempts === undefined ? {} : { attempts }),
      ...(freeOnly ? { freeOnly: true } : {}),
    };

    const queue = createArticleGenerateQueue();
    try {
      const enqueued = await enqueueArticleGenerate(queue, data);
      console.log(
        `${enqueued.outcome === 'queued' ? 'queued' : 'already-queued'} ${enqueued.jobId} ` +
          `article=${articleId} project=${article.projectId} status=${article.status} ` +
          `models=${freeOnly ? 'free-only' : 'default'}`,
      );
    } finally {
      await queue.close();
    }
  } finally {
    await db.$client.end({ timeout: 1 });
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
