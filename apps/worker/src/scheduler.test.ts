/**
 * Тесты тика планировщика: что он берёт в работу и чего не делает.
 *
 * База и Redis подменены: репозиторий и очередь — заглушки, помнящие вызовы.
 * Так видно, что планировщик создаёт статью со сдвигом слота, а при отсутствии
 * идей или кредитов — только пишет в лог причину и уходит.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import { WEEK_MS } from '@seoart/shared';
import type { DepsOptions } from './deps';
import type { IdeaCandidate, PipelineDeps, RawCandidate } from '@seoart/agents';

import {
  armUnslottedProjects,
  ARM_PER_TICK,
  createTickHandler,
  NO_BUDGET_RETRY_MS,
  NO_CREDITS_RETRY_MS,
  projectFirstRunAt,
  projectNextRunAt,
  resolveProjectBudget,
  runScheduledGeneration,
  slotOrigin,
  tickProject,
  type SchedulerPorts,
} from './scheduler';
import type { IdeationJobPorts } from './ideation-job';
import type { ArticleGenerateJobData, ArticleGenerateJobResult } from './queues';
import type {
  AccountBudget,
  DueProject,
  ExpectedArticleCost,
  FailScheduledArticleResult,
  IdeaInsert,
  IdeationRepository,
  KeywordInsert,
  PlannedHeadline,
  PlannedIdea,
  ScheduleArticleInput,
  ScheduleResult,
  SchedulerRepository,
  SeededIdea,
  UnslottedProject,
} from './repository';

type ArticleQueue = Queue<ArticleGenerateJobData, ArticleGenerateJobResult>;

const NOW = new Date('2026-11-22T12:00:00.000Z'); // воскресенье

function dueProject(overrides: Partial<DueProject> = {}): DueProject {
  return {
    id: 'project-1',
    accountId: 'account-1',
    name: 'Кофейня рога',
    siteUrl: 'https://kovery.example/',
    language: 'ru',
    mode: 'review',
    postsPerWeek: 1,
    preferredWeekday: 1, // понедельник
    preferredHour: 9,
    timezone: 'UTC',
    // Просроченный плановый запуск: понедельник неделей раньше.
    nextRunAt: new Date('2026-11-16T09:00:00.000Z'),
    ...overrides,
  };
}

function plannedIdea(overrides: Partial<PlannedIdea> = {}): PlannedIdea {
  return {
    id: 'idea-1',
    title: 'Как выбрать кофемолку',
    angle: 'для дома',
    keywordId: 'keyword-1',
    keyword: 'кофемолка',
    priority: 0,
    notBefore: null,
    ...overrides,
  };
}

function plannedHeadline(overrides: Partial<PlannedHeadline> = {}): PlannedHeadline {
  return {
    id: 'headline-1',
    title: 'Секретный рецепт латте от бариста',
    angle: 'интервью с шефом',
    source: 'manual',
    ...overrides,
  };
}

/**
 * Проект без планового слота — тот, что находит `unslottedProjects`.
 * По умолчанию с включённым автопланированием: «новый проект, о котором
 * планировщик ещё ничего не планировал».
 */
function unslottedProject(overrides: Partial<UnslottedProject> = {}): UnslottedProject {
  return {
    id: 'project-new',
    name: 'Новый проект',
    postsPerWeek: 1,
    preferredWeekday: 1, // понедельник
    preferredHour: 9,
    timezone: 'Europe/Moscow',
    autoSchedule: true,
    ...overrides,
  };
}

interface FakeRepoOptions {
  readonly projects?: DueProject[];
  /** Проекты без слота, которые автопланирование находит в базе. По умолчанию их нет. */
  readonly unslotted?: UnslottedProject[];
  /** Что вернёт `setFirstRunAt`: `false` — слот уже поставил кто-то другой. */
  readonly firstSlotSet?: boolean;
  /** `null` — идей нет; по умолчанию одна planned-идея. */
  readonly idea?: PlannedIdea | null;
  /** `null` — headlines нет; по умолчанию headlines нет вообще. */
  readonly headline?: PlannedHeadline | null;
  readonly scheduleResult?: ScheduleResult;
  readonly scheduleError?: Error;
  readonly takenSlugs?: string[];
  /** Бюджет аккаунта; `null` — «аккаунта нет». По умолчанию денег хватает. */
  readonly budget?: AccountBudget | null;
  /** Ожидаемая цена статьи (медиана). По умолчанию есть история в 5 статей. */
  readonly expectedCost?: ExpectedArticleCost;
}

/** Бюджет по умолчанию: $49 выдано, $0 потрачено — на статью хватает. */
function accountBudget(overrides: Partial<AccountBudget> = {}): AccountBudget {
  return {
    accountId: 'account-1',
    budgetUsd: 49,
    spentUsd: 0,
    policy: 'free',
    periodStart: new Date('2026-10-25T00:00:00.000Z'),
    ...overrides,
  };
}

/** Медиана цены статьи по умолчанию: история есть, 0.12 за статью. */
function expectedCost(overrides: Partial<ExpectedArticleCost> = {}): ExpectedArticleCost {
  return { accountId: 'account-1', medianClientUsd: 0.12, sampleSize: 5, ...overrides };
}

/**
 * Репозиторий планировщика-шпион: помнит `scheduleArticle` и `shiftNextRun`,
 * а на вопросы о бюджете отвечает числами из опций.
 */
function createFakeRepo(options: FakeRepoOptions = {}) {
  const projects = options.projects ?? [dueProject()];

  const dueProjects = vi.fn(async () => projects);
  const unslottedProjects = vi.fn(async () => options.unslotted ?? []);
  const setFirstRunAt = vi.fn(
    async (_projectId: string, _nextRunAt: Date) => options.firstSlotSet ?? true,
  );
  const nextPlannedHeadline = vi.fn(async () => options.headline ?? null);
  const nextPlannedIdea = vi.fn(async () =>
    options.idea === undefined ? plannedIdea() : options.idea,
  );
  const takenSlugs = vi.fn(async () => options.takenSlugs ?? []);
  const shiftNextRun = vi.fn(async (_projectId: string, _nextRunAt: Date) => undefined);
  const accountBudgetMock = vi.fn(
    async (): Promise<AccountBudget | null> =>
      options.budget === undefined ? accountBudget() : options.budget,
  );
  const expectedArticleCost = vi.fn(async (): Promise<ExpectedArticleCost> =>
    options.expectedCost ?? expectedCost(),
  );
  const scheduleArticle = vi.fn(async (input: ScheduleArticleInput): Promise<ScheduleResult> => {
    if (options.scheduleError !== undefined) {
      throw options.scheduleError;
    }
    const origin = input.headlineId ?? input.ideaId ?? 'empty';
    return options.scheduleResult ?? { ok: true, articleId: `article-of-${origin}` };
  });
  const failScheduledArticle = vi.fn(
    async (): Promise<FailScheduledArticleResult> => ({ marked: true, refunded: true }),
  );

  const repo = {
    dueProjects,
    unslottedProjects,
    setFirstRunAt,
    nextPlannedHeadline,
    nextPlannedIdea,
    takenSlugs,
    shiftNextRun,
    accountBudget: accountBudgetMock,
    expectedArticleCost,
    scheduleArticle,
    failScheduledArticle,
  } as unknown as SchedulerRepository;

  return {
    repo,
    dueProjects,
    unslottedProjects,
    setFirstRunAt,
    nextPlannedHeadline,
    nextPlannedIdea,
    shiftNextRun,
    accountBudget: accountBudgetMock,
    expectedArticleCost,
    scheduleArticle,
    failScheduledArticle,
  };
}

/** Очередь-заглушка: помнит, что в неё клали, и «помнит» состояние задачи. */
function createFakeQueue(state = 'unknown') {
  const add = vi.fn(
    async (_name: string, _data: ArticleGenerateJobData, opts: { jobId?: string }) => ({
      id: opts?.jobId ?? 'auto-id',
    }),
  );
  const remove = vi.fn(async () => undefined);
  const getJobState = vi.fn(async () => state);
  const getJob = vi.fn(async () => ({ remove }) as unknown);
  const queue = { add, getJobState, getJob } as unknown as ArticleQueue;
  return { queue, add, remove, getJobState };
}

function createPorts(repo: SchedulerRepository, queue: ArticleQueue, at = NOW) {
  const logs: string[] = [];
  const ports: SchedulerPorts = {
    repo,
    queue,
    now: () => at,
    log: (message: string) => logs.push(message),
    errorLog: (message: string) => logs.push(message),
  };
  return { ports, logs };
}

function firstCall<T>(mock: ReturnType<typeof vi.fn>): T | undefined {
  return mock.mock.calls[0]?.[0] as T | undefined;
}

/** Что онбординг-шпион найдёт в очереди и чем ответит на пустоту. */
interface FakeIdeationOptions {
  /** Число `planned`-идей на момент проверки (0 → онбординг запускается). */
  readonly plannedCount?: number;
  /** Что вернёт запись пачки: по умолчанию одна новая идея. */
  readonly seeded?: SeededIdea[];
  /** Ошибка обхода сайта: имитация недоступного сайта или мёртвой модели. */
  readonly crawlError?: Error;
}

/** Новая идея по умолчанию — её планировщик и возьмёт в работу. */
function seededIdea(overrides: Partial<SeededIdea> = {}): SeededIdea {
  return {
    id: 'idea-new',
    title: 'Как ухаживать за кожаным диваном',
    angle: 'средства и периодичность',
    keywordId: 'keyword-new',
    keyword: 'уход за кожаным диваном',
    priority: 7,
    status: 'planned',
    notBefore: null,
    ...overrides,
  };
}

/**
 * Онбординг-шпион: репозиторий, обход и генератор идей на заглушках — ни базы,
 * ни сети, ни ключей модели. Помнит вызовы, чтобы тест видел, запускался
 * онбординг или нет.
 */
function createFakeIdeation(options: FakeIdeationOptions = {}) {
  const markProjectError = vi.fn(async () => undefined);
  const runCrawl = vi.fn(async (input: { readonly siteUrl: string }) => {
    if (options.crawlError !== undefined) {
      throw options.crawlError;
    }
    return {
      artifact: {
        pages: [{ url: input.siteUrl, path: '/', title: 'Главная', isKey: true }],
        brandSummary: 'Магазин мебели из кожи',
        sitemapUsed: false,
      },
      usage: [],
    };
  });
  const collectCandidates = vi.fn(async (): Promise<RawCandidate[]> =>
    Array.from({ length: 25 }, (_unused, index) => ({
      phrase: `кандидат ${index + 1}`,
      normalized: `кандидат ${index + 1}`,
      occurrences: 1,
      inKeyPage: false,
      sources: new Set<IdeaCandidate['source']>(['sitemap']),
    })),
  );
  const generateIdeas = vi.fn(async () => [
    {
      title: 'Как ухаживать за кожаным диваном',
      angle: 'средства и периодичность',
      keyword: 'уход за кожаным диваном',
      intent: 'informational' as const,
      priority: 7,
      source: 'sitemap' as const,
    },
  ]);
  const insertIdeationBatch = vi.fn(
    async (_input: {
      projectId: string;
      keywords: readonly KeywordInsert[];
      ideas: readonly IdeaInsert[];
    }) => options.seeded ?? [seededIdea()],
  );
  const plannedIdeasCount = vi.fn(async () => options.plannedCount ?? 0);

  const repo = {
    plannedIdeasCount,
    existingIdeaTitles: vi.fn(async () => []),
    existingKeywordPhrases: vi.fn(async () => []),
    insertIdeationBatch,
    markProjectError,
  } as unknown as IdeationRepository;

  const buildDeps = vi.fn(
    (_language: string, _options: DepsOptions) =>
      ({ llm: {}, serp: {}, suggest: {} }) as unknown as PipelineDeps,
  );
  const ports: IdeationJobPorts = {
    repo,
    buildDeps,
    runCrawl,
    collectCandidates,
    generateIdeas,
  };

  return {
    ports,
    buildDeps,
    plannedIdeasCount,
    insertIdeationBatch,
    markProjectError,
    runCrawl,
    collectCandidates,
    generateIdeas,
  };
}

describe('тикер: проекты с наступившим слотом', () => {
  it('ни одного проекта — ноль задач и понятная строка в логе', async () => {
    const { repo } = createFakeRepo({ projects: [] });
    const { queue } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(0);
    expect(logs.join('\n')).toContain('проектов с наступившим слотом нет');
  });

  it('идея есть: статья создана, задача в очереди, слот сдвинут на понедельник', async () => {
    const { repo, scheduleArticle } = createFakeRepo();
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(1);

    expect(firstCall<ScheduleArticleInput>(scheduleArticle)).toMatchObject({
      projectId: 'project-1',
      accountId: 'account-1',
      ideaId: 'idea-1',
      slug: 'kak-vybrat-kofemolku',
      title: 'Как выбрать кофемолку',
    });
    // Отсчёт от NOW (слот просрочен): ближайший понедельник 9:00 — завтра.
    expect(firstCall<ScheduleArticleInput>(scheduleArticle)?.nextRunAt.toISOString()).toBe(
      '2026-11-23T09:00:00.000Z',
    );
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('занятый slug получает счётчик, а не конфликт UNIQUE', async () => {
    const { repo, scheduleArticle } = createFakeRepo({
      takenSlugs: ['kak-vybrat-kofemolku'],
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await runScheduledGeneration(ports);

    expect(firstCall<ScheduleArticleInput>(scheduleArticle)?.slug).toBe('kak-vybrat-kofemolku-2');
  });

  it('задача ставится с детерминированным jobId из articleId', async () => {
    const { repo } = createFakeRepo();
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await runScheduledGeneration(ports);

    const call = add.mock.calls[0];
    expect(call?.[0]).toBe('generate');
    expect(call?.[1]).toMatchObject({
      articleId: 'article-of-idea-1',
      projectId: 'project-1',
    });
    expect(call?.[2]).toMatchObject({ jobId: 'generate-article-of-idea-1' });
  });
});

/**
 * Псевдобаза с «видимостью строк» — для проверки порядка «коммит → очередь».
 *
 * `scheduleArticle` имитирует транзакцию: строка статьи появляется для
 * чужих соединений (а воркер читает базу своим пулом) только в момент, когда
 * промис метода разрешился, то есть после COMMIT. Все значимые события
 * складываются в `events`, и по ним видно, в каком порядке что случилось.
 *
 * Ровно эта последовательность и была сломана: задача уходила в Redis внутри
 * транзакции, воркер стартовал через 21 мс, не видел строку и писал
 * «статьи нет … пропускаю».
 */
function createCommitOrderRig(options: { readonly queueError?: Error } = {}) {
  const articleId = 'article-race';
  const events: string[] = [];
  const visible = new Set<string>();

  const scheduleArticle = vi.fn(async (): Promise<ScheduleResult> => {
    // Один тик цикла событий — как сетевой往返 до Postgres до COMMIT.
    await new Promise((resolve) => setTimeout(resolve, 0));
    visible.add(articleId);
    events.push('commit');
    return { ok: true, articleId };
  });

  const failScheduledArticle = vi.fn(async (): Promise<FailScheduledArticleResult> => {
    events.push('compensation');
    visible.delete(articleId);
    return { marked: true, refunded: true };
  });

  const repo = {
    dueProjects: vi.fn(async () => [dueProject()]),
    unslottedProjects: vi.fn(async () => []),
    setFirstRunAt: vi.fn(async () => true),
    nextPlannedHeadline: vi.fn(async () => null),
    nextPlannedIdea: vi.fn(async () => plannedIdea()),
    takenSlugs: vi.fn(async () => []),
    shiftNextRun: vi.fn(async () => undefined),
    accountBudget: vi.fn(async () => accountBudget()),
    expectedArticleCost: vi.fn(async () => expectedCost()),
    scheduleArticle,
    failScheduledArticle,
  } as unknown as SchedulerRepository;

  const add = vi.fn(async () => {
    if (options.queueError !== undefined) {
      throw options.queueError;
    }
    events.push(visible.has(articleId) ? 'enqueue:статья_видна' : 'enqueue:статьи_нет');
    return { id: `generate-${articleId}` };
  });
  const queue = {
    add,
    // «Задачи нет»: BullMQ бросает на отсутствующем id, и это штатный путь.
    getJobState: vi.fn(async () => {
      throw new Error('NotFoundKey');
    }),
    getJob: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })),
  } as unknown as ArticleQueue;

  const { ports, logs } = createPorts(repo, queue);
  return { repo, queue, ports, logs, events, add, scheduleArticle, failScheduledArticle };
}

describe('тикер: порядок «коммит → очередь» и компенсация', () => {
  it('задача ставится после коммита: в момент постановки статья уже видна', async () => {
    const rig = createCommitOrderRig();

    await expect(runScheduledGeneration(rig.ports)).resolves.toBe(1);

    // Единственно правильный порядок: сначала коммит, потом enqueue.
    expect(rig.events).toEqual(['commit', 'enqueue:статья_видна']);
  });

  it('scheduleArticle не получает колбэк очереди: внутри транзакции enqueue невозможен', async () => {
    const rig = createCommitOrderRig();

    await runScheduledGeneration(rig.ports);

    // Если в аргументах нет `afterInsert`, поставщик задачи физически не может
    // позвать очередь изнутри транзакции.
    expect(firstCall<ScheduleArticleInput>(rig.scheduleArticle)).toBeDefined();
    expect(Object.keys(firstCall<ScheduleArticleInput>(rig.scheduleArticle) ?? {})).not.toContain(
      'afterInsert',
    );
  });

  it('очередь легла: статья → failed, кредит возвращён, тик не падает', async () => {
    const rig = createCommitOrderRig({ queueError: new Error('redis лёг') });

    await expect(tickProject(dueProject(), rig.ports)).resolves.toBe('enqueue_failed');

    expect(rig.failScheduledArticle).toHaveBeenCalledTimes(1);
    expect(rig.failScheduledArticle).toHaveBeenCalledWith('article-race', 'account-1');
    expect(rig.events).toEqual(['commit', 'compensation']);

    const text = rig.logs.join('\n');
    expect(text).toContain('очередь не приняла задачу');
    expect(text).toContain('статья → failed, кредит возвращен');
  });

  it('сорванная задача не считается поставленной: тик возвращает 0', async () => {
    const rig = createCommitOrderRig({ queueError: new Error('redis лёг') });

    await expect(runScheduledGeneration(rig.ports)).resolves.toBe(0);
  });

  it('компенсация тоже упала — пишем про зависшую статью, наружу не бросаем', async () => {
    const rig = createCommitOrderRig({ queueError: new Error('redis лёг') });
    rig.failScheduledArticle.mockRejectedValue(new Error('база легла'));

    await expect(tickProject(dueProject(), rig.ports)).resolves.toBe('enqueue_failed');

    const text = rig.logs.join('\n');
    expect(text).toContain('компенсация НЕ прошла');
    expect(text).toContain('нужен ручной разбор');
  });

  it('кредит возвращён не был — в логе это отдельная, читаемая строка', async () => {
    const rig = createCommitOrderRig({ queueError: new Error('redis лёг') });
    rig.failScheduledArticle.mockResolvedValue({ marked: true, refunded: false });

    await tickProject(dueProject(), rig.ports);

    expect(rig.logs.join('\n')).toContain('кредит не возвращен');
  });

  it('отказ транзакции (не хватило кредита) компенсацию не вызывает', async () => {
    const { repo, failScheduledArticle } = createFakeRepo({
      scheduleResult: { ok: false, reason: 'insufficient_credits' },
    });
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(0);

    expect(add).not.toHaveBeenCalled();
    expect(failScheduledArticle).not.toHaveBeenCalled();
  });
});

describe('тикер: штатные пропуски', () => {
  it('нет идей — слот сдвигаем, задачу не ставим, в логе причина', async () => {
    const { repo, scheduleArticle, shiftNextRun } = createFakeRepo({ idea: null });
    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(0);
    expect(scheduleArticle).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(shiftNextRun).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('нет ни одного planned-headline');
  });

  it('не хватило кредита — статьи нет, слот сдвинут на час, в логе причина', async () => {
    const { repo, shiftNextRun } = createFakeRepo({
      scheduleResult: { ok: false, reason: 'insufficient_credits' },
    });
    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(0);
    expect(add).not.toHaveBeenCalled();

    // shiftNextRun(projectId, nextRunAt): интересующий нас аргумент — второй.
    const shifted = shiftNextRun.mock.calls[0]?.[1];
    expect(shifted instanceof Date).toBe(true);
    expect((shifted as Date).getTime() - NOW.getTime()).toBe(NO_CREDITS_RETRY_MS);
    expect(logs.join('\n')).toContain('кредиты кончились');
  });

  it('слот уже перехвачен другим тиком — пропуск без паники', async () => {
    const { repo, shiftNextRun } = createFakeRepo({
      scheduleResult: { ok: false, reason: 'stale_slot' },
    });
    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(0);
    expect(add).not.toHaveBeenCalled();
    expect(shiftNextRun).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('stale_slot');
  });
});

describe('тикер: онбординг идей', () => {
  it('своих идей нет, онбординг дал — статья создана этим же тиком', async () => {
    const { repo, scheduleArticle } = createFakeRepo({ idea: null });
    const { queue, add } = createFakeQueue();
    const ideation = createFakeIdeation();
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration({ ...ports, ideation: ideation.ports })).resolves.toBe(1);

    expect(ideation.runCrawl).toHaveBeenCalledTimes(1);
    expect(ideation.generateIdeas).toHaveBeenCalledTimes(1);
    expect(ideation.insertIdeationBatch).toHaveBeenCalledTimes(1);

    const input = firstCall<ScheduleArticleInput>(scheduleArticle);
    expect(input).toMatchObject({
      projectId: 'project-1',
      ideaId: 'idea-new',
      title: 'Как ухаживать за кожаным диваном',
    });
    // Slug — из заголовка новой идеи, а не заглушка.
    expect(input?.slug).toMatch(/^kak-/);
    // Одна задача и, соответственно, один кредит: за сам онбординг не платим.
    expect(add).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('запускаю онбординг');
    expect(logs.join('\n')).toContain('беру её в работу тем же тиком');
  });

  it('идея есть — обход и генерация не вызываются вовсе', async () => {
    const { repo } = createFakeRepo();
    const { queue } = createFakeQueue();
    const ideation = createFakeIdeation();
    const { ports } = createPorts(repo, queue);

    await expect(runScheduledGeneration({ ...ports, ideation: ideation.ports })).resolves.toBe(1);

    expect(ideation.plannedIdeasCount).not.toHaveBeenCalled();
    expect(ideation.runCrawl).not.toHaveBeenCalled();
    expect(ideation.generateIdeas).not.toHaveBeenCalled();
  });

  it('идеи planned уже есть (просто не наступили) — генерация идей не повторяется', async () => {
    const { repo, shiftNextRun } = createFakeRepo({ idea: null });
    const { queue, add } = createFakeQueue();
    const ideation = createFakeIdeation({ plannedCount: 12 });
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration({ ...ports, ideation: ideation.ports })).resolves.toBe(0);

    expect(ideation.plannedIdeasCount).toHaveBeenCalledTimes(1);
    expect(ideation.runCrawl).not.toHaveBeenCalled();
    expect(ideation.insertIdeationBatch).not.toHaveBeenCalled();
    expect(ideation.markProjectError).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(shiftNextRun).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('идей planned 12, генерация не нужна');
  });

  it('онбординг не дал идей — штатный no_ideas, проект не помечается ошибкой', async () => {
    const { repo, shiftNextRun } = createFakeRepo({ idea: null });
    const { queue, add } = createFakeQueue();
    const ideation = createFakeIdeation({ seeded: [] });
    const { ports, logs } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), { ...ports, ideation: ideation.ports })).resolves.toBe('no_ideas');

    expect(ideation.insertIdeationBatch).toHaveBeenCalledTimes(1);
    expect(ideation.markProjectError).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    expect(shiftNextRun).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('нет ни одного planned-headline');
  });

  it('сбой онбординга одного проекта не мешает второму', async () => {
    const projects = [
      dueProject({ id: 'project-bad', siteUrl: 'https://bad.example/' }),
      dueProject({ id: 'project-good', siteUrl: 'https://good.example/' }),
    ];
    const scheduleArticle = vi.fn(async (input: ScheduleArticleInput) => ({
      ok: true as const,
      articleId: `article-of-${input.ideaId}`,
    }));
    const repo = {
      dueProjects: vi.fn(async () => projects),
      unslottedProjects: vi.fn(async () => []),
      setFirstRunAt: vi.fn(async () => true),
      nextPlannedHeadline: vi.fn(async () => null),
      nextPlannedIdea: vi.fn(async () => null),
      takenSlugs: vi.fn(async () => []),
      shiftNextRun: vi.fn(async () => undefined),
      accountBudget: vi.fn(async () => accountBudget()),
      expectedArticleCost: vi.fn(async () => expectedCost()),
      scheduleArticle,
    } as unknown as SchedulerRepository;

    const { queue, add } = createFakeQueue();
    const ideation = createFakeIdeation({ crawlError: new Error('сайт недоступен') });
    // Падает только обход «плохого» сайта; хорошему онбординг отвечает идеей.
    ideation.runCrawl.mockImplementation(async (input: { readonly siteUrl: string }) => {
      if (input.siteUrl.includes('bad')) {
        throw new Error('сайт недоступен');
      }
      return {
        artifact: {
          pages: [{ url: input.siteUrl, path: '/', title: 'Главная', isKey: true }],
          brandSummary: 'Магазин мебели из кожи',
          sitemapUsed: false,
        },
        usage: [],
      };
    });
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration({ ...ports, ideation: ideation.ports })).resolves.toBe(1);

    expect(ideation.markProjectError).toHaveBeenCalledTimes(1);
    expect(ideation.markProjectError).toHaveBeenCalledWith('project-bad');
    expect(add).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('сайт недоступен');
  });
});

describe('тикер: устойчивость', () => {
  it('ошибка одного проекта не мешает второму', async () => {
    const projects = [dueProject({ id: 'project-bad' }), dueProject({ id: 'project-good' })];
    let attempts = 0;
    const scheduleArticle = vi.fn(async (): Promise<ScheduleResult> => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('redis лёг');
      }
      return { ok: true, articleId: 'article-2' };
    });
    const repo = {
      dueProjects: vi.fn(async () => projects),
      unslottedProjects: vi.fn(async () => []),
      setFirstRunAt: vi.fn(async () => true),
      nextPlannedHeadline: vi.fn(async () => null),
      nextPlannedIdea: vi.fn(async () => plannedIdea()),
      takenSlugs: vi.fn(async () => []),
      shiftNextRun: vi.fn(async () => undefined),
      accountBudget: vi.fn(async () => accountBudget()),
      expectedArticleCost: vi.fn(async () => expectedCost()),
      scheduleArticle,
    } as unknown as SchedulerRepository;

    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(1);
    expect(add).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('redis лёг');
  });

  it('tickProject возвращает исход, а не бросает на штатных отказах', async () => {
    const { repo } = createFakeRepo({ idea: null });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('no_ideas');
  });

  it('тики не накладываются: пока первый идёт, второй пропускается', async () => {
    let release = (): void => undefined;
    const block = new Promise<void>((resolve) => {
      release = resolve;
    });
    const dueProjects = vi.fn(async () => {
      await block;
      return [];
    });
    /** Очередь микрозадач: таймер на 0 мс отрабатывает после всех `.then`. */
    const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
    const repo = {
      dueProjects,
      unslottedProjects: vi.fn(async () => []),
      setFirstRunAt: vi.fn(async () => true),
      nextPlannedIdea: vi.fn(async () => null),
      takenSlugs: vi.fn(async () => []),
      shiftNextRun: vi.fn(async () => undefined),
      accountBudget: vi.fn(async () => accountBudget()),
      expectedArticleCost: vi.fn(async () => expectedCost()),
      scheduleArticle: vi.fn(async () => ({ ok: true as const, articleId: 'x' })),
    } as unknown as SchedulerRepository;

    const { queue } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);
    const handler = createTickHandler(ports);

    handler(new Date());
    // Тик начинается с автопланирования (см. `runScheduledGeneration`), поэтому
    // до `dueProjects` он успевает снять один await. Прокручиваем очередь
    // микрозадач — и только потом смотрим, что первый тик занял флаг `running`.
    await flush();
    handler(new Date());

    expect(dueProjects).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('предыдущий тик ещё выполняется');

    release();
    await flush();
    expect(dueProjects).toHaveBeenCalledTimes(1);
  });
});

describe('расчёт следующего слота в планировщике', () => {
  it('просроченный слот: отсчёт от NOW, а не от недельной давности даты', () => {
    const project = dueProject({ nextRunAt: new Date('2026-11-15T09:00:00.000Z') });
    expect(slotOrigin(project, NOW)).toEqual(NOW);
    expect(projectNextRunAt(project, NOW).toISOString()).toBe('2026-11-23T09:00:00.000Z');
  });

  it('будущий next_run_at не подтягивается к NOW: считаем от него', () => {
    const future = new Date('2026-12-01T09:00:00.000Z');
    expect(slotOrigin(dueProject({ nextRunAt: future }), NOW)).toEqual(future);
    expect(projectNextRunAt(dueProject({ nextRunAt: future }), NOW).getTime()).toBeGreaterThan(
      future.getTime(),
    );
  });
});

describe('автопланирование: первый слот проекту без расписания', () => {
  it('проект без слота получает первый слот по своим настройкам и в своей таймзоне', async () => {
    const { repo, setFirstRunAt, unslottedProjects } = createFakeRepo({
      projects: [],
      unslotted: [unslottedProject()],
    });
    const { queue } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(armUnslottedProjects(ports, NOW)).resolves.toBe(1);

    expect(unslottedProjects).toHaveBeenCalledWith(ARM_PER_TICK);
    const [projectId, first] = setFirstRunAt.mock.calls[0] ?? [];
    expect(projectId).toBe('project-new');
    // 9:00 по Москве в понедельник = 06:00 UTC: не серверное время и не UTC-«9».
    expect((first as Date).toISOString()).toBe('2026-11-23T06:00:00.000Z');
    expect(logs.join('\n')).toContain('автопланирование: первый слот');
  });

  it('armLimit важнее значения по умолчанию', async () => {
    const { repo, unslottedProjects } = createFakeRepo({ projects: [] });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(armUnslottedProjects({ ...ports, armLimit: 5 }, NOW)).resolves.toBe(0);
    expect(unslottedProjects).toHaveBeenCalledWith(5);
  });

  it('несколько постов в неделю без дня и часа — равномерный шаг от «сейчас»', async () => {
    const { repo, setFirstRunAt } = createFakeRepo({
      projects: [],
      unslotted: [
        unslottedProject({ postsPerWeek: 2, preferredWeekday: null, preferredHour: null }),
      ],
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(armUnslottedProjects(ports, NOW)).resolves.toBe(1);

    const first = setFirstRunAt.mock.calls[0]?.[1] as Date;
    expect(first.getTime()).toBe(NOW.getTime() + WEEK_MS / 2);
  });

  it('битая частота в строке проекта не ломает первый слот: считаем один пост в неделю', () => {
    expect(projectFirstRunAt(unslottedProject({ postsPerWeek: 0 }), NOW).toISOString()).toBe(
      '2026-11-23T06:00:00.000Z',
    );
  });

  it('auto_schedule выключен — первый слот не ставим', async () => {
    const { repo, setFirstRunAt } = createFakeRepo({
      projects: [],
      unslotted: [unslottedProject({ autoSchedule: false })],
    });
    const { queue } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(armUnslottedProjects(ports, NOW)).resolves.toBe(0);
    expect(setFirstRunAt).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('auto_schedule выключен');
  });

  it('слот уже поставлен не нами — не перезаписываем', async () => {
    const { repo, setFirstRunAt } = createFakeRepo({
      projects: [],
      unslotted: [unslottedProject()],
      firstSlotSet: false,
    });
    const { queue } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(armUnslottedProjects(ports, NOW)).resolves.toBe(0);
    expect(setFirstRunAt).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('не перезаписываю');
  });

  it('сбой списка проектов не валит тик: наступившие слоты обрабатываются', async () => {
    const { repo, unslottedProjects, scheduleArticle } = createFakeRepo();
    unslottedProjects.mockRejectedValueOnce(new Error('база легла'));
    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(runScheduledGeneration(ports)).resolves.toBe(1);
    expect(scheduleArticle).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('автопланирование в этом тике пропущено');
  });

  it('тик вооружает раньше, чем берёт проекты с наступившим слотом', async () => {
    const { repo, unslottedProjects, setFirstRunAt, dueProjects } = createFakeRepo({
      unslotted: [unslottedProject()],
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await runScheduledGeneration(ports);

    expect(unslottedProjects).toHaveBeenCalledTimes(1);
    expect(setFirstRunAt).toHaveBeenCalledTimes(1);
    const armedAt = unslottedProjects.mock.invocationCallOrder[0];
    const dueAt = dueProjects.mock.invocationCallOrder[0];
    expect(armedAt).toBeDefined();
    expect(dueAt).toBeDefined();
    expect(armedAt as number).toBeLessThan(dueAt as number);
  });

  it('наступивший слот тикает независимо от автопланирования (ручной Generate now)', async () => {
    // «Generate now» в вебе пишет `next_run_at = NOW()` своим запросом, не глядя
    // на флаг; для планировщика это обычный наступивший слот, и вооружение ему
    // не нужно вовсе.
    const { repo, scheduleArticle, unslottedProjects } = createFakeRepo();
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');
    expect(unslottedProjects).not.toHaveBeenCalled();
    expect(scheduleArticle).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(1);
  });
});

describe('planned-headline как тема тика', () => {
  it('headline приоритетнее очереди идей: статья создаётся под заголовок клиента', async () => {
    const headline = plannedHeadline();
    const idea = plannedIdea();
    const { repo, nextPlannedIdea, scheduleArticle } = createFakeRepo({ headline, idea });
    const { queue } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');

    // Очередь идей не трогали: headline приоритетнее.
    expect(nextPlannedIdea).not.toHaveBeenCalled();
    const input = firstCall<ScheduleArticleInput>(scheduleArticle);
    expect(input).toMatchObject({
      ideaId: null,
      headlineId: headline.id,
      customHeadline: headline.title,
      title: headline.title,
      slug: 'sekretnyy-retsept-latte-ot-barista',
    });
    expect(logs.join('\n')).toContain('planned-headline');
  });

  it('headline из новостной ленты (source=generated) → статья is_news=true', async () => {
    const headline = plannedHeadline({ source: 'generated' });
    const { repo, scheduleArticle } = createFakeRepo({ headline });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');

    expect(firstCall<ScheduleArticleInput>(scheduleArticle)).toMatchObject({
      headlineId: headline.id,
      isNews: true,
    });
  });

  it('ручной headline (source=manual) → is_news не ставится', async () => {
    const { repo, scheduleArticle } = createFakeRepo({ headline: plannedHeadline() });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');

    const input = firstCall<ScheduleArticleInput>(scheduleArticle);
    expect(input?.isNews ?? false).toBe(false);
  });

  it('headline без angle: статья создаётся всё равно', async () => {
    const { repo, scheduleArticle } = createFakeRepo({
      headline: plannedHeadline({ angle: null }),
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');
    expect(firstCall<ScheduleArticleInput>(scheduleArticle)).toMatchObject({
      ideaId: null,
      headlineId: 'headline-1',
    });
  });

  it('headlines нет — тик идёт по обычной очереди идей', async () => {
    const idea = plannedIdea();
    const { repo, nextPlannedHeadline, scheduleArticle } = createFakeRepo({
      headline: null,
      idea,
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');

    expect(nextPlannedHeadline).toHaveBeenCalledTimes(1);
    const input = firstCall<ScheduleArticleInput>(scheduleArticle);
    expect(input).toMatchObject({
      ideaId: idea.id,
      title: idea.title,
    });
    // Ветка headline не должна сработать.
    expect(input).not.toHaveProperty('headlineId');
    expect(input).not.toHaveProperty('customHeadline');
  });

  it('headlines нет и идей нет — штатный пропуск no_ideas', async () => {
    const { repo, scheduleArticle, shiftNextRun } = createFakeRepo({
      headline: null,
      idea: null,
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('no_ideas');
    expect(scheduleArticle).not.toHaveBeenCalled();
    expect(shiftNextRun).toHaveBeenCalledTimes(1);
  });

  it('кредиты кончились: headline не создаёт статьи и проект откладывается на час', async () => {
    const { repo, scheduleArticle, shiftNextRun } = createFakeRepo({
      headline: plannedHeadline(),
      scheduleResult: { ok: false, reason: 'insufficient_credits' },
    });
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('no_credits');

    expect(scheduleArticle).toHaveBeenCalledTimes(1);
    expect(add).not.toHaveBeenCalled();
    expect(shiftNextRun).toHaveBeenCalledTimes(1);
    const retryAt = shiftNextRun.mock.calls[0]?.[1];
    expect(retryAt instanceof Date).toBe(true);
    expect((retryAt as Date).toISOString()).toBe(
      new Date(NOW.getTime() + NO_CREDITS_RETRY_MS).toISOString(),
    );
  });

  it('статья по headline уже есть (duplicate): статья вторая не создаётся, задача не ставится', async () => {
    const { repo, scheduleArticle, shiftNextRun } = createFakeRepo({
      headline: plannedHeadline(),
      scheduleResult: { ok: false, reason: 'duplicate' },
    });
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('duplicate');

    expect(scheduleArticle).toHaveBeenCalledTimes(1);
    expect(add).not.toHaveBeenCalled();
    // Слот не сдвигается: повторный тик в том же слоте тоже получит duplicate.
    expect(shiftNextRun).not.toHaveBeenCalled();
  });

  it('идемпотентность тика: второй тик по тому же headline не создаёт вторую статью', async () => {
    // Первый тик — headline ещё `planned`: статья создана.
    const first = createFakeRepo({ headline: plannedHeadline() });
    const firstQueue = createFakeQueue();
    await expect(
      tickProject(dueProject(), createPorts(first.repo, firstQueue.queue).ports),
    ).resolves.toBe('scheduled');

    // Второй тик — headline уже `used`/`article_id` задан: `nextPlannedHeadline`
    // его не отдаст, статья создаётся по идее очереди, а не второй headline-статьёй.
    const second = createFakeRepo({ headline: null, idea: plannedIdea() });
    const secondQueue = createFakeQueue();
    await expect(
      tickProject(dueProject(), createPorts(second.repo, secondQueue.queue).ports),
    ).resolves.toBe('scheduled');

    expect(first.scheduleArticle).toHaveBeenCalledTimes(1);
    expect(second.scheduleArticle).toHaveBeenCalledTimes(1);
    const secondInput = firstCall<ScheduleArticleInput>(second.scheduleArticle);
    expect(secondInput).toMatchObject({ ideaId: 'idea-1' });
    expect(secondInput).not.toHaveProperty('headlineId');
  });

  it('ошибка постановки в очередь: статья не зависает — failed, кредит возвращён', async () => {
    const { repo, failScheduledArticle } = createFakeRepo({ headline: plannedHeadline() });
    const { queue, add } = createFakeQueue();
    add.mockRejectedValueOnce(new Error('redis down'));
    const { ports, logs } = createPorts(repo, queue);

    // Раньше здесь был `rejects`: исключение из очереди откатывало транзакцию.
    // Теперь транзакция уже-committed (иначе воркер успевал увидеть «статьи
    // нет»), поэтому отказ очереди компенсируется явно.
    await expect(tickProject(dueProject(), ports)).resolves.toBe('enqueue_failed');

    expect(failScheduledArticle).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).not.toContain('поставлена задача');
    expect(logs.join('\n')).toContain(' redis down');
  });

  it('ошибка одного проекта не останавливает остальной тик: второй проект получает задачу', async () => {
    const failing = createFakeRepo({ headline: plannedHeadline(), scheduleError: new Error('boom') });
    const passing = createFakeRepo({ headline: plannedHeadline({ id: 'headline-2' }) });
    const failingQueue = createFakeQueue();
    const passingQueue = createFakeQueue();
    // Два проекта, два набора портов; имитируем `runScheduledGeneration` вручную.
    const portsA = createPorts(failing.repo, failingQueue.queue).ports;
    const portsB = createPorts(passing.repo, passingQueue.queue).ports;

    await expect(tickProject(dueProject(), portsA)).rejects.toThrow('boom');
    await expect(tickProject(dueProject(), portsB)).resolves.toBe('scheduled');
    expect(passing.scheduleArticle).toHaveBeenCalledTimes(1);
  });
});

describe('тикер: денежный бюджет тарифа', () => {
  it('денег хватает: статья создана, freeOnly в задаче нет', async () => {
    const { repo, scheduleArticle } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 49, spentUsd: 10 }),
    });
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');

    const data = add.mock.calls[0]?.[1] as ArticleGenerateJobData;
    expect(data).not.toHaveProperty('freeOnly');
    expect(firstCall<ScheduleArticleInput>(scheduleArticle)).toBeTruthy();
  });

  it('не хватило бюджета, политика free: задача уходит с freeOnly=true', async () => {
    const { repo } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 10, spentUsd: 9.95, policy: 'free' }),
    });
    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');

    const data = add.mock.calls[0]?.[1] as ArticleGenerateJobData;
    expect(data).toMatchObject({ articleId: 'article-of-idea-1', freeOnly: true });
    expect(logs.join('\n')).toContain('пишу бесплатными моделями');
  });

  it('политика pause: статьи нет, кредита нет, слот сдвинут, исход no_budget', async () => {
    const { repo, scheduleArticle, shiftNextRun } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 10, spentUsd: 9.95, policy: 'pause' }),
    });
    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('no_budget');

    // Ни транзакции со списанием, ни задачи: пауза дешевле «статьи в минус».
    expect(scheduleArticle).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    const retryAt = shiftNextRun.mock.calls[0]?.[1];
    expect(retryAt instanceof Date).toBe(true);
    expect((retryAt as Date).getTime() - NOW.getTime()).toBe(NO_BUDGET_RETRY_MS);
    expect(logs.join('\n')).toContain('статья не создана, кредит не списан');
  });

  it('pause не трогает очередь идей и онбординг: к модели не идём вовсе', async () => {
    const { repo, nextPlannedIdea } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 0, spentUsd: 0, policy: 'pause' }),
    });
    const { queue } = createFakeQueue();
    const ideation = createFakeIdeation();
    const { ports } = createPorts(repo, queue);

    await expect(
      tickProject(dueProject(), { ...ports, ideation: ideation.ports }),
    ).resolves.toBe('no_budget');

    expect(nextPlannedIdea).not.toHaveBeenCalled();
    expect(ideation.plannedIdeasCount).not.toHaveBeenCalled();
    expect(ideation.runCrawl).not.toHaveBeenCalled();
  });

  it('нулевой бюджет (тариф Free) с политикой free: статья есть, модели бесплатные', async () => {
    const { repo } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 0, spentUsd: 0, policy: 'free' }),
    });
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');
    expect(add.mock.calls[0]?.[1]).toMatchObject({ freeOnly: true });
  });

  it('дорогая история съедает остаток: даже политика pause даёт паузу', async () => {
    const { repo, scheduleArticle } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 10, spentUsd: 9, policy: 'pause' }),
      expectedCost: expectedCost({ medianClientUsd: 1.5 }),
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('no_budget');
    expect(scheduleArticle).not.toHaveBeenCalled();
  });

  it('пауза настраивается: noBudgetRetryMs важнее значения по умолчанию', async () => {
    const { repo, shiftNextRun } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 5, spentUsd: 5, policy: 'pause' }),
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(
      tickProject(dueProject(), { ...ports, noBudgetRetryMs: 60_000 }),
    ).resolves.toBe('no_budget');

    const retryAt = shiftNextRun.mock.calls[0]?.[1];
    expect((retryAt as Date).getTime() - NOW.getTime()).toBe(60_000);
    // Пауза по кредиту при этом остаётся своей настройкой.
    expect(NO_BUDGET_RETRY_MS).toBe(NO_CREDITS_RETRY_MS);
  });

  it('аккаунта в базе нет: не блокируем клиента, но пишем в errorLog', async () => {
    const { repo, scheduleArticle } = createFakeRepo({ budget: null });
    const { queue, add } = createFakeQueue();
    const { ports, logs } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');
    expect(scheduleArticle).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledTimes(1);
    expect(logs.join('\n')).toContain('не найден');
  });

  it('нет истории затрат: ожидаемая цена — запасная оценка, решение по ей', async () => {
    // Бюджет $0.11, запасная оценка $0.12 → на статью не хватает → free.
    const { repo } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 0.11, spentUsd: 0, policy: 'free' }),
      expectedCost: expectedCost({ medianClientUsd: null, sampleSize: 0 }),
    });
    const { queue, add } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await expect(tickProject(dueProject(), ports)).resolves.toBe('scheduled');
    expect(add.mock.calls[0]?.[1]).toMatchObject({ freeOnly: true });
  });

  it('freeOnly доходит до онбординга идей: пустая очередь наполняется бесплатно', async () => {
    const { repo } = createFakeRepo({
      idea: null,
      budget: accountBudget({ budgetUsd: 1, spentUsd: 1, policy: 'free' }),
    });
    const { queue, add } = createFakeQueue();
    const ideation = createFakeIdeation();
    const { ports } = createPorts(repo, queue);

    await expect(
      runScheduledGeneration({ ...ports, ideation: ideation.ports }),
    ).resolves.toBe(1);

    expect(ideation.runCrawl).toHaveBeenCalledTimes(1);
    expect(ideation.buildDeps.mock.calls[0]?.[1]).toMatchObject({ freeOnly: true });
    expect(add.mock.calls[0]?.[1]).toMatchObject({ freeOnly: true });
  });

  it('обычный режим: онбординг получает freeOnly=false, а не undefined', async () => {
    const { repo } = createFakeRepo({ idea: null });
    const { queue } = createFakeQueue();
    const ideation = createFakeIdeation();
    const { ports } = createPorts(repo, queue);

    await runScheduledGeneration({ ...ports, ideation: ideation.ports });

    expect(ideation.buildDeps.mock.calls[0]?.[1]).toEqual({ freeOnly: false });
  });

  it('проверка бюджета опережает списание кредита: pause → ни одного scheduleArticle', async () => {
    const { repo, accountBudget: accountBudgetMock, scheduleArticle } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 1, spentUsd: 1, policy: 'pause' }),
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    await tickProject(dueProject(), ports);

    // Порядок вызовов: сначала budget, потом (возможное) списание. Здесь второго нет.
    expect(accountBudgetMock).toHaveBeenCalledTimes(1);
    expect(scheduleArticle).not.toHaveBeenCalled();
  });
});

describe('resolveProjectBudget: цифры для лога и решения', () => {
  it('считает остаток и отдаёт решение с политикой аккаунта', async () => {
    const { repo, expectedArticleCost } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 20, spentUsd: 19.9, policy: 'pause' }),
      expectedCost: expectedCost({ medianClientUsd: 0.5 }),
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    const budget = await resolveProjectBudget(dueProject(), ports);

    expect(budget).toMatchObject({
      decision: 'pause',
      budgetUsd: 20,
      spentUsd: 19.9,
      expectedClientUsd: 0.5,
      policy: 'pause',
    });
    expect(expectedArticleCost).toHaveBeenCalledWith('account-1');
  });

  it('без истории берёт запасную оценку с наценкой из портов', async () => {
    const { repo } = createFakeRepo({
      budget: accountBudget({ budgetUsd: 1, spentUsd: 0 }),
      expectedCost: expectedCost({ medianClientUsd: null, sampleSize: 0 }),
    });
    const { queue } = createFakeQueue();
    const { ports } = createPorts(repo, queue);

    const withDefault = await resolveProjectBudget(dueProject(), ports);
    expect(withDefault.expectedClientUsd).toBe(0.12);

    const markupPorts: SchedulerPorts = { ...ports, markupPercent: 0 };
    const noMarkup = await resolveProjectBudget(dueProject(), markupPorts);
    expect(noMarkup.expectedClientUsd).toBe(0.1);
  });
});
