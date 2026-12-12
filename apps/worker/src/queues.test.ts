import type { Job } from 'bullmq';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { PipelineDeps, StepName } from '@seoart/agents';

import {
  ARTICLE_JOB_NAME,
  articleJobId,
  createArticleGenerateProcessor,
  enqueueArticleGenerate,
  JOB_ATTEMPTS,
  PING_JOB_NAME,
  QUEUE_NAMES,
  processPing,
  type ArticleGenerateJobData,
  type ArticleGenerateJobResult,
  type PingJobData,
  type PingJobResult,
} from './queues';
import type { DepsOptions } from './deps';
import type { ArticleGeneratePorts } from './generate';
import type { GenerationRepository } from './repository';

/**
 * Задача для обработчика: `processPing` читает только `job.data`, поэтому
 * живое соединение с Redis не нужно — Redis проверяется отдельным прогоном
 * `pnpm --filter @seoart/worker enqueue:ping`.
 */
function fakeJob(data: PingJobData): Job<PingJobData, PingJobResult> {
  return { data } as unknown as Job<PingJobData, PingJobResult>;
}

const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

afterAll(() => {
  log.mockRestore();
});

describe('очереди воркера', () => {
  it('имена очередей с префиксом проекта', () => {
    expect(QUEUE_NAMES.ping).toBe('seoart:ping');
    expect(PING_JOB_NAME).toBe('ping');
    expect(JOB_ATTEMPTS).toBeGreaterThan(1);
  });

  it('processPing возвращает сообщение обратно', async () => {
    const job = fakeJob({ message: 'hello', sentAt: new Date().toISOString() });

    await expect(processPing(job)).resolves.toEqual({ ok: true, echoed: 'hello' });
    expect(log.mock.calls.at(-1)?.[0]).toContain('ping: hello');
  });

  it('задержка считается только по корректному ISO-времени', async () => {
    await processPing(fakeJob({ message: 'now', sentAt: new Date().toISOString() }));
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/latency \d+ms/);

    await processPing(fakeJob({ message: 'broken', sentAt: 'не дата' }));
    expect(log.mock.calls.at(-1)?.[0]).toContain('latency n/a');
  });
});

/* -------------------------------------------------------------------------- */
/*                         Очередь генерации статьи                           */
/* -------------------------------------------------------------------------- */

/** Репозиторий-заглушка: «статьи нет», остальные методы ничего не делают. */
function emptyRepo(): GenerationRepository {
  const noop = async (): Promise<void> => undefined;
  return {
    loadArticle: async () => null,
    loadRelatedArticles: async () => [],
    markGenerating: noop,
    startStepRun: noop,
    finishStepRun: noop,
    insertLlmCalls: noop,
    nextVersionNumber: async () => 1,
    insertVersion: async () => ({ id: 'version-1', version: 1 }),
    finalizeArticle: noop,
    markFailed: noop,
    refundCredit: async () => false,
  };
}

/** Репозиторий со статьёй в статусе generating: прогон действительно начнётся. */
function repoWithArticle(): GenerationRepository {
  return {
    ...emptyRepo(),
    loadArticle: async () => ({
      articleId: 'a-1',
      projectId: 'p-1',
      accountId: 'acc-1',
      slug: 'zagolovok',
      title: 'Заголовок',
      status: 'generating',
      mode: 'review',
      projectName: 'Проект',
      siteUrl: 'https://example.com',
      language: 'ru',
      ideaId: null,
      ideaTitle: null,
      angle: null,
      keyword: null,
    }),
  };
}

function fakePorts(
  run: NonNullable<ArticleGeneratePorts['runPipeline']>,
  repo: GenerationRepository,
): ArticleGeneratePorts {
  return {
    repo,
    buildDeps: (): PipelineDeps => ({}) as PipelineDeps,
    modelLabel: (step: StepName) => step,
    runPipeline: run,
    log: () => undefined,
    errorLog: () => undefined,
  };
}

function fakeGenerateJob(
  data: ArticleGenerateJobData,
  opts: { attemptsMade?: number; attempts?: number },
): Job<ArticleGenerateJobData, ArticleGenerateJobResult> {
  return {
    data,
    attemptsMade: opts.attemptsMade ?? 0,
    opts: { attempts: opts.attempts },
  } as unknown as Job<ArticleGenerateJobData, ArticleGenerateJobResult>;
}

const failingRun =
  (message: string): NonNullable<ArticleGeneratePorts['runPipeline']> =>
  async () => {
    throw new Error(message);
  };

/**
 * Успешный прогон: артефакты минимальны, но достаточны, чтобы обработчик создал
 * версию (`meta` + текст) и вернул `generated`.
 */
function succeedingRun(): NonNullable<ArticleGeneratePorts['runPipeline']> {
  return async () => ({
    artifacts: {
      'internal-links': {
        markdown: 'Текст',
        links: [],
        sourcesSectionAdded: false,
      },
      meta: {
        headline: 'Заголовок',
        metaTitle: 'Заголовок',
        metaDescription: 'Описание',
        metaKeywords: [],
        tags: [],
        slug: 'zagolovok',
        readingTimeMin: 1,
        words: 10,
        html: '<p>Текст</p>',
      },
    },
    executed: ['write'],
    reused: [],
    skipped: [],
    usage: [],
    costUsd: 0,
    durationMs: 1,
  });
}

describe('очередь генерации статьи', () => {
  it('имя очереди и имя задачи — из общих констант', () => {
    expect(QUEUE_NAMES.articleGenerate).toBe('seoart:article.generate');
    expect(ARTICLE_JOB_NAME).toBe('generate');
  });

  it('jobId детерминирован из articleId: повторная постановка — та же задача', () => {
    expect(articleJobId('a-1')).toBe('generate-a-1');
    expect(articleJobId('a-1')).toBe(articleJobId('a-1'));
    expect(articleJobId('a-2')).not.toBe(articleJobId('a-1'));
  });

  it('статьи нет, попытки есть — процессор бросает, BullMQ повторит задачу', async () => {
    const processor = createArticleGenerateProcessor(
      fakePorts(failingRun('до модели дело не дошло'), emptyRepo()),
    );

    // Раньше эта ветка возвращала `skipped`, и статья оставалась в `generating`
    // навсегда: «статьи нет» на первой попытке — почти всегда чтение, не
    // успевшее за записью.
    await expect(
      processor(
        fakeGenerateJob({ articleId: 'a-1', projectId: 'p-1' }, { attemptsMade: 0, attempts: 3 }),
        '',
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('статьи нет на последней попытке — skipped: удалённую статью не повторяем', async () => {
    const processor = createArticleGenerateProcessor(
      fakePorts(failingRun('до модели дело не дошло'), emptyRepo()),
    );

    await expect(
      processor(
        fakeGenerateJob({ articleId: 'a-1', projectId: 'p-1' }, { attemptsMade: 2, attempts: 3 }),
        '',
      ),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'not_found' });
  });

  it('чужой проект статьи — skipped, провайдеры не дёргаются', async () => {
    const processor = createArticleGenerateProcessor(
      fakePorts(failingRun('не должно вызываться'), repoWithArticle()),
    );

    await expect(
      processor(fakeGenerateJob({ articleId: 'a-1', projectId: 'ДРУГОЙ' }, {}), ''),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'project_mismatch' });
  });

  it('freeOnly из задачи доходит до провайдеров: статья пишется бесплатными моделями', async () => {
    const buildDeps = vi.fn(
      (_language: string, _options: DepsOptions): PipelineDeps => ({}) as PipelineDeps,
    );
    const processor = createArticleGenerateProcessor({
      ...fakePorts(succeedingRun(), repoWithArticle()),
      buildDeps,
    });

    await expect(
      processor(fakeGenerateJob({ articleId: 'a-1', projectId: 'p-1', freeOnly: true }, {}), ''),
    ).resolves.toMatchObject({ status: 'generated' });

    expect(buildDeps.mock.calls[0]?.[1]).toEqual({ freeOnly: true });
  });

  it('провал до исчерпания попыток бросает исключение — BullMQ повторит задачу', async () => {
    const processor = createArticleGenerateProcessor(
      fakePorts(failingRun('модель недоступна'), repoWithArticle()),
    );

    await expect(
      processor(
        fakeGenerateJob({ articleId: 'a-1', projectId: 'p-1' }, { attemptsMade: 0, attempts: 3 }),
        '',
      ),
    ).rejects.toThrow(/попытка 1\/3/);
  });

  it('номер попытки для обработчика = attemptsMade + 1', async () => {
    const processor = createArticleGenerateProcessor(
      fakePorts(failingRun('модель недоступна'), repoWithArticle()),
    );

    await expect(
      processor(
        fakeGenerateJob({ articleId: 'a-1', projectId: 'p-1' }, { attemptsMade: 1, attempts: 3 }),
        '',
      ),
    ).rejects.toThrow(/попытка 2\/3/);
  });

  it('последняя попытка тоже бросает: задача остаётся видимой в failed', async () => {
    const processor = createArticleGenerateProcessor(
      fakePorts(failingRun('модель недоступна'), repoWithArticle()),
    );

    await expect(
      processor(
        fakeGenerateJob({ articleId: 'a-1', projectId: 'p-1' }, { attemptsMade: 2, attempts: 3 }),
        '',
      ),
    ).rejects.toThrow(/провал/);
  });
});

/* -------------------------------------------------------------------------- */
/*                        Постановка задачи в очередь                         */
/* -------------------------------------------------------------------------- */

type GenerateQueueParam = Parameters<typeof enqueueArticleGenerate>[0];

/**
 * Очередь-заглушка: состояние существующей задачи задаётся из теста.
 * `'throws'` — задачи нет (BullMQ бросает на отсутствующем id).
 */
function fakeQueue(state: string) {
  const add = vi.fn(async (_name: string, _data: unknown, opts: { jobId?: string }) => ({
    id: opts?.jobId ?? 'auto-id',
  }));
  const remove = vi.fn(async () => undefined);
  const getJobState = vi.fn(async () => {
    if (state === 'throws') {
      throw new Error('NotFoundKey');
    }
    return state;
  });
  const getJob = vi.fn(async () => ({ remove }) as unknown);
  const queue = { add, getJobState, getJob } as unknown as GenerateQueueParam;
  return { queue, add, remove };
}

describe('постановка задачи генерации в очередь', () => {
  it('задача уже в работе — дубль не ставим', async () => {
    const { queue, add } = fakeQueue('active');

    await expect(
      enqueueArticleGenerate(queue, { articleId: 'a-1', projectId: 'p-1' }),
    ).resolves.toEqual({ jobId: 'generate-a-1', outcome: 'already-queued' });
    expect(add).not.toHaveBeenCalled();
  });

  it('прошлая задача в failed — сначала удаляем, потом ставим', async () => {
    const { queue, add, remove } = fakeQueue('failed');

    await expect(
      enqueueArticleGenerate(queue, { articleId: 'a-1', projectId: 'p-1' }),
    ).resolves.toEqual({ jobId: 'generate-a-1', outcome: 'queued' });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('задачи нет — ставим сразу, jobId/attempts/delay уходят в опции', async () => {
    const { queue, add } = fakeQueue('throws');

    await expect(
      enqueueArticleGenerate(
        queue,
        { articleId: 'a-1', projectId: 'p-1', attempts: 1 },
        { delayMs: 500 },
      ),
    ).resolves.toEqual({ jobId: 'generate-a-1', outcome: 'queued' });
    expect(add.mock.calls[0]?.[2]).toMatchObject({
      jobId: 'generate-a-1',
      attempts: 1,
      delay: 500,
    });
  });
});
