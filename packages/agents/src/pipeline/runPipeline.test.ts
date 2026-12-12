import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppError } from '@seoart/shared';
import { runPipeline } from './runPipeline';
import { createLocalStorage } from '../storage';
import { stubDns, stubFetch, stubImages, stubLlm, stubSerp, stubSuggest } from './testSupport';
import type {
  CrawlArtifact,
  OutlineArtifact,
  PipelineArtifacts,
  ResearchArtifact,
  WriteArtifact,
} from './artifacts';
import { PIPELINE_STEPS } from './types';
import type { PipelineContext, PipelineDeps, StepFinishEvent, StepName, StepStartEvent } from './types';
import type { LlmRequest } from '../llm';

/**
 * Оркестратор: порядок шагов, учёт стоимости, пропуск необязательного шага,
 * отмена, падение на середине и — главное — перезапуск одного шага по
 * готовым артефактам без повтора предыдущих.
 */

const SITE = 'https://mola.example';

const SITEMAP = `<?xml version="1.0"?><urlset><url><loc>${SITE}/</loc></url><url><loc>${SITE}/catalog</loc></url></urlset>`;
const HOME = `<html><head><title>Mola — жерновые кофемолки</title><meta name="description" content="Кофемолки Mola для дома." /></head>
<body><h1>Mola</h1><p>Делаем жерновые кофемолки.</p><a href="/catalog">Каталог</a></body></html>`;
const CATALOG = '<html><head><title>Каталог кофемолок</title></head><body><h1>Каталог</h1><p>Модели для дома.</p></body></html>';

function paragraph(): string {
  return Array.from({ length: 25 }, () => 'Жерновой помол равномерный и не греет зерно').join(' ');
}

const ARTICLE = [
  '## Виды помольных систем',
  '',
  paragraph(),
  paragraph(),
  '',
  '## Что проверить в магазине',
  '',
  paragraph(),
  'Смотрите каталог кофемолок перед покупкой.',
  paragraph(),
  '',
  '## Выводы',
  '',
  paragraph(),
  paragraph(),
  '',
].join('\n');

const OUTLINE_OBJECT = {
  title: 'Как выбрать кофемолку для дома',
  targetWords: 1800,
  intents: ['информационный'],
  sections: [
    { heading: 'Виды помольных систем', thesis: 'Жерновые и ножевые', wordsTarget: 700 },
    { heading: 'Что проверить в магазине', thesis: 'Ровность помола', wordsTarget: 600 },
    { heading: 'Выводы', thesis: 'Итог', wordsTarget: 400 },
  ],
};

function responder(request: LlmRequest): { text: string } | { object: unknown } {
  const system = request.system ?? '';
  if (system.includes('фактчекер')) {
    return {
      object: {
        corrections: [
          { original: 'не греет зерно', replacement: 'не перегревает зерно', reason: 'формулировка источника' },
        ],
        citations: [{ url: 'https://coffee.blog/kak-vybrat', quote: 'Жерновые модели мелют равномернее.' }],
      },
    };
  }
  if (system.includes('редактор SEO-статьи')) {
    return { object: OUTLINE_OBJECT };
  }
  if (system.includes('метаданные')) {
    return {
      object: {
        headline: 'Как выбрать кофемолку для дома',
        metaTitle: 'Как выбрать кофемолку для дома',
        metaDescription: 'Жерновой помол, ровность помола и что проверить в магазине перед покупкой.',
        metaKeywords: ['кофемолка', 'жернова'],
        tags: ['жернова', 'помол'],
        slug: 'kak-vybrat-kofemolku',
      },
    };
  }
  if (request.prompt.includes('Опиши в 3–5 предложениях')) {
    return { text: 'Mola — производитель жерновых кофемолок для дома и маленьких кофеен.' };
  }
  return { text: ARTICLE };
}

const CONTEXT: PipelineContext = {
  projectId: 'p-1',
  projectName: 'Mola',
  siteUrl: `${SITE}/`,
  language: 'ru',
  idea: { title: 'Как выбрать кофемолку для дома', keyword: 'кофемолка для дома', angle: 'для дома' },
  articlePath: '/blog/kak-vybrat-kofemolku',
  blogBasePath: '/blog',
};

let rootDir = '';

beforeAll(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'seobot-pipeline-test-'));
});

afterAll(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

interface Harness {
  readonly deps: PipelineDeps;
  readonly requested: readonly string[];
  readonly serpQueries: readonly string[];
  readonly llm: ReturnType<typeof stubLlm>;
}

function harness(answer: (request: LlmRequest) => { text: string } | { object: unknown } = responder): Harness {
  const fetchImpl = stubFetch([
    { url: `${SITE}/sitemap.xml`, body: SITEMAP },
    { url: `${SITE}/`, body: HOME },
    { url: `${SITE}/catalog`, body: CATALOG },
  ]);
  const serp = stubSerp([
    {
      url: 'https://coffee.blog/kak-vybrat',
      title: 'Как выбрать кофемолку',
      snippet: 'Жерновые модели мелют равномернее. Ножевые дешевле.',
    },
    { url: 'https://grind.info/pomol', title: 'О помоле', snippet: 'Тонкий помол подходит для эспрессо.' },
  ]);
  const llm = stubLlm(answer);

  return {
    deps: {
      llm,
      serp,
      suggest: stubSuggest(['как выбрать кофемолку', 'кофемолка для дома']),
      images: stubImages(),
      storage: createLocalStorage({ rootDir, publicBaseUrl: 'https://cdn.example.test/media' }),
      fetch: fetchImpl,
      dns: stubDns({ 'mola.example': ['93.184.216.34'] }),
    },
    requested: fetchImpl.requested,
    serpQueries: serp.queries,
    llm,
  };
}

function recorder(): {
  readonly starts: StepName[];
  readonly finishes: StepFinishEvent[];
  readonly hooks: { onStepStart(e: StepStartEvent): void; onStepFinish(e: StepFinishEvent): void };
} {
  const starts: StepName[] = [];
  const finishes: StepFinishEvent[] = [];
  return {
    starts,
    finishes,
    hooks: {
      onStepStart: (event) => {
        starts.push(event.step);
      },
      onStepFinish: (event) => {
        finishes.push(event);
      },
    },
  };
}

describe('runPipeline', () => {
  it('ведёт восемь шагов по порядку и складывает артефакты', async () => {
    const { deps } = harness();
    const { starts, finishes, hooks } = recorder();

    const result = await runPipeline(CONTEXT, deps, hooks);

    expect(starts).toEqual([...PIPELINE_STEPS]);
    expect(result.executed).toEqual([...PIPELINE_STEPS]);
    expect(result.reused).toEqual([]);
    expect(result.skipped).toEqual([]);

    expect(result.artifacts.crawl?.pages.map((page) => page.path)).toEqual(['/', '/catalog']);
    expect(result.artifacts.research?.sources).toHaveLength(2);
    expect(result.artifacts.outline?.sections).toHaveLength(3);
    expect(result.artifacts.write?.words).toBeGreaterThan(200);
    expect(result.artifacts['fact-check']?.citations).toHaveLength(1);
    expect(result.artifacts['internal-links']?.markdown).toContain('## Источники');
    expect(result.artifacts['cover-image']?.key).toContain('covers/p-1/');
    expect(result.artifacts.meta?.html).toContain('<h2');

    expect(result.usage).toHaveLength(5);
    expect(result.costUsd).toBeCloseTo(5 * 0.0123, 6);
    expect(finishes.every((event) => event.status === 'succeeded')).toBe(true);
    expect(finishes.find((event) => event.step === 'outline')?.usage).toHaveLength(1);
    expect(finishes.find((event) => event.step === 'internal-links')?.usage).toEqual([]);
  });

  it('пропускает cover-image без провайдера картинок и не роняет генерацию', async () => {
    const { deps } = harness();
    const { starts, hooks } = recorder();

    const result = await runPipeline(CONTEXT, { ...deps, images: undefined }, hooks);

    expect(result.skipped).toEqual(['cover-image']);
    expect(result.artifacts['cover-image']).toBeUndefined();
    expect(result.artifacts.meta?.metaTitle).toContain('кофемолку');
    expect(starts).toEqual(
      PIPELINE_STEPS.filter((step) => step !== 'cover-image'),
    );
  });

  it('даёт research страницы из crawl: пустая выдача не роняет генерацию', async () => {
    const { deps } = harness();
    const { starts, hooks } = recorder();
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const result = await runPipeline(
        CONTEXT,
        { ...deps, serp: stubSerp([]) },
        hooks,
        { steps: ['crawl', 'research'] },
      );

      expect(starts).toEqual(['crawl', 'research']);
      expect(result.artifacts.research?.sources.map((source) => source.url)).toEqual([
        `${SITE}/`,
        `${SITE}/catalog`,
      ]);
      expect(result.artifacts.research?.sources[0]?.snippet).toContain('Кофемолки Mola');
      // Про fallback пишет сам шаг: в журнале воркера видно, что источники не из поиска.
      expect(String(info.mock.calls[0]?.[0])).toContain('fallback');
      expect(info.mock.calls[0]?.[1]).toMatchObject({ sourcesFromPages: 2 });
    } finally {
      info.mockRestore();
    }
  });

  it('перезапускает один шаг по готовым артефактам, не трогая предыдущие', async () => {
    const { deps, requested, serpQueries, llm } = harness();
    const { starts, hooks } = recorder();

    const prepared: PipelineArtifacts = {
      crawl: {
        pages: [{ url: `${SITE}/catalog`, path: '/catalog', title: 'Каталог кофемолок', isKey: true }],
        brandSummary: 'Mola — производитель кофемолок.',
        sitemapUsed: true,
      } satisfies CrawlArtifact,
      research: {
        query: 'кофемолка для дома',
        sources: [
          {
            url: 'https://coffee.blog/kak-vybrat',
            title: 'Как выбрать кофемолку',
            snippet: 'Жерновые модели мелют равномернее.',
            thesis: 'Жерновые модели мелют равномернее.',
          },
        ],
        questions: ['как выбрать кофемолку'],
      } satisfies ResearchArtifact,
      outline: {
        title: 'Как выбрать кофемолку для дома',
        targetWords: 1800,
        sections: [
          { heading: 'Виды помольных систем', thesis: 'Жерновые и ножевые', wordsTarget: 700 },
          { heading: 'Выводы', thesis: 'Итог', wordsTarget: 500 },
        ],
        intents: [],
      } satisfies OutlineArtifact,
      write: { markdown: ARTICLE, words: 400 } satisfies WriteArtifact,
    };

    const result = await runPipeline(CONTEXT, deps, hooks, {
      steps: ['fact-check'],
      artifacts: prepared,
    });

    expect(starts).toEqual(['fact-check']);
    expect(result.executed).toEqual(['fact-check']);
    expect(result.reused).toEqual(['crawl', 'research', 'outline', 'write']);
    expect(result.skipped).toEqual(['internal-links', 'cover-image', 'meta']);
    expect(llm.textCalls).toHaveLength(0);
    expect(llm.structuredCalls).toHaveLength(1);
    expect(requested).toEqual([]);
    expect(serpQueries).toEqual([]);
    expect(result.artifacts['fact-check']?.citations).toHaveLength(1);
  });

  it('отказывается стартовать, если у шага нет обязательного предшественника', async () => {
    const { deps } = harness();
    const { starts, hooks } = recorder();

    await expect(runPipeline(CONTEXT, deps, hooks, { steps: ['meta'] })).rejects.toMatchObject({
      code: 'validation_error',
    });
    expect(starts).toEqual([]);
  });

  it('останавливается на отменённой задаче, не начав ни одного шага', async () => {
    const { deps } = harness();
    const { starts, hooks } = recorder();
    const controller = new AbortController();
    controller.abort();

    await expect(
      runPipeline(CONTEXT, deps, hooks, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect(starts).toEqual([]);
  });

  it('сообщает о провале шага и не идёт дальше', async () => {
    const { deps } = harness((request) => {
      if ((request.system ?? '').includes('блога компании')) {
        throw new AppError('rate_limited', 'Модель ограничила частоту');
      }
      return responder(request);
    });
    const { starts, finishes, hooks } = recorder();

    await expect(runPipeline(CONTEXT, deps, hooks)).rejects.toMatchObject({
      code: 'rate_limited',
    });

    expect(starts).toEqual(['crawl', 'research', 'outline', 'write']);
    expect(finishes.map((event) => [event.step, event.status])).toEqual([
      ['crawl', 'succeeded'],
      ['research', 'succeeded'],
      ['outline', 'succeeded'],
      ['write', 'failed'],
    ]);
    expect(finishes.at(-1)?.error?.code).toBe('rate_limited');
  });
});
