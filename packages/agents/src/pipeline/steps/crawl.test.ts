import { describe, expect, it } from 'vitest';

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import { runCrawl } from './crawl';
import { stubDns, stubFetch, stubLlm } from '../testSupport';
import type { PipelineDeps } from '../types';
import type { LlmRequest } from '../../llm';

/**
 * Шаг `crawl`: sitemap → страницы → профиль бренда. Сеть и модель подставлены,
 * поэтому тест проверяет обход, фильтры и артефакт, а не интернет.
 */

const SITE = 'https://mola.example';

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${SITE}/</loc></url>
  <url><loc>${SITE}/catalog</loc></url>
  <url><loc>${SITE}/blog/uhod</loc></url>
  <url><loc>https://other.example/page</loc></url>
</urlset>`;

function homePage(): string {
  return `<!doctype html><html><head><title>Mola — жерновые кофемолки</title>
<meta name="description" content="Кофемолки Mola для дома: жернова, помол, гарантия." /></head>
<body><h1>Mola</h1><p>Мы делаем жерновые кофемолки с 2014 года.</p>
<a href="/catalog">Каталог</a><a href="/blog/uhod">Уход</a></body></html>`;
}

const CATALOG_PAGE = `<html><head><title>Каталог кофемолок</title></head>
<body><h1>Каталог</h1><p>Двенадцать моделей для дома и кофейни.</p></body></html>`;

const UHOD_PAGE = `<html><head><title>Уход за жерновами</title></head>
<body><h1>Уход</h1><p>Чистите жернова раз в месяц.</p></body></html>`;

const DNS = { 'mola.example': ['93.184.216.34'] };

function llmAnswer(request: LlmRequest): { text: string } {
  expect(request.model).toBe('fast');
  return { text: 'Mola — производитель жерновых кофемолок для дома и маленьких кофеен.' };
}

function deps(fetchImpl: ReturnType<typeof stubFetch>, llm = stubLlm(llmAnswer)): PipelineDeps {
  return {
    llm,
    serp: { name: 'stub', search: async () => [] },
    suggest: { name: 'stub', suggestions: async () => [] },
    fetch: fetchImpl,
    dns: stubDns(DNS),
  };
}

const baseInput = {
  siteUrl: SITE,
  projectName: 'Mola',
  language: 'ru',
};

describe('runCrawl', () => {
  it('краулит страницы из sitemap, помечает ключевые и собирает профиль бренда', async () => {
    const fetchImpl = stubFetch([
      { url: `${SITE}/sitemap.xml`, body: SITEMAP },
      { url: `${SITE}/`, body: homePage() },
      { url: `${SITE}/catalog`, body: CATALOG_PAGE },
      { url: `${SITE}/blog/uhod`, body: UHOD_PAGE },
    ]);

    const result = await runCrawl(baseInput, deps(fetchImpl));

    expect(result.artifact.sitemapUsed).toBe(true);
    expect(result.artifact.brandSummary).toContain('производитель');
    expect(result.usage).toHaveLength(1);

    const paths = result.artifact.pages.map((page) => page.path);
    expect(paths).toEqual(['/', '/catalog', '/blog/uhod']);

    const home = result.artifact.pages[0];
    expect(home?.title).toBe('Mola — жерновые кофемолки');
    expect(home?.description).toContain('жернова');
    expect(home?.summary).toContain('Мы делаем жерновые кофемолки');
    expect(result.artifact.pages.map((page) => page.isKey)).toEqual([true, true, false]);
  });

  it('профиль бренда запрашивается с явным потолком выхода', async () => {
    const fetchImpl = stubFetch([
      { url: `${SITE}/sitemap.xml`, body: SITEMAP },
      { url: `${SITE}/`, body: homePage() },
    ]);
    const llm = stubLlm(llmAnswer);

    await runCrawl(baseInput, deps(fetchImpl, llm));

    expect(llm.textCalls[0]?.maxTokens).toBe(LLM_MAX_OUTPUT_TOKENS.crawl);
  });

  it('вход `maxTokens` важнее константы', async () => {
    const fetchImpl = stubFetch([
      { url: `${SITE}/sitemap.xml`, body: SITEMAP },
      { url: `${SITE}/`, body: homePage() },
    ]);
    const llm = stubLlm(llmAnswer);

    await runCrawl({ ...baseInput, maxTokens: 600 }, deps(fetchImpl, llm));

    expect(llm.textCalls[0]?.maxTokens).toBe(600);
  });

  it('ограничивает число страниц и не ходит на чужие домены', async () => {
    const fetchImpl = stubFetch([
      { url: `${SITE}/sitemap.xml`, body: SITEMAP },
      { url: `${SITE}/`, body: homePage() },
      { url: `${SITE}/catalog`, body: CATALOG_PAGE },
      { url: `${SITE}/blog/uhod`, body: UHOD_PAGE },
    ]);

    const result = await runCrawl({ ...baseInput, maxPages: 2 }, deps(fetchImpl));

    expect(result.artifact.pages).toHaveLength(2);
    expect(fetchImpl.requested.some((url) => url.includes('other.example'))).toBe(false);
  });

  it('разворачивает sitemap-индекс и продолжает обход без sitemap по ссылкам главной', async () => {
    const index = `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>${SITE}/sitemap-pages.xml</loc></sitemap>
</sitemapindex>`;
    const indexed = `<?xml version="1.0"?><urlset><url><loc>${SITE}/catalog</loc></url></urlset>`;
    const viaIndex = stubFetch([
      { url: `${SITE}/sitemap.xml`, body: index },
      { url: `${SITE}/sitemap-pages.xml`, body: indexed },
      { url: `${SITE}/`, body: homePage() },
      { url: `${SITE}/catalog`, body: CATALOG_PAGE },
    ]);
    const indexResult = await runCrawl(baseInput, deps(viaIndex));
    expect(indexResult.artifact.sitemapUsed).toBe(true);
    expect(indexResult.artifact.pages.map((page) => page.path)).toEqual(['/', '/catalog']);

    const withoutSitemap = stubFetch([
      { url: `${SITE}/`, body: homePage() },
      { url: `${SITE}/catalog`, body: CATALOG_PAGE },
      { url: `${SITE}/blog/uhod`, body: UHOD_PAGE },
    ]);
    const fallbackResult = await runCrawl(baseInput, deps(withoutSitemap));
    expect(fallbackResult.artifact.sitemapUsed).toBe(false);
    expect(fallbackResult.artifact.pages.map((page) => page.path)).toEqual([
      '/',
      '/catalog',
      '/blog/uhod',
    ]);
  });

  it('ходит по редиректу главной и сохраняет финальный адрес', async () => {
    const fetchImpl = stubFetch([
      { url: `${SITE}/sitemap.xml`, body: SITEMAP },
      { url: `${SITE}/`, redirectTo: `${SITE}/home` },
      { url: `${SITE}/home`, body: homePage() },
    ]);

    const result = await runCrawl(baseInput, deps(fetchImpl));
    expect(result.artifact.pages[0]?.path).toBe('/home');
  });

  it('отказывается краулить приватный адрес сайта и не делает ни одного запроса', async () => {
    const fetchImpl = stubFetch([]);
    await expect(runCrawl({ ...baseInput, siteUrl: 'http://127.0.0.1/' }, deps(fetchImpl))).rejects.toMatchObject({
      code: 'validation_error',
    });
    expect(fetchImpl.requested).toEqual([]);
  });

  it('отказывается, если домен сайта резолвится во внутреннюю сеть', async () => {
    const fetchImpl = stubFetch([]);
    const depsWithPrivateDns: PipelineDeps = {
      ...deps(fetchImpl),
      dns: stubDns({ 'mola.example': ['10.0.0.7'] }),
    };

    await expect(runCrawl(baseInput, depsWithPrivateDns)).rejects.toMatchObject({
      code: 'validation_error',
    });
    expect(fetchImpl.requested).toEqual([]);
  });

  it('не падает, если модель недоступна: профиль бренда собирается из страниц', async () => {
    const fetchImpl = stubFetch([
      { url: `${SITE}/sitemap.xml`, body: SITEMAP },
      { url: `${SITE}/`, body: homePage() },
      { url: `${SITE}/catalog`, body: CATALOG_PAGE },
    ]);
    const brokenLlm = stubLlm(() => {
      throw new AppError('rate_limited', 'Лимит модели');
    });

    const result = await runCrawl(baseInput, deps(fetchImpl, brokenLlm));

    expect(result.usage).toEqual([]);
    expect(result.artifact.brandSummary).toContain('Mola');
    expect(result.artifact.brandSummary).toContain('Каталог кофемолок');
  });

  it('сайт без единой доступной страницы — ошибка шага, а не пустой артефакт', async () => {
    const fetchImpl = stubFetch([]);
    await expect(runCrawl(baseInput, deps(fetchImpl))).rejects.toMatchObject({
      code: 'external_service_error',
    });
  });
});
