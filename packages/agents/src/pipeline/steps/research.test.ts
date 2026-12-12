import { describe, expect, it, vi } from 'vitest';

import { AppError } from '@seoart/shared';
import { createFallbackSerpProvider } from '../../serp';
import type { SerpProvider, SerpResult, SuggestProvider } from '../../serp';
import type { CrawledPage } from '../artifacts';
import { runResearch, type ResearchFallbackNotice } from './research';
import { stubSerp, stubSuggest, type StubSerp } from '../testSupport';
import type { PipelineDeps } from '../types';

/**
 * Шаг `research`: 3–5 источников с тезисами и вопросы людей.
 * Выдача и подсказки фиксированные — проверяем отбор: чужой сайт не должен
 * попадать в источники, один домен не должен занять весь список, а вопросы
 * должны отличаться от простых фраз.
 *
 * Второй слой — страницы сайта из `crawl`: пустая выдача и ошибка поиска
 * больше не роняют генерацию, но отмену и `internal_error` прятать нельзя.
 */

const RESULTS: SerpResult[] = [
  {
    url: 'https://coffee.blog/kak-vybrat',
    title: 'Как выбрать кофемолку',
    snippet: 'Жерновые модели мелют равномернее. Ножевые дешевле, но греют зерно.',
  },
  { url: 'https://mola.example/blog/uhod', title: 'Наша статья', snippet: 'Страница самого проекта.' },
  { url: 'https://other.site/reyting', title: 'Рейтинг', snippet: 'Топ моделей 2026 года.' },
  { url: 'https://other.site/vtoraya', title: 'Вторая этого же домена', snippet: 'Тоже полезно.' },
  { url: 'https://other.site/tretya', title: 'Третья этого же домена', snippet: 'Уже лишняя.' },
  { url: 'https://first.site/a', title: 'Первый другой домен', snippet: 'Первое предложение. Второе.' },
  { url: 'https://second.site/b', title: 'Ещё один домен', snippet: 'Короткий сниппет.' },
];

const SUGGESTIONS = [
  'как выбрать кофемолку',
  'кофемолка для дома',
  'почему кофемолка греет зерно',
  'жерновая или ножевая кофемолка',
];

/** Страницы сайта как их отдаёт шаг `crawl`: часть без description, есть дубли. */
const PAGES: CrawledPage[] = [
  {
    url: 'https://mola.example/',
    path: '/',
    title: 'Mola — жерновые кофемолки',
    description: 'Производим жерновые кофемолки для дома и маленьких кофеен.',
    isKey: true,
  },
  {
    url: 'https://mola.example/catalog',
    path: '/catalog',
    title: 'Каталог кофемолок',
    summary: 'Модели для дома. Размер помола регулируется.',
    isKey: true,
  },
  {
    url: 'https://mola.example/blog/kak-vybrat',
    path: '/blog/kak-vybrat',
    title: 'Как выбрать кофемолку',
    description: 'Жерновые мелют равномернее. Ножевые греют зерно.',
    isKey: false,
  },
];

function deps(serp: SerpProvider, suggest: SuggestProvider): PipelineDeps {
  return {
    llm: {
      name: 'stub',
      generate: async () => ({ model: 'stub', text: '', usage: { promptTokens: 0, completionTokens: 0, costUsd: 0 } }),
      generateStructured: async (_request, schema) => ({
        model: 'stub',
        text: '',
        usage: { promptTokens: 0, completionTokens: 0, costUsd: 0 },
        object: schema.parse({}),
      }),
    },
    serp,
    suggest,
  };
}

/** Выдача, которая всегда падает: так ведут себя Bing и DDG на нишевой теме. */
function failingSerp(error: unknown): StubSerp {
  const queries: string[] = [];
  return {
    name: 'failing-serp',
    queries,
    async search(query: string): Promise<SerpResult[]> {
      queries.push(query);
      throw error;
    },
  };
}

/** Так выглядит живая ошибка `createFallbackSerpProvider` после Bing + DDG. */
const LIVE_SERP_ERROR = new AppError('external_service_error', 'Поиск не дал результатов ни у одного источника', {
  details: { reason: 'empty_serp', providers: ['bing', 'ddg'] },
});

const baseInput = {
  keyword: 'кофемолка для дома',
  ideaTitle: 'Как выбрать кофемолку для дома',
  language: 'ru',
  siteHost: 'mola.example',
};

describe('runResearch', () => {
  it('берёт до пяти источников с разных доменов, исключая сайт проекта', async () => {
    const serp = stubSerp(RESULTS);
    const result = await runResearch(baseInput, deps(serp, stubSuggest(SUGGESTIONS)));

    expect(result.artifact.query).toBe('кофемолка для дома');
    expect(result.artifact.sources.map((source) => source.url)).toEqual([
      'https://coffee.blog/kak-vybrat',
      'https://other.site/reyting',
      'https://other.site/vtoraya',
      'https://first.site/a',
      'https://second.site/b',
    ]);
    expect(result.artifact.sources[0]?.thesis).toBe(
      'Жерновые модели мелют равномернее. Ножевые дешевле, но греют зерно.',
    );
    expect(result.usage).toEqual([]);
    expect(serp.queries).toEqual(['кофемолка для дома']);
  });

  it('оставляет из подсказок вопросительные формулировки', async () => {
    const result = await runResearch(baseInput, deps(stubSerp(RESULTS), stubSuggest(SUGGESTIONS)));

    expect(result.artifact.questions).toEqual([
      'как выбрать кофемолку',
      'почему кофемолка греет зерно',
    ]);
  });

  it('без вопросительных подсказок берёт фразы как есть', async () => {
    const flat = await runResearch(
      baseInput,
      deps(stubSerp(RESULTS), stubSuggest(['кофемолка для дома', 'кофемолка mola'])),
    );
    expect(flat.artifact.questions).toEqual(['кофемолка для дома', 'кофемолка mola']);
  });

  it('без ключевики ищет по заголовку идеи, без подсказок — работает дальше', async () => {
    const serp = stubSerp(RESULTS);
    const suggest = stubSuggest([]);
    suggest.suggestions = async () => {
      throw new Error('подсказки недоступны');
    };

    const result = await runResearch(
      { ...baseInput, keyword: undefined },
      deps(serp, suggest as unknown as ReturnType<typeof stubSuggest>),
    );

    expect(result.artifact.query).toBe('Как выбрать кофемолку для дома');
    expect(serp.queries).toEqual(['Как выбрать кофемолку для дома']);
    expect(result.artifact.questions).toEqual([]);
  });

  it('пустой запрос — ошибка валидации, сеть не трогается', async () => {
    const serp = stubSerp(RESULTS);
    await expect(
      runResearch({ ...baseInput, keyword: '   ', ideaTitle: ' ' }, deps(serp, stubSuggest([]))),
    ).rejects.toMatchObject({ code: 'validation_error' });
    expect(serp.queries).toEqual([]);
  });

  it('пустая выдача — источники из страниц сайта, шаг не падает', async () => {
    const serp = stubSerp([]);
    const notices: ResearchFallbackNotice[] = [];

    const result = await runResearch(
      { ...baseInput, pages: PAGES, onFallback: (notice) => notices.push(notice) },
      deps(serp, stubSuggest(SUGGESTIONS)),
    );

    expect(result.artifact.sources.map((source) => source.url)).toEqual([
      'https://mola.example/',
      'https://mola.example/catalog',
      'https://mola.example/blog/kak-vybrat',
    ]);
    expect(result.artifact.sources[0]?.title).toBe('Mola — жерновые кофемолки');
    expect(result.artifact.sources[0]?.snippet).toBe(
      'Производим жерновые кофемолки для дома и маленьких кофеен.',
    );
    // Тезис — первые два предложения текста страницы, ничего не выдумывается.
    expect(result.artifact.sources[1]?.thesis).toBe('Модели для дома. Размер помола регулируется.');
    expect(notices).toEqual([
      { reason: 'empty_serp', query: 'кофемолка для дома', sourcesFromPages: 3, serpError: 'empty' },
    ]);
    expect(serp.queries).toEqual(['кофемолка для дома']);
  });

  it('выдача упала — источники тоже из страниц сайта, ошибка только в журнале', async () => {
    const serp = failingSerp(LIVE_SERP_ERROR);
    const notices: ResearchFallbackNotice[] = [];

    const result = await runResearch(
      { ...baseInput, pages: PAGES, onFallback: (notice) => notices.push(notice) },
      deps(serp, stubSuggest(SUGGESTIONS)),
    );

    expect(result.artifact.sources).toHaveLength(3);
    expect(result.artifact.sources.every((source) => source.url.startsWith('https://mola.example'))).toBe(true);
    expect(notices).toEqual([
      {
        reason: 'serp_error',
        query: 'кофемолка для дома',
        sourcesFromPages: 3,
        serpError: 'external_service_error',
      },
    ]);
  });

  it('цепочка Bing+DDG без выдачи: шаг живёт, в журнале причина с кодом провайдера', async () => {
    // Живая сборка deps: `createFallbackSerpProvider` бросает external_service_error,
    // когда оба бесплатных источника молчат — ровно то, что уронило прогон «робофабрики».
    const silent = (name: string): SerpProvider => ({
      name,
      async search(): Promise<SerpResult[]> {
        return [];
      },
    });
    const notices: ResearchFallbackNotice[] = [];

    const result = await runResearch(
      { ...baseInput, pages: PAGES, onFallback: (notice) => notices.push(notice) },
      deps(createFallbackSerpProvider([silent('bing'), silent('ddg')]), stubSuggest([])),
    );

    expect(result.artifact.sources.map((source) => source.url)).toEqual([
      'https://mola.example/',
      'https://mola.example/catalog',
      'https://mola.example/blog/kak-vybrat',
    ]);
    expect(notices).toEqual([
      {
        reason: 'serp_error',
        query: 'кофемолка для дома',
        sourcesFromPages: 3,
        serpError: 'external_service_error',
      },
    ]);
  });

  it('при непустой выдаче страницы сайта не используются', async () => {
    const notices: ResearchFallbackNotice[] = [];

    const result = await runResearch(
      { ...baseInput, pages: PAGES, onFallback: (notice) => notices.push(notice) },
      deps(stubSerp(RESULTS), stubSuggest(SUGGESTIONS)),
    );

    expect(result.artifact.sources.map((source) => source.url)).toEqual([
      'https://coffee.blog/kak-vybrat',
      'https://other.site/reyting',
      'https://other.site/vtoraya',
      'https://first.site/a',
      'https://second.site/b',
    ]);
    expect(notices).toEqual([]);
  });

  it('ни выдачи, ни страниц — прежняя external_service_error', async () => {
    const error = await runResearch(baseInput, deps(stubSerp([]), stubSuggest(SUGGESTIONS))).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('external_service_error');
    expect((error as AppError).message).toBe('Поиск не дал результатов');
    expect((error as AppError).details).toMatchObject({ reason: 'empty_serp' });
  });

  it('выдача и страницы пусты одинаково: источник упал — та же ошибка', async () => {
    await expect(
      runResearch(
        { ...baseInput, pages: [], onFallback: () => undefined },
        deps(failingSerp(LIVE_SERP_ERROR), stubSuggest([])),
      ),
    ).rejects.toMatchObject({
      code: 'external_service_error',
      details: { serp: { reason: 'serp_error', error: 'external_service_error' } },
    });
  });

  it('внутреннюю ошибку выдачи не прячем за страницами сайта', async () => {
    const notices: ResearchFallbackNotice[] = [];

    await expect(
      runResearch(
        { ...baseInput, pages: PAGES, onFallback: (notice) => notices.push(notice) },
        deps(failingSerp(new AppError('internal_error', 'Ошибка в нашем коде')), stubSuggest([])),
      ),
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect(notices).toEqual([]);
  });

  it('снятую задачу не превращаем в источники из страниц', async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });

    await expect(
      runResearch(
        { ...baseInput, pages: PAGES, signal: controller.signal },
        deps(failingSerp(abort), stubSuggest([])),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('страницы с одинаковым URL попадают в источники один раз', async () => {
    const withDupes: CrawledPage[] = [
      ...PAGES,
      { url: 'https://mola.example/catalog', path: '/catalog', title: 'Каталог кофемолок', isKey: true },
      { url: 'https://mola.example/blog/kak-vybrat#2', path: '/blog/kak-vybrat', title: 'Тот же адрес', isKey: false },
    ];

    const result = await runResearch(
      { ...baseInput, pages: withDupes, onFallback: () => undefined },
      deps(stubSerp([]), stubSuggest([])),
    );

    expect(result.artifact.sources.map((source) => source.url)).toEqual([
      'https://mola.example/',
      'https://mola.example/catalog',
      'https://mola.example/blog/kak-vybrat',
    ]);
  });

  it('из страниц берёт не больше пяти', async () => {
    const many: CrawledPage[] = Array.from({ length: 8 }, (_, index) => ({
      url: `https://mola.example/page-${String(index)}`,
      path: `/page-${String(index)}`,
      title: `Страница ${String(index)}`,
      description: `Текст страницы ${String(index)}.`,
      isKey: false,
    }));

    const result = await runResearch(
      { ...baseInput, pages: many, onFallback: () => undefined },
      deps(stubSerp([]), stubSuggest([])),
    );

    expect(result.artifact.sources).toHaveLength(5);
    expect(result.artifact.sources.at(-1)?.url).toBe('https://mola.example/page-4');
  });

  it('ключевые страницы идут раньше остальных', async () => {
    const mixed: CrawledPage[] = [
      { url: 'https://mola.example/blog/a', path: '/blog/a', title: 'Блог-статья', description: 'Текст.', isKey: false },
      { url: 'https://mola.example/', path: '/', title: 'Главная', description: 'О производстве.', isKey: true },
      { url: 'https://mola.example/blog/b', path: '/blog/b', title: 'Ещё статья', description: 'Текст.', isKey: false },
      { url: 'https://mola.example/services', path: '/services', title: 'Услуги', description: 'Роботизация.', isKey: true },
    ];

    const result = await runResearch(
      { ...baseInput, pages: mixed, onFallback: () => undefined },
      deps(stubSerp([]), stubSuggest([])),
    );

    expect(result.artifact.sources.map((source) => source.url)).toEqual([
      'https://mola.example/',
      'https://mola.example/services',
      'https://mola.example/blog/a',
      'https://mola.example/blog/b',
    ]);
  });

  it('страницы без текста и с битым адресом в источники не попадают', async () => {
    const dirty: CrawledPage[] = [
      { url: '/catalog', path: '/catalog', title: 'Относительный адрес', description: 'Текст.', isKey: true },
      { url: 'ftp://mola.example/file', path: '/file', title: 'Не http', isKey: true },
      { url: 'https://mola.example/empty', path: '/empty', title: '   ', summary: ' ', isKey: true },
      { url: 'https://mola.example/ok', path: '/ok', title: 'Живая страница', description: 'Есть чем подкрепиться.', isKey: false },
    ];

    const result = await runResearch(
      { ...baseInput, pages: dirty, onFallback: () => undefined },
      deps(stubSerp([]), stubSuggest([])),
    );

    expect(result.artifact.sources.map((source) => source.url)).toEqual(['https://mola.example/ok']);
  });

  it('о fallback сообщает в stdout, если журнал не передали', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      await runResearch({ ...baseInput, pages: PAGES }, deps(stubSerp([]), stubSuggest([])));
      // Значения снимаем до mockRestore: он очищает историю вызовов.
      const [message, notice] = info.mock.calls[0] ?? [];
      expect(String(message)).toContain('fallback');
      expect(notice).toMatchObject({ reason: 'empty_serp', sourcesFromPages: 3 });
    } finally {
      info.mockRestore();
    }
  });
});
