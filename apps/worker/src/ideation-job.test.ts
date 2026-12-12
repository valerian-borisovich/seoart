/**
 * Тесты онбординга идей: когда он вообще запускается, что пишет в базы и что
 * делает сбоем.
 *
 * Ни базы, ни сети, ни модели здесь нет: `runCrawl` и `generateIdeas` подменены
 * шпионами, репозиторий — заглушкой, помнящей вызовы. Так видно ровно то, за
 * что онбординг отвечает: пустая очередь → пачка `keywords` + `ideas` → первая
 * идея; непустая очередь → ни одного обращения наружу; сбой → `status = 'error'`
 * и `null`, а не исключение.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DepsOptions } from './deps';
import { AppError } from '@seoart/shared';
import type {
  CrawlArtifact,
  CrawlInput,
  IdeaCandidate,
  IdeationContext,
  IdeationDeps,
  PipelineDeps,
  RawCandidate,
} from '@seoart/agents';

import {
  IDEATION_IDEAS_DEFAULT,
  dropExistingTitles,
  ideationIdeasCount,
  ideasToRequest,
  pickFirstIdea,
  planIdeation,
  plannedFromSeed,
  runIdeationForProject,
  shouldRunIdeation,
  type IdeationJobPorts,
  type IdeaQueueRow,
} from './ideation-job';
import type {
  DueProject,
  IdeaInsert,
  IdeationRepository,
  KeywordInsert,
  SeededIdea,
} from './repository';

const NOW = new Date('2026-11-23T09:00:00.000Z');

function project(overrides: Partial<DueProject> = {}): DueProject {
  return {
    id: 'project-1',
    accountId: 'account-1',
    name: 'Мебель для дома',
    siteUrl: 'https://example.ru/',
    language: 'ru',
    mode: 'review',
    postsPerWeek: 1,
    preferredWeekday: null,
    preferredHour: null,
    timezone: 'UTC',
    nextRunAt: new Date('2026-11-23T08:00:00.000Z'),
    ...overrides,
  };
}

function candidate(overrides: Partial<IdeaCandidate> = {}): IdeaCandidate {
  return {
    title: 'Как выбрать диван для гостиной',
    angle: 'по размеру и обивке',
    keyword: 'диван для гостиной',
    intent: 'commercial',
    priority: 5,
    source: 'sitemap',
    ...overrides,
  };
}

function row(overrides: Partial<IdeaQueueRow> = {}): IdeaQueueRow {
  return {
    id: 'idea-1',
    title: 'Как выбрать диван',
    priority: 1,
    status: 'planned',
    notBefore: null,
    ...overrides,
  };
}

const CRAWL_ARTIFACT: CrawlArtifact = {
  pages: [
    {
      url: 'https://example.ru/',
      path: '/',
      title: 'Мебель для дома — диваны и кресла',
      isKey: true,
    },
  ],
  brandSummary: 'Интернет-магазин мебели для дома: диваны, кресла, шкафы.',
  sitemapUsed: true,
};

/** Провайдеры-пустышки: онбординг передаёт их в шаги, но не вызывает напрямую. */
const DEPS_STUB = { llm: {}, serp: {}, suggest: {} } as unknown as PipelineDeps;

/** Вставленные идеи в форме `RETURNING` (то же, что делает репозиторий). */
function seededFrom(ideas: readonly IdeaInsert[]): SeededIdea[] {
  return ideas.map((idea, index) => ({
    id: `idea-${index + 1}`,
    title: idea.title,
    angle: idea.angle,
    keywordId: idea.keywordPhrase === null ? null : `keyword-${index + 1}`,
    keyword: idea.keywordPhrase,
    priority: idea.priority,
    status: 'planned',
    notBefore: null,
  }));
}

interface IdeationStubOptions {
  readonly plannedCount?: number;
  readonly candidates?: IdeaCandidate[];
  /** Сколько кандидатов вернёт сборщик: по больше запрошенного числа идей. */
  readonly candidatesPool?: number;
  readonly existingTitles?: string[];
  readonly existingKeywords?: string[];
  readonly crawlError?: Error;
  readonly generateError?: Error;
  readonly markErrorError?: Error;
}

/** Пул кандидатов нужного размера — форма `collectCandidates`. */
function candidatePool(size: number): RawCandidate[] {
  return Array.from({ length: size }, (_unused, index) => ({
    phrase: `кандидат ${index + 1}`,
    normalized: `кандидат ${index + 1}`,
    occurrences: 1,
    inKeyPage: false,
    sources: new Set<IdeaCandidate['source']>(['sitemap']),
  }));
}

/** Репозиторий + шаги-шпионы для одного онбординга. */
function createIdeation(options: IdeationStubOptions = {}) {
  const plannedIdeasCount = vi.fn(async () => options.plannedCount ?? 0);
  const existingIdeaTitles = vi.fn(async () => options.existingTitles ?? []);
  const existingKeywordPhrases = vi.fn(async () => options.existingKeywords ?? []);
  const insertIdeationBatch = vi.fn(
    async (input: {
      projectId: string;
      keywords: readonly KeywordInsert[];
      ideas: readonly IdeaInsert[];
    }) => seededFrom(input.ideas),
  );
  const markProjectError = vi.fn(async () => {
    if (options.markErrorError !== undefined) {
      throw options.markErrorError;
    }
  });

  const repo = {
    plannedIdeasCount,
    existingIdeaTitles,
    existingKeywordPhrases,
    insertIdeationBatch,
    markProjectError,
  } as unknown as IdeationRepository;

  const runCrawl = vi.fn(async (_input: CrawlInput, _deps: PipelineDeps) => {
    if (options.crawlError !== undefined) {
      throw options.crawlError;
    }
    return { artifact: CRAWL_ARTIFACT, usage: [] };
  });
  const collectCandidates = vi.fn(
    async (_ctx: IdeationContext, _deps: IdeationDeps) =>
      candidatePool(options.candidatesPool ?? 30),
  );
  const generateIdeas = vi.fn(async (_ctx: IdeationContext, _deps: IdeationDeps) => {
    if (options.generateError !== undefined) {
      throw options.generateError;
    }
    return options.candidates ?? [candidate()];
  });

  const logs: string[] = [];
  const buildDeps = vi.fn((_language: string, _options: DepsOptions): PipelineDeps => DEPS_STUB);
  const ports: IdeationJobPorts = {
    repo,
    buildDeps,
    runCrawl,
    collectCandidates,
    generateIdeas,
    now: () => NOW,
    log: (message: string) => logs.push(message),
    errorLog: (message: string) => logs.push(message),
  };

  return {
    ports,
    logs,
    buildDeps,
    plannedIdeasCount,
    existingIdeaTitles,
    existingKeywordPhrases,
    insertIdeationBatch,
    markProjectError,
    runCrawl,
    collectCandidates,
    generateIdeas,
  };
}

describe('онбординг: запускать или нет', () => {
  it('очередь пуста — обход, генерация и запись происходят', async () => {
    const stub = createIdeation();

    await runIdeationForProject(project(), stub.ports);

    expect(stub.plannedIdeasCount).toHaveBeenCalledWith('project-1');    expect(stub.runCrawl).toHaveBeenCalledTimes(1);
    expect(stub.generateIdeas).toHaveBeenCalledTimes(1);
    expect(stub.insertIdeationBatch).toHaveBeenCalledTimes(1);
    expect(stub.logs.join('\n')).toContain('запускаю онбординг');
  });

  it('идеи planned уже есть — наружу не идём вовсе', async () => {
    const stub = createIdeation({ plannedCount: 7 });

    await expect(runIdeationForProject(project(), stub.ports)).resolves.toBeNull();

    expect(stub.runCrawl).not.toHaveBeenCalled();
    expect(stub.generateIdeas).not.toHaveBeenCalled();
    expect(stub.insertIdeationBatch).not.toHaveBeenCalled();
    expect(stub.markProjectError).not.toHaveBeenCalled();
    expect(stub.logs.join('\n')).toContain('идей planned 7, генерация не нужна');
  });

  it('онбординг нужен только пустой очереди', () => {
    expect(shouldRunIdeation(0)).toBe(true);
    expect(shouldRunIdeation(1)).toBe(false);
  });

  it('crawl и генерация получают сайт, язык, артефакт обхода и существующие заголовки', async () => {
    const stub = createIdeation({ existingTitles: ['Старая статья'] });

    await runIdeationForProject(project(), stub.ports);

    const crawlInput = stub.runCrawl.mock.calls[0]?.[0];
    expect(crawlInput).toMatchObject({
      siteUrl: 'https://example.ru/',
      projectName: 'Мебель для дома',
      language: 'ru',
    });

    const [context, deps] = stub.generateIdeas.mock.calls[0] ?? [];
    expect(context).toMatchObject({
      siteUrl: 'https://example.ru/',
      projectName: 'Мебель для дома',
      language: 'ru',
      existingTitles: ['Старая статья'],
      count: IDEATION_IDEAS_DEFAULT,
    });
    expect(context?.crawl).toBe(CRAWL_ARTIFACT);
    expect(deps).toMatchObject({ serp: {}, suggest: {}, llm: {} });
    expect(stub.existingIdeaTitles).toHaveBeenCalledTimes(1);
    expect(stub.existingKeywordPhrases).toHaveBeenCalledTimes(1);
  });

  it('пачка в базе: идеи ссылаются на фразы из этой же пачки, кредит не списывается', async () => {
    const stub = createIdeation({
      candidates: [
        candidate({ title: 'Диван для гостиной: как выбрать', keyword: 'диван для гостиной', priority: 5 }),
        candidate({ title: 'Кресло для чтения', keyword: 'кресло для чтения', priority: 9 }),
      ],
    });

    const first = await runIdeationForProject(project(), stub.ports);

    const batch = stub.insertIdeationBatch.mock.calls[0]?.[0];
    expect(batch?.projectId).toBe('project-1');
    expect(batch?.keywords.map((keyword) => keyword.phrase)).toEqual([
      'диван для гостиной',
      'кресло для чтения',
    ]);
    expect(batch?.ideas.map((idea) => idea.keywordPhrase)).toEqual([
      'диван для гостиной',
      'кресло для чтения',
    ]);
    // Первая — с наибольшим приоритетом, её и берёт тик.
    expect(first?.title).toBe('Кресло для чтения');
    expect(first?.priority).toBe(9);
  });
  it('кандидатов меньше запрошенного — просим ровно столько, сколько есть', async () => {
    const stub = createIdeation({ candidatesPool: 11 });

    await runIdeationForProject(project(), stub.ports);

    expect(stub.collectCandidates).toHaveBeenCalledTimes(1);
    expect(stub.generateIdeas.mock.calls[0]?.[0]?.count).toBe(11);
  });

  it('кандидатов нет — модель не вызывается, проект помечается ошибкой', async () => {
    const stub = createIdeation({ candidatesPool: 0 });

    await expect(runIdeationForProject(project(), stub.ports)).resolves.toBeNull();

    expect(stub.generateIdeas).not.toHaveBeenCalled();
    expect(stub.insertIdeationBatch).not.toHaveBeenCalled();
    expect(stub.markProjectError).toHaveBeenCalledWith('project-1');
    expect(stub.logs.join('\n')).toContain('Кандидатов для генерации идей нет');
  });
});

describe('ideasToRequest: сколько идей просить', () => {
  it('не больше кандидатов, но и не ноль, если кандидаты есть', () => {
    expect(ideasToRequest(20, 100)).toBe(20);
    expect(ideasToRequest(20, 11)).toBe(11);
    expect(ideasToRequest(0, 5)).toBe(1);
    expect(ideasToRequest(20, 0)).toBe(0);
  });
});

describe('онбординг: сбои', () => {
  it('сайт недоступен — status error, null, без исключения', async () => {
    const stub = createIdeation({ crawlError: new Error('fetch failed') });

    await expect(runIdeationForProject(project(), stub.ports)).resolves.toBeNull();

    expect(stub.markProjectError).toHaveBeenCalledWith('project-1');
    expect(stub.insertIdeationBatch).not.toHaveBeenCalled();
    expect(stub.logs.join('\n')).toContain('онбординг не удался');
    expect(stub.logs.join('\n')).toContain('fetch failed');
  });

  it('модель ответила не по контракту — тот же путь: идеи не пишутся', async () => {
    const stub = createIdeation({
      generateError: new AppError('validation_error', 'Модель вернула не тот список идей'),
    });

    await expect(runIdeationForProject(project(), stub.ports)).resolves.toBeNull();

    expect(stub.insertIdeationBatch).not.toHaveBeenCalled();
    expect(stub.markProjectError).toHaveBeenCalledWith('project-1');
  });

  it('не удалось даже пометить проект ошибкой — наружу всё равно не бросаем', async () => {
    const stub = createIdeation({
      crawlError: new Error('fetch failed'),
      markErrorError: new Error('база лёг'),
    });

    await expect(runIdeationForProject(project(), stub.ports)).resolves.toBeNull();
    expect(stub.logs.join('\n')).toContain('база лёг');
  });
});

describe('planIdeation: слияние ключевиков и идей', () => {
  it('одна фраза — одна строка keywords с наибольшим приоритетом', () => {
    const plan = planIdeation(
      [
        candidate({ title: 'Идея первая', keyword: 'диван для гостиной', priority: 4 }),
        candidate({ title: 'Идея вторая', keyword: 'Диван Для Гостиной', priority: 11 }),
      ],
      { language: 'ru' },
    );

    expect(plan.keywords).toHaveLength(1);
    expect(plan.keywords[0]).toMatchObject({ phrase: 'диван для гостиной', priority: 11 });
    expect(plan.ideas.map((idea) => idea.keywordPhrase)).toEqual([
      'диван для гостиной',
      'диван для гостиной',
    ]);
  });

  it('заголовки из базы и дубли внутри пачки отсекаются, идеи остаются без них', () => {
    const plan = planIdeation(
      [
        candidate({ title: 'Как выбрать диван?' }),
        candidate({ title: 'как выбрать диван', keyword: 'диван недорого' }),
        candidate({ title: 'Диван из экокожи' }),
        candidate({ title: 'Диван из экокожи!' }),
      ],
      { language: 'ru', existingTitles: ['Как выбрать диван'] },
    );

    expect(plan.ideas.map((idea) => idea.title)).toEqual(['Диван из экокожи']);
  });

  it('существующая фраза переиспользуется, фраза из одних стоп-слов — это null', () => {
    const plan = planIdeation(
      [
        candidate({ title: 'Идея про старый ключ', keyword: 'диван для гостиной' }),
        candidate({ title: 'Идея без ключевики', keyword: 'и для' }),
      ],
      { language: 'ru', existingKeywords: ['Диван Для Гостиной'] },
    );

    // Ключевик из базы не плодится копией с другим регистром.
    expect(plan.keywords).toHaveLength(0);
    expect(plan.ideas[0]?.keywordPhrase).toBe('Диван Для Гостиной');
    expect(plan.ideas[1]?.keywordPhrase).toBeNull();
  });
});

describe('dropExistingTitles: нормализация заголовков', () => {
  it('регистр, пунктуация и стоп-слова не считаются различием', () => {
    const kept = dropExistingTitles(
      [
        candidate({ title: 'Как выбрать диван, в 2026?' }),
        candidate({ title: 'Кресло из экокожи' }),
      ],
      ['как выбрать диван 2026'],
      'ru',
    );

    expect(kept.map((item) => item.title)).toEqual(['Кресло из экокожи']);
  });
});

describe('pickFirstIdea: первая идея очереди', () => {
  const at = NOW;

  it('берёт идею с наибольшим приоритетом', () => {
    const picked = pickFirstIdea(
      [row({ id: 'a', priority: 3 }), row({ id: 'b', priority: 9 }), row({ id: 'c', priority: 5 })],
      at,
    );

    expect(picked?.id).toBe('b');
  });

  it('пропускает взятые в работу идеи и те, у которых not_before в будущем', () => {
    const picked = pickFirstIdea(
      [
        row({ id: 'used', status: 'used', priority: 100 }),
        row({ id: 'later', priority: 50, notBefore: new Date(at.getTime() + 1000) }),
        row({ id: 'ok', priority: 2 }),
      ],
      at,
    );

    expect(picked?.id).toBe('ok');
  });

  it('пустая очередь и одна просроченная идея', () => {
    expect(pickFirstIdea([], at)).toBeNull();
    expect(
      pickFirstIdea([row({ id: 'old', notBefore: new Date(at.getTime() - 1000) })], at)?.id,
    ).toBe('old');
  });
});

describe('plannedFromSeed и IDEATION_IDEAS_COUNT', () => {
  it('вставленная идея переходит в форму `scheduleArticle` без потерь', () => {
    const notBefore = new Date('2026-11-25T00:00:00.000Z');
    const planned = plannedFromSeed({
      id: 'idea-9',
      title: 'Кресло для чтения',
      angle: 'для маленького угла',
      keywordId: 'keyword-9',
      keyword: 'кресло для чтения',
      priority: 12,
      status: 'planned',
      notBefore,
    });

    expect(planned).toEqual({
      id: 'idea-9',
      title: 'Кресло для чтения',
      angle: 'для маленького угла',
      keywordId: 'keyword-9',
      keyword: 'кресло для чтения',
      priority: 12,
      notBefore,
    });
  });

  it('число идей: по умолчанию, из окружения, мусор — ошибка', () => {
    expect(ideationIdeasCount({})).toBe(IDEATION_IDEAS_DEFAULT);
    expect(ideationIdeasCount({ IDEATION_IDEAS_COUNT: '' })).toBe(IDEATION_IDEAS_DEFAULT);
    expect(ideationIdeasCount({ IDEATION_IDEAS_COUNT: '25' })).toBe(25);
    expect(() => ideationIdeasCount({ IDEATION_IDEAS_COUNT: 'abc' })).toThrow(AppError);
  });
});

describe('онбординг: режим бесплатных моделей', () => {
  it('freeOnly доходит до провайдеров: идею генерируем бесплатной моделью', async () => {
    const stub = createIdeation();

    await runIdeationForProject(project(), { ...stub.ports, freeOnly: true });

    expect(stub.buildDeps.mock.calls[0]?.[1]).toEqual({ freeOnly: true });
    expect(stub.logs.join('\n')).toContain('модели бесплатные');
  });

  it('без флага провайдеры собираются в обычном режиме', async () => {
    const stub = createIdeation();

    await runIdeationForProject(project(), stub.ports);

    expect(stub.buildDeps.mock.calls[0]?.[1]).toEqual({ freeOnly: false });
    expect(stub.logs.join('\n')).toContain('модели обычные');
  });
});
