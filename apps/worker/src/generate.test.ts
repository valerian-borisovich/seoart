/**
 * Тесты обработчика генерации.
 *
 * Ни базы, ни сети, ни ключей: вместо репозитория — шпион, который помнит
 * вызовы, вместо `runPipeline` — функция, возвращающая готовые артефакты или
 * бросающая ошибку. Проверяется ровно то, что должно оставаться за спиной
 * пайплайна: решение о запуске, журнал шагов, версия, статус и кредит.
 */

import { describe, expect, it, vi } from 'vitest';
import type {
  LlmUsage,
  PipelineArtifacts,
  PipelineContext,
  PipelineDeps,
  PipelineRunResult,
  StepName,
} from '@seoart/agents';
import { AppError } from '@seoart/shared';

import type { DepsOptions } from './deps';
import { processArticleGenerate, versionContent, type ArticleGeneratePorts } from './generate';
import type { ArticleForGeneration, GenerationRepository, VersionInsert } from './repository';

/** Статья из БД: ровно те поля, которые читает обработчик. */
function fakeArticle(overrides: Partial<ArticleForGeneration> = {}): ArticleForGeneration {
  return {
    articleId: 'article-1',
    projectId: 'project-1',
    accountId: 'account-1',
    slug: 'kak-vybrat-kofemolku',
    title: 'Как выбрать кофемолку',
    status: 'generating',
    mode: 'review',
    projectName: 'Кофейня рога',
    siteUrl: 'https://coffee.example',
    language: 'ru',
    ideaId: 'idea-1',
    ideaTitle: 'Как выбрать кофемолку',
    angle: 'для дома',
    keyword: 'кофемолка',
    ...overrides,
  };
}

/** Записанный вызов репозитория: метод + аргументы. */
interface RepoCall {
  readonly method: string;
  readonly args: readonly unknown[];
}

type RunFn = NonNullable<ArticleGeneratePorts['runPipeline']>;

/** Репозиторий-шпион: помнит все вызовы, БД не нужен. */
function createFakeRepo(article: ArticleForGeneration | null) {
  const calls: RepoCall[] = [];
  const record =
    (method: string) =>
    async (...args: unknown[]): Promise<void> => {
      calls.push({ method, args });
    };

  const repo = {
    loadArticle: vi.fn(async (): Promise<ArticleForGeneration | null> => article),
    loadRelatedArticles: vi.fn(async () => [{ slug: 'kofe-v-dome', title: 'Кофе в доме' }]),
    markGenerating: record('markGenerating'),
    startStepRun: record('startStepRun'),
    finishStepRun: record('finishStepRun'),
    insertLlmCalls: record('insertLlmCalls'),
    nextVersionNumber: vi.fn(async () => 2),
    insertVersion: vi.fn(async (input: VersionInsert) => {
      calls.push({ method: 'insertVersion', args: [input] });
      return { id: 'version-1', version: 2 };
    }),
    finalizeArticle: record('finalizeArticle'),
    markFailed: record('markFailed'),
    refundCredit: vi.fn(async () => {
      calls.push({ method: 'refundCredit', args: [] });
      return true;
    }),
  };

  return { repo: repo as unknown as GenerationRepository, calls };
}

/** Артефакты успешного прогона: только те, что читает воркер. */
function fakeArtifacts(): PipelineArtifacts {
  return {
    outline: {
      title: 'Как выбрать кофемолку',
      targetWords: 1800,
      sections: [{ heading: 'Жернова', thesis: 'Твердость кофе', wordsTarget: 400 }],
      intents: ['informational'],
    },
    'internal-links': {
      markdown: 'Финальный текст со [ссылкой](/blog/kofe-v-dome).',
      links: [{ url: '/blog/kofe-v-dome', anchor: 'ссылкой', kind: 'internal' }],
      sourcesSectionAdded: true,
    },
    'cover-image': {
      key: 'covers/project-1/kak-vybrat-kofemolku-9f2c1a.png',
      url: 'http://localhost:3000/media/covers/project-1/kak-vybrat-kofemolku-9f2c1a.png',
      mime: 'image/png',
      prompt: 'кофемолка на столе',
      model: 'image-model',
      bytes: 10,
      width: 1536,
      height: 1024,
    },
    meta: {
      headline: 'Как выбрать кофемолку',
      metaTitle: 'Как выбрать кофемолку для дома',
      metaDescription: 'Разбираем жернова, мощность и цену.',
      metaKeywords: ['кофемолка', 'жернова'],
      tags: ['кофе'],
      slug: 'kak-vybrat-kofemolku',
      readingTimeMin: 7,
      words: 1800,
      html: '<p>Финальный текст</p>',
    },
  };
}

function fakeResult(artifacts: PipelineArtifacts): PipelineRunResult {
  return {
    artifacts,
    executed: ['crawl', 'outline', 'write', 'meta'],
    reused: [],
    skipped: ['cover-image'],
    usage: [{ promptTokens: 1000, completionTokens: 500, costUsd: 0.0125 }],
    costUsd: 0.0125,
    durationMs: 4200,
  };
}

const succeedWith = (artifacts: PipelineArtifacts): RunFn => async () => fakeResult(artifacts);

/** Порты обработчика: шпион вместо базы, бегунок вместо сети. */
function createPorts(article: ArticleForGeneration | null, run: RunFn, extra: Partial<ArticleGeneratePorts> = {}) {
  const { repo, calls } = createFakeRepo(article);
  const logs: string[] = [];
  const ports: ArticleGeneratePorts = {
    repo,
    buildDeps: (): PipelineDeps => ({}) as PipelineDeps,
    modelLabel: (step: StepName) => `model-for-${step}`,
    runPipeline: run,
    now: () => new Date('2026-11-22T10:00:00.000Z'),
    log: (message: string) => logs.push(message),
    errorLog: (message: string) => logs.push(message),
    ...extra,
  };
  return { ports, calls, logs };
}

function methodsOf(calls: readonly RepoCall[]): string[] {
  return calls.map((call) => call.method);
}

function argOf(calls: readonly RepoCall[], method: string): unknown {
  return calls.find((call) => call.method === method)?.args[0];
}

describe('обработчик генерации: решение о запуске', () => {
  it('статьи нет — пропускаем и не трогаем пайплайн', async () => {
    const run = vi.fn(succeedWith(fakeArtifacts()));
    const { ports, calls } = createPorts(null, run);

    const outcome = await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(outcome).toMatchObject({ status: 'skipped', reason: 'not_found' });
    expect(run).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('опубликованная статья не перегенерируется', async () => {
    const run = vi.fn(succeedWith(fakeArtifacts()));
    const { ports, calls } = createPorts(fakeArticle({ status: 'published' }), run);

    const outcome = await processArticleGenerate(
      { articleId: 'article-1', projectId: 'project-1' },
      ports,
    );

    expect(outcome).toMatchObject({
      status: 'skipped',
      reason: 'already_generated',
      articleStatus: 'published',
    });
    expect(run).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('статья в статусе ready тоже не перегенерируется', async () => {
    const { ports } = createPorts(fakeArticle({ status: 'ready' }), succeedWith(fakeArtifacts()));

    await expect(processArticleGenerate({ articleId: 'article-1' }, ports)).resolves.toMatchObject({
      status: 'skipped',
      reason: 'already_generated',
    });
  });

  it('проект задачи не совпадает с проектом статьи — пропускаем', async () => {
    const run = vi.fn(succeedWith(fakeArtifacts()));
    const { ports } = createPorts(fakeArticle(), run);

    const outcome = await processArticleGenerate(
      { articleId: 'article-1', projectId: 'project-OTHER' },
      ports,
    );

    expect(outcome).toMatchObject({ status: 'skipped', reason: 'project_mismatch' });
    expect(run).not.toHaveBeenCalled();
  });

  it('незнакомый статус из БД — не генерируем', async () => {
    const run = vi.fn(succeedWith(fakeArtifacts()));
    const { ports } = createPorts(fakeArticle({ status: 'in_progress' }), run);

    await expect(processArticleGenerate({ articleId: 'article-1' }, ports)).resolves.toMatchObject({
      status: 'skipped',
      reason: 'unknown_status',
    });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('обработчик генерации: «статьи нет» и попытки', () => {
  /** Порты, где статьи нет в базе. */
  function missingArticlePorts() {
    const run = vi.fn(succeedWith(fakeArtifacts()));
    return createPorts(null, run);
  }

  it('попытки ещё есть — бросаем retryable AppError, чтобы BullMQ повторил', async () => {
    const { ports, calls } = missingArticlePorts();

    await expect(
      processArticleGenerate({ articleId: 'article-1', attempt: 1, maxAttempts: 3 }, ports),
    ).rejects.toMatchObject({ name: 'AppError', code: 'not_found' });

    expect(calls).toEqual([]);
  });

  it('предпоследняя попытка тоже повторяется: чтение могло отстать', async () => {
    const { ports } = missingArticlePorts();

    await expect(
      processArticleGenerate({ articleId: 'article-1', attempt: 2, maxAttempts: 3 }, ports),
    ).rejects.toThrowError(/не найдена/);
  });

  it('последняя попытка — штатный skipped, без исключения', async () => {
    const { ports } = missingArticlePorts();

    await expect(
      processArticleGenerate({ articleId: 'article-1', attempt: 3, maxAttempts: 3 }, ports),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'not_found' });
  });

  it('maxAttempts не передан — пропуск сразу: вызывающий код повторять не просил', async () => {
    const { ports } = createPorts(null, vi.fn(succeedWith(fakeArtifacts())));

    await expect(
      processArticleGenerate({ articleId: 'article-1', attempt: 1 }, ports),
    ).resolves.toMatchObject({ status: 'skipped', reason: 'not_found' });
  });

  it('в детали ошибки попадают статья и номер попытки — по ним читают лог очереди', async () => {
    const { ports } = missingArticlePorts();

    await expect(
      processArticleGenerate({ articleId: 'article-1', attempt: 1, maxAttempts: 3 }, ports),
    ).rejects.toMatchObject({
      details: { articleId: 'article-1', attempt: 1, maxAttempts: 3, reason: 'not_found' },
    });
  });

  it('повтор не списывает и не возвращает кредит: до репозитория дело не дошло', async () => {
    const { ports, calls } = missingArticlePorts();

    await expect(
      processArticleGenerate({ articleId: 'article-1', attempt: 1, maxAttempts: 3 }, ports),
    ).rejects.toThrow();
    await processArticleGenerate({ articleId: 'article-1', attempt: 3, maxAttempts: 3 }, ports);

    expect(methodsOf(calls)).toEqual([]);
  });
});

describe('обработчик генерации: успех', () => {
  it('прогон выставляет generating, пишет версию и статус review', async () => {
    const run = vi.fn(succeedWith(fakeArtifacts()));
    const { ports, calls } = createPorts(fakeArticle(), run);

    const outcome = await processArticleGenerate(
      { articleId: 'article-1', projectId: 'project-1' },
      ports,
    );

    expect(outcome).toMatchObject({
      status: 'generated',
      version: 2,
      articleStatus: 'review',
      costUsd: 0.0125,
    });

    const methods = methodsOf(calls);
    expect(methods[0]).toBe('markGenerating');
    expect(methods).toContain('insertVersion');
    expect(methods).toContain('finalizeArticle');
    expect(methods).not.toContain('markFailed');
    expect(methods).not.toContain('refundCredit');

    const context = run.mock.calls[0]?.[0] as PipelineContext;
    expect(context).toMatchObject({
      projectId: 'project-1',
      projectName: 'Кофейня рога',
      siteUrl: 'https://coffee.example',
      language: 'ru',
      articlePath: '/blog/kak-vybrat-kofemolku',
      blogBasePath: '/blog',
      idea: { title: 'Как выбрать кофемолку', angle: 'для дома', keyword: 'кофемолка' },
    });
    expect(context.relatedArticles).toEqual([{ slug: 'kofe-v-dome', title: 'Кофе в доме' }]);
  });

  it('версия: markdown из internal-links, html и меты из meta', async () => {
    const { ports, calls } = createPorts(fakeArticle(), succeedWith(fakeArtifacts()));

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(argOf(calls, 'insertVersion')).toMatchObject({
      articleId: 'article-1',
      markdown: 'Финальный текст со [ссылкой](/blog/kofe-v-dome).',
      html: '<p>Финальный текст</p>',
      metaTitle: 'Как выбрать кофемолку для дома',
      metaDescription: 'Разбираем жернова, мощность и цену.',
      metaKeywords: 'кофемолка, жернова',
      readingTime: 7,
    });
  });

  it('current_version_id выставляется на созданную версию', async () => {
    const { ports, calls } = createPorts(fakeArticle(), succeedWith(fakeArtifacts()));

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(argOf(calls, 'finalizeArticle')).toMatchObject({
      articleId: 'article-1',
      versionId: 'version-1',
      status: 'review',
      publishedAt: null,
    });
  });

  it('autopilot публикует статью и проставляет published_at', async () => {
    const { ports, calls } = createPorts(
      fakeArticle({ mode: 'autopilot' }),
      succeedWith(fakeArtifacts()),
    );

    const outcome = await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(outcome).toMatchObject({ status: 'generated', articleStatus: 'published' });
    expect(argOf(calls, 'finalizeArticle')).toMatchObject({
      status: 'published',
      publishedAt: new Date('2026-11-22T10:00:00.000Z'),
      coverPath: 'http://localhost:3000/media/covers/project-1/kak-vybrat-kofemolku-9f2c1a.png',
    });
  });
});

describe('обработчик генерации: провал и кредит', () => {
  const failRun: RunFn = async (_context, _deps, hooks) => {
    await hooks?.onStepStart?.({ step: 'write', startedAt: '2026-11-22T09:59:00.000Z' });
    const error = new AppError('external_service_error', 'OpenRouter вернул 503');
    await hooks?.onStepFinish?.({
      step: 'write',
      status: 'failed',
      durationMs: 900,
      usage: [],
      error,
    });
    throw error;
  };

  it('не последняя попытка: журнал есть, failed и возврата кредита — нет', async () => {
    const { ports, calls, logs } = createPorts(fakeArticle(), failRun);

    const outcome = await processArticleGenerate(
      { articleId: 'article-1', attempt: 1, maxAttempts: 3 },
      ports,
    );

    expect(outcome).toMatchObject({ status: 'retrying', attempt: 1, maxAttempts: 3 });
    const methods = methodsOf(calls);
    expect(methods).toContain('startStepRun');
    expect(methods).toContain('finishStepRun');
    expect(methods).not.toContain('markFailed');
    expect(methods).not.toContain('refundCredit');
    expect(logs.at(-1)).toContain('повтор');
  });

  it('последняя попытка: failed с текстом ошибки и возвратом кредита', async () => {
    const { ports, calls } = createPorts(fakeArticle(), failRun);

    const outcome = await processArticleGenerate(
      { articleId: 'article-1', attempt: 3, maxAttempts: 3 },
      ports,
    );

    expect(outcome).toMatchObject({ status: 'failed', refunded: true });
    const failed = calls.find((call) => call.method === 'markFailed');
    expect(String(failed?.args[1])).toContain('[external_service_error] OpenRouter вернул 503');
    expect(methodsOf(calls)).toContain('refundCredit');
  });

  it('без maxAttempts провал считается последним: кредит возвращается сразу', async () => {
    const { ports, calls } = createPorts(fakeArticle(), failRun);

    const outcome = await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(outcome).toMatchObject({ status: 'failed', refunded: true });
    expect(methodsOf(calls)).toContain('refundCredit');
  });

  it('провалившийся шаг записывается в step_runs со статусом failed', async () => {
    const { ports, calls } = createPorts(fakeArticle(), failRun);

    await processArticleGenerate({ articleId: 'article-1', attempt: 1, maxAttempts: 2 }, ports);

    expect(argOf(calls, 'startStepRun')).toMatchObject({ step: 'write', attempt: 1 });
    expect(argOf(calls, 'finishStepRun')).toMatchObject({
      step: 'write',
      attempt: 1,
      status: 'failed',
    });
  });
});

describe('журнал шагов и обращений к модели', () => {
  it('шаги идут с номером попытки, usage — в llm_calls с моделью шага', async () => {
    const run: RunFn = async (_context, _deps, hooks) => {
      await hooks?.onStepStart?.({ step: 'research', startedAt: '2026-11-22T09:58:00.000Z' });
      await hooks?.onStepFinish?.({
        step: 'research',
        status: 'succeeded',
        durationMs: 500,
        usage: [{ promptTokens: 120, completionTokens: 30, costUsd: 0.0004 }],
      });
      return fakeResult(fakeArtifacts());
    };
    const { ports, calls } = createPorts(fakeArticle(), run);

    await processArticleGenerate({ articleId: 'article-1', attempt: 2, maxAttempts: 3 }, ports);

    expect(argOf(calls, 'startStepRun')).toMatchObject({
      articleId: 'article-1',
      step: 'research',
      attempt: 2,
    });
    expect(argOf(calls, 'finishStepRun')).toMatchObject({
      step: 'research',
      attempt: 2,
      status: 'succeeded',
      error: null,
    });

    const llmCalls = (argOf(calls, 'insertLlmCalls') ?? []) as Array<Record<string, unknown>>;
    expect(llmCalls).toHaveLength(1);
    expect(llmCalls[0]).toMatchObject({
      accountId: 'account-1',
      projectId: 'project-1',
      articleId: 'article-1',
      step: 'research',
      model: 'model-for-research',
      usage: { promptTokens: 120, completionTokens: 30, costUsd: 0.0004 },
    });
  });
});

describe('клиентская цена в журнале обращений к модели', () => {
  /** Прогон с одним шагом, у которого известная стоимость ответа модели. */
  function runWithUsage(costUsd: number): RunFn {
    return async (_context, _deps, hooks) => {
      await hooks?.onStepFinish?.({
        step: 'write',
        status: 'succeeded',
        durationMs: 100,
        usage: [{ promptTokens: 1000, completionTokens: 250, costUsd }],
      });
      return fakeResult(fakeArtifacts());
    };
  }

  function llmCallRows(calls: readonly RepoCall[]): Array<Record<string, unknown>> {
    return (argOf(calls, 'insertLlmCalls') ?? []) as Array<Record<string, unknown>>;
  }

  it('платная модель: цена клиента = реальная + наценка, наценка подписана', async () => {
    const { ports, calls } = createPorts(fakeArticle(), runWithUsage(0.0004), {
      markupPercent: 20,
    });

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(llmCallRows(calls)[0]).toMatchObject({
      model: 'model-for-write',
      usage: { promptTokens: 1000, completionTokens: 250, costUsd: 0.0004 },
      clientCostUsd: 0.00048,
      markupPercent: 20,
    });
  });

  it('наценка берётся из портов: 0 процентов — цена равна себестоимости', async () => {
    const { ports, calls } = createPorts(fakeArticle(), runWithUsage(0.5), {
      markupPercent: 0,
    });

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(llmCallRows(calls)[0]).toMatchObject({ clientCostUsd: 0.5, markupPercent: 0 });
  });

  it('наценка по умолчанию — 20%, когда порты её не задали', async () => {
    const { ports, calls } = createPorts(fakeArticle(), runWithUsage(1));

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(llmCallRows(calls)[0]).toMatchObject({ clientCostUsd: 1.2, markupPercent: 20 });
  });

  it('бесплатная модель: обе суммы нули, и наценка тоже 0', async () => {
    const { ports, calls } = createPorts(fakeArticle(), runWithUsage(0), {
      modelLabel: () => 'baidu/ernie-5.5-flash-preview:free',
      markupPercent: 20,
    });

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(llmCallRows(calls)[0]).toMatchObject({
      model: 'baidu/ernie-5.5-flash-preview:free',
      clientCostUsd: 0,
      markupPercent: 0,
    });
  });

  it('историческая сумма у :free-модели не превращается в долг клиента', async () => {
    // Провайдер вернул ненулевую стоимость для бесплатной модели — цена всё равно 0.
    const { ports, calls } = createPorts(fakeArticle(), runWithUsage(3.48), {
      modelLabel: () => 'particle-ai/particle-1:free',
    });

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(llmCallRows(calls)[0]).toMatchObject({ clientCostUsd: 0, markupPercent: 0 });
  });

  it('этап без usage не создаёт строк журнала', async () => {
    const run: RunFn = async (_context, _deps, hooks) => {
      await hooks?.onStepFinish?.({ step: 'crawl', status: 'succeeded', durationMs: 10, usage: [] });
      return fakeResult(fakeArtifacts());
    };
    const { ports, calls } = createPorts(fakeArticle(), run);

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(calls.some((call) => call.method === 'insertLlmCalls')).toBe(false);
  });
});

describe('атрибуция модели в llm_calls после fallback', () => {
  /** Прогон с одним шагом и произвольным списком обращений к модели. */
  function runWithRows(usage: readonly LlmUsage[]): RunFn {
    return async (_context, _deps, hooks) => {
      await hooks?.onStepFinish?.({
        step: 'write',
        status: 'succeeded',
        durationMs: 100,
        usage,
      });
      return fakeResult(fakeArtifacts());
    };
  }

  function rowsOf(calls: readonly RepoCall[]): Array<Record<string, unknown>> {
    return (argOf(calls, 'insertLlmCalls') ?? []) as Array<Record<string, unknown>>;
  }

  it('fallback на платную модель: id из ответа провайдера, цена и наценка по нему', async () => {
    // Живой прогон: запрошена бесплатная сильная модель, ответила платная
    // запасная. Строка обязана остаться под платной — иначе биллинг её обнулит.
    const { ports, calls } = createPorts(
      fakeArticle(),
      runWithRows([
        {
          promptTokens: 11_024,
          completionTokens: 6_811,
          costUsd: 0.005464,
          model: 'deepseek/deepseek-v4.1-flash-1017',
        },
      ]),
      {
        modelLabel: () => 'baidu/ernie-5.5-flash-preview:free',
        markupPercent: 20,
      },
    );

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    const rows = rowsOf(calls);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      model: 'deepseek/deepseek-v4.1-flash-1017',
      usage: { promptTokens: 11_024, completionTokens: 6_811, costUsd: 0.005464 },
      clientCostUsd: 0.006557,
      markupPercent: 20,
    });
  });

  it('fallback на бесплатную модель: цену обнуляет реально ответившая модель, а не подпись шага', async () => {
    // Обратная ситуация: шаги запрошены платные, ответила бесплатная запасная.
    const { ports, calls } = createPorts(
      fakeArticle(),
      runWithRows([
        { promptTokens: 900, completionTokens: 100, costUsd: 0, model: 'particle-ai/particle-1:free' },
      ]),
      { modelLabel: () => 'anthropic/claude-sonnet-4.5', markupPercent: 20 },
    );

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(rowsOf(calls)[0]).toMatchObject({
      model: 'particle-ai/particle-1:free',
      clientCostUsd: 0,
      markupPercent: 0,
    });
  });

  it('учёт без model — прежний fallback на подпись шага (обратная совместимость)', async () => {
    const { ports, calls } = createPorts(
      fakeArticle(),
      runWithRows([{ promptTokens: 1000, completionTokens: 250, costUsd: 0.5 }]),
      { modelLabel: () => 'baidu/ernie-5.5-flash-preview:free', markupPercent: 20 },
    );

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(rowsOf(calls)[0]).toMatchObject({
      model: 'baidu/ernie-5.5-flash-preview:free',
      clientCostUsd: 0,
      markupPercent: 0,
    });
  });

  it('несколько обращений в одном шаге: у каждой строки своя модель и своя цена', async () => {
    const { ports, calls } = createPorts(
      fakeArticle(),
      runWithRows([
        { promptTokens: 1000, completionTokens: 250, costUsd: 0.001, model: 'deepseek/deepseek-v4.1-flash-1017' },
        { promptTokens: 200, completionTokens: 50, costUsd: 0, model: 'recursive/flint-v1.0:free' },
        { promptTokens: 10, completionTokens: 5, costUsd: 0.25 },
      ]),
      { modelLabel: () => 'model-for-write', markupPercent: 20 },
    );

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    const rows = rowsOf(calls);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      model: 'deepseek/deepseek-v4.1-flash-1017',
      clientCostUsd: 0.0012,
      markupPercent: 20,
    });
    expect(rows[1]).toMatchObject({
      model: 'recursive/flint-v1.0:free',
      clientCostUsd: 0,
      markupPercent: 0,
    });
    expect(rows[2]).toMatchObject({
      model: 'model-for-write',
      clientCostUsd: 0.3,
      markupPercent: 20,
    });
  });

  it('подпись шага запрашивается один раз, даже когда в шаге несколько вызовов модели', async () => {
    const modelLabel = vi.fn((): string => 'model-for-write');
    const { ports } = createPorts(
      fakeArticle(),
      runWithRows([
        { promptTokens: 10, completionTokens: 5, costUsd: 0.01, model: 'a/one' },
        { promptTokens: 10, completionTokens: 5, costUsd: 0.01, model: 'b/two' },
      ]),
      { modelLabel },
    );

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(modelLabel).toHaveBeenCalledTimes(1);
  });
});

describe('freeOnly: режим бесплатных моделей из задачи', () => {
  it('провайдеры и подпись модели получают freeOnly из входных данных', async () => {
    const buildDeps = vi.fn(
      (_language: string, _options: DepsOptions): PipelineDeps => ({}) as PipelineDeps,
    );
    const modelLabel = vi.fn(
      (step: StepName, options: DepsOptions): string =>
        options.freeOnly ? 'baidu/ernie-5.5-flash-preview:free' : `paid-${step}`,
    );
    // Шаг с usage: только тогда обработчик зовёт `modelLabel` и пишет журнал.
    const run: RunFn = async (_context, _deps, hooks) => {
      await hooks?.onStepFinish?.({
        step: 'write',
        status: 'succeeded',
        durationMs: 10,
        usage: [{ promptTokens: 10, completionTokens: 5, costUsd: 0.001 }],
      });
      return fakeResult(fakeArtifacts());
    };
    const { ports, calls } = createPorts(fakeArticle(), run, { buildDeps, modelLabel });

    await processArticleGenerate({ articleId: 'article-1', freeOnly: true }, ports);

    expect(buildDeps.mock.calls[0]?.[1]).toEqual({ freeOnly: true });
    expect(modelLabel.mock.calls[0]?.[1]).toEqual({ freeOnly: true });
    const rows = (argOf(calls, 'insertLlmCalls') ?? []) as Array<Record<string, unknown>>;
    expect(rows[0]?.['model']).toBe('baidu/ernie-5.5-flash-preview:free');
    // Бесплатная модель: ни клиентской цены, ни наценки в журнале.
    expect(rows[0]).toMatchObject({ clientCostUsd: 0, markupPercent: 0 });
  });

  it('без флага режим обычный: freeOnly=false уходит в провайдеры явно', async () => {
    const buildDeps = vi.fn(
      (_language: string, _options: DepsOptions): PipelineDeps => ({}) as PipelineDeps,
    );
    const { ports } = createPorts(fakeArticle(), succeedWith(fakeArtifacts()), { buildDeps });

    await processArticleGenerate({ articleId: 'article-1' }, ports);

    expect(buildDeps.mock.calls[0]?.[1]).toEqual({ freeOnly: false });
  });

  it('в логе видно, что статья написана бесплатными моделями', async () => {
    const { ports, logs } = createPorts(fakeArticle(), succeedWith(fakeArtifacts()));

    await processArticleGenerate({ articleId: 'article-1', freeOnly: true }, ports);

    expect(logs.join('\n')).toContain('бесплатные модели');
  });
});

describe('содержимое версии', () => {
  it('поля версии соответствуют article_versions', () => {
    const content = versionContent('article-1', fakeArtifacts());
    expect(content).toMatchObject({
      markdown: 'Финальный текст со [ссылкой](/blog/kofe-v-dome).',
      html: '<p>Финальный текст</p>',
      metaTitle: 'Как выбрать кофемолку для дома',
      metaDescription: 'Разбираем жернова, мощность и цену.',
      metaKeywords: 'кофемолка, жернова',
      readingTime: 7,
    });
    expect(content.outline).toMatchObject({ title: 'Как выбрать кофемолку' });
  });

  it('нет meta или текста — ошибка, а не пустая версия', () => {
    expect(() => versionContent('article-1', {})).toThrowError(AppError);
    expect(() => versionContent('article-1', { meta: fakeArtifacts().meta })).toThrowError(
      /без текста/,
    );
  });
});
