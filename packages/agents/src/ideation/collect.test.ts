/**
 * Тесты сбора кандидатов: поисковые источники (выдача и подсказки) могут
 * молчать, а идеи обязаны собираться из страниц сайта. Сети нет — все
 * источники подменены стабами, которые сами решают, ответить, отдать пусто
 * или бросить ошибку.
 */

import { describe, expect, it } from 'vitest';
import { AppError } from '@seoart/shared';
import type { CrawlArtifact } from '../pipeline/artifacts';
import { stubLlm } from '../pipeline/testSupport';
import type { SerpProvider, SerpResult, SuggestProvider } from '../serp';
import { assertNonEmpty, collectCandidates, serpQueries, type CollectOptions } from './collect';
import { generateIdeas } from './generateIdeas';
import type { RawCandidate } from './collect';
import type { IdeationContext, IdeationDeps } from './types';

/** Miss из журнала сбора — форма из `CollectOptions['onSourceMiss']`. */
type Miss = Parameters<NonNullable<CollectOptions['onSourceMiss']>>[0];

// ── Стабы источников ────────────────────────────────────────────────────────

/** Стаб выдачи: handler решает, что отдать (или чем бросить) по запросу. */
function serpStub(handle: (query: string) => SerpResult[]): SerpProvider & {
  readonly queries: readonly string[];
} {
  const queries: string[] = [];
  return {
    name: 'scripted-serp',
    queries,
    async search(query: string, limit: number): Promise<SerpResult[]> {
      queries.push(query);
      return handle(query).slice(0, limit);
    },
  };
}

/** Стаб подсказок: та же схема — ответ, пусто или ошибка. */
function suggestStub(handle: (query: string) => string[]): SuggestProvider & {
  readonly queries: readonly string[];
} {
  const queries: string[] = [];
  return {
    name: 'scripted-suggest',
    queries,
    async suggestions(query: string, limit: number): Promise<string[]> {
      queries.push(query);
      return handle(query).slice(0, limit);
    },
  };
}

/** Так падает живая fallback-цепочка Bing + DDG, когда молчат оба источника. */
function serpUnavailable(): SerpProvider {
  return {
    name: 'bing+ddg',
    async search(): Promise<SerpResult[]> {
      throw new AppError('external_service_error', 'Поиск не дал результатов ни у одного источника');
    },
  };
}

/** Поймать ошибку вызова — синхронного или промиса, чтобы проверить её код. */
async function errorOf(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error: unknown) {
    return error;
  }
  return null;
}

// ── Фикстуры ────────────────────────────────────────────────────────────────

/** Живой случай из онбординга: crawl прошёл, выдача по домену пустая. */
const SITE_CRAWL: CrawlArtifact = {
  pages: [
    {
      url: 'https://robo-fab.ru/',
      path: '/',
      title: 'Робофабрика — робототехника для детей',
      description: 'Кружки и соревнования по робототехнике.',
      isKey: true,
    },
    {
      url: 'https://robo-fab.ru/courses',
      path: '/courses',
      title: 'Курсы робототехники для школьников',
      description: '',
      isKey: false,
    },
  ],
  brandSummary: 'Робофабрика: кружки робототехники.',
  sitemapUsed: true,
};

const EMPTY_CRAWL: CrawlArtifact = { ...SITE_CRAWL, pages: [] };

function ctx(over: Partial<IdeationContext> = {}): IdeationContext {
  return {
    siteUrl: 'https://robo-fab.ru/',
    projectName: 'Робофабрика',
    language: 'ru',
    crawl: SITE_CRAWL,
    ...over,
  };
}

function deps(over: Partial<IdeationDeps> = {}): IdeationDeps {
  return {
    serp: serpUnavailable(),
    suggest: suggestStub(() => ['робофабрика отзывы', 'кружок робототехники цена']),
    llm: stubLlm(() => ({ object: { ideas: [] } })),
    ...over,
  };
}

function serpResults(): SerpResult[] {
  return [
    {
      url: 'https://wiki.ru/robo-fab',
      title: 'Робофабрика в Москве',
      snippet: 'Сеть мастерских с 3D-принтерами.',
    },
  ];
}

/** Метки источников одной фразы, например `ddg+sitemap`; `<нет>` — фразы нет. */
function sourcesFor(candidates: readonly RawCandidate[], normalized: string): string {
  const found = candidates.find((c) => c.normalized === normalized);
  if (found === undefined) {
    return '<нет>';
  }
  return [...found.sources].sort().join('+');
}

// ── Выдача недоступна или пуста ─────────────────────────────────────────────

describe('collectCandidates: выдача — дополнительный источник', () => {
  it('ошибка выдачи не роняет сбор: кандидаты из crawl и подсказок остаются', async () => {
    const candidates = await collectCandidates(ctx(), deps({ serp: serpUnavailable() }));

    expect(candidates.length).toBeGreaterThan(0);
    // Страницы сайта и подсказки на месте.
    expect(sourcesFor(candidates, 'робофабрика робототехника детей')).toBe('sitemap');
    expect(sourcesFor(candidates, 'курсы робототехники школьников')).toBe('sitemap');
    expect(sourcesFor(candidates, 'робофабрика отзывы')).toBe('suggest');
    // Фраз из выдачи нет ни одной.
    expect(candidates.some((c) => c.sources.has('ddg'))).toBe(false);
  });

  it('пустая выдача — не ошибка: сбор продолжается', async () => {
    const candidates = await collectCandidates(ctx(), deps({ serp: serpStub(() => []) }));

    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.some((c) => c.sources.has('sitemap'))).toBe(true);
  });

  it('сбой выдачи не мешает генерации идей: generateIdeas отдаёт идеи из crawl', async () => {
    const pool = await collectCandidates(ctx(), deps({ serp: serpUnavailable() }));
    const phrase = pool[0]?.phrase ?? '';

    const d = deps({
      serp: serpUnavailable(),
      llm: stubLlm(() => ({
        object: {
          ideas: [
            {
              title: 'Робофабрика — робототехника для детей',
              angle: 'Кружки, соревнования, оборудование.',
              keyword: phrase,
              intent: 'informational',
            },
          ],
        },
      })),
    });

    const ideas = await generateIdeas(ctx({ count: 1 }), d);

    expect(ideas).toHaveLength(1);
    expect(ideas[0]?.keyword).toBe(phrase);
    expect(ideas[0]?.source).toBe('sitemap');
  });

  it('сбой подсказок тоже не роняет сбор: остаются страницы сайта', async () => {
    const suggest = suggestStub(() => {
      throw new AppError('external_service_error', 'Подсказки недоступны');
    });

    const candidates = await collectCandidates(ctx(), deps({ suggest }));

    expect(candidates.length).toBeGreaterThan(0);
    expect(sourcesFor(candidates, 'робофабрика робототехника детей')).toBe('sitemap');
    expect(candidates.some((c) => c.sources.has('suggest'))).toBe(false);
  });

  it('наш баг в источнике (internal_error) не прячется: сбор падает', async () => {
    const broken: SerpProvider = {
      name: 'broken',
      async search(): Promise<SerpResult[]> {
        throw new AppError('internal_error', 'Fallback-провайдер собран без источников выдачи');
      },
    };

    const error = await errorOf(() => collectCandidates(ctx(), deps({ serp: broken })));

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('internal_error');
  });
});

// ── Запросы к выдаче: узкий и широкий ───────────────────────────────────────

describe('serpQueries: узкий запрос и запасной широкий', () => {
  it('список запросов: сначала домен с названием, потом только название', () => {
    expect(serpQueries(ctx())).toEqual(['robo-fab.ru Робофабрика', 'Робофабрика']);
  });

  it('пустой домен или пустое название не порождают дублей и пустых запросов', () => {
    expect(serpQueries(ctx({ siteUrl: '', projectName: 'Робофабрика' }))).toEqual(['Робофабрика']);
    expect(serpQueries(ctx({ projectName: '   ' }))).toEqual(['robo-fab.ru']);
  });
});

describe('collectCandidates: второй запрос только когда первый пуст', () => {
  it('нормальная выдача — ровно один вызов, широкого запроса нет', async () => {
    const serp = serpStub(() => serpResults());

    const candidates = await collectCandidates(ctx(), deps({ serp }));

    expect(serp.queries).toEqual(['robo-fab.ru Робофабрика']);
    expect(sourcesFor(candidates, 'робофабрика москве')).toBe('ddg');
  });

  it('узкий запрос пуст — пробуется широкий, его фразы помечены ddg', async () => {
    const serp = serpStub((query) => (query.includes(' ') ? [] : serpResults()));

    const candidates = await collectCandidates(ctx(), deps({ serp }));

    expect(serp.queries).toEqual(['robo-fab.ru Робофабрика', 'Робофабрика']);
    expect(sourcesFor(candidates, 'робофабрика москве')).toBe('ddg');
  });

  it('узкий запрос упал — широкий всё равно отправляется', async () => {
    const serp = serpStub((query) => {
      if (query.includes('robo-fab.ru')) {
        throw new AppError('external_service_error', 'Поиск не дал результатов ни у одного источника');
      }
      return serpResults();
    });

    const candidates = await collectCandidates(ctx(), deps({ serp }));

    expect(serp.queries).toEqual(['robo-fab.ru Робофабрика', 'Робофабрика']);
    expect(sourcesFor(candidates, 'робофабрика москве')).toBe('ddg');
  });

  it('оба запроса пусты — кандидатов от выдачи нет, но и ошибки нет', async () => {
    const serp = serpStub(() => []);

    const candidates = await collectCandidates(ctx(), deps({ serp }));

    expect(serp.queries).toEqual(['robo-fab.ru Робофабрика', 'Робофабрика']);
    expect(candidates.some((c) => c.sources.has('ddg'))).toBe(false);
    expect(candidates.length).toBeGreaterThan(0);
  });
});

// ── Дедупликация, метки источников и пустой сбор ────────────────────────────

describe('collectCandidates: метки источников и дедупликация', () => {
  it('метки корректны: sitemap у страниц, suggest у подсказок, ddg у выдачи', async () => {
    const candidates = await collectCandidates(ctx(), deps({ serp: serpStub(() => serpResults()) }));

    expect(sourcesFor(candidates, 'робофабрика робототехника детей')).toBe('sitemap');
    expect(sourcesFor(candidates, 'кружок робототехники цена')).toBe('suggest');
    expect(sourcesFor(candidates, 'робофабрика москве')).toBe('ddg');
  });

  it('одна фраза из двух источников остаётся одним кандидатом с двумя метками', async () => {
    const serp = serpStub(() => [
      { url: 'https://robo-fab.ru/courses', title: 'Курсы робототехники для школьников', snippet: '' },
    ]);

    const candidates = await collectCandidates(ctx(), deps({ serp }));
    const matches = candidates.filter((c) => c.normalized === 'курсы робототехники школьников');

    expect(matches).toHaveLength(1);
    expect(sourcesFor(candidates, 'курсы робототехники школьников')).toBe('ddg+sitemap');
    expect(matches[0]?.occurrences).toBeGreaterThan(1);
  });

  it('все источники пусты — кандидатов нет, и это validation_error', async () => {
    const emptyCtx = ctx({ crawl: EMPTY_CRAWL });
    const emptyDeps = deps({ serp: serpStub(() => []), suggest: suggestStub(() => []) });

    const candidates = await collectCandidates(emptyCtx, emptyDeps);
    expect(candidates).toHaveLength(0);

    const assertError = await errorOf(() => assertNonEmpty(candidates));
    expect(assertError).toBeInstanceOf(AppError);
    expect((assertError as AppError).code).toBe('validation_error');

    const generateError = await errorOf(() => generateIdeas(emptyCtx, emptyDeps));
    expect(generateError).toBeInstanceOf(AppError);
    expect((generateError as AppError).code).toBe('validation_error');
  });

  it('пустой crawl спасается живыми подсказками: ошибки нет', async () => {
    const candidates = await collectCandidates(
      ctx({ crawl: EMPTY_CRAWL }),
      deps({ serp: serpStub(() => []) }),
    );

    expect(sourcesFor(candidates, 'робофабрика отзывы')).toBe('suggest');
    expect(() => assertNonEmpty(candidates)).not.toThrow();
  });
});

// ── Журнал сбоев источников ─────────────────────────────────────────────────

describe('collectCandidates: журнал того, что источник ничего не дал', () => {
  it('onSourceMiss получает источник, запрос и причину', async () => {
    const misses: Miss[] = [];
    const serp = serpStub((query) => {
      if (query.includes('robo-fab.ru')) {
        throw new AppError('external_service_error', 'Поиск не дал результатов ни у одного источника');
      }
      return [];
    });

    await collectCandidates(ctx(), deps({ serp }), {
      onSourceMiss: (info) => misses.push(info),
    });

    expect(misses).toEqual([
      { source: 'serp', query: 'robo-fab.ru Робофабрика', reason: 'external_service_error' },
      { source: 'serp', query: 'Робофабрика', reason: 'empty' },
    ]);
  });

  it('сбой подсказок попадает в журнал с source=suggest', async () => {
    const misses: Miss[] = [];
    const suggest = suggestStub(() => {
      throw new AppError('external_service_error', 'Подсказки недоступны');
    });

    await collectCandidates(ctx(), deps({ serp: serpStub(() => serpResults()), suggest }), {
      onSourceMiss: (info) => misses.push(info),
    });

    expect(misses).toEqual([
      { source: 'suggest', query: 'Робофабрика', reason: 'external_service_error' },
    ]);
  });

  it('живые источники — журнала нет', async () => {
    const misses: Miss[] = [];

    await collectCandidates(ctx(), deps({ serp: serpStub(() => serpResults()) }), {
      onSourceMiss: (info) => misses.push(info),
    });

    expect(misses).toEqual([]);
  });
});
