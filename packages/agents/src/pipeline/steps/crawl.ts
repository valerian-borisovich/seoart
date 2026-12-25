/**
 * Шаг `crawl`: обход сайта клиента.
 *
 * Ход:
 * 1. проверяем адрес сайта (строка + DNS) и читаем `sitemap.xml`
 *    (или `sitemap_index.xml`: если это индекс — читаем дочерние sitemap);
 * 2. если sitemap'а нет, стартуем с главной страницы и разбираем её ссылки;
 * 3. качаем страницы — главная и до `maxPages` (40) других, разворачивая
 *    обнаруженные ссылки, если sitemap дал мало страниц;
 * 4. из каждой страницы берём title, description, краткое содержание и признак
 *    ключевой страницы; адрес после редиректов — канонический для записи.
 *
 * Каждый HTTP-запрос (sitemap, дочерние sitemap, каждая страница и каждый
 * редирект) идёт через `fetchPublicPage`: проверка публичности, DNS-резолв
 * с повторной проверкой всех адресов, закрепление IP в запросе (без
 * повторного резолва — DNS-rebinding закрыт), потоковое чтение с потолком
 * ответа 2 МБ и таймаут 10 с.
 *
 * Профиль бренда — единственная часть шага, которая зовёт языковую модель
 * («дешёвая» модель по таблице дизайна). Если модель недоступна, профиль
 * собирается из title/description страниц: без него генерация вставать не должна.
 */

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import { parseSitemap } from '../../serp';
import { crawlArtifactSchema, type CrawlArtifact, type CrawledPage } from '../artifacts';
import { pagePath, pageSummary, parseHtmlPage, pathDepth } from '../htmlExtract';
import {
  CRAWL_MAX_BYTES,
  CRAWL_TIMEOUT_MS,
  assertPublicTarget,
  defaultPublicFetch,
  fetchPublicPage,
  systemDnsResolver,
  type FetchedResource,
} from '../netGuard';
import { buildBrandSummaryPrompt } from '../prompts';
import { collapseInline, dedupe, truncate } from '../text';
import {
  STEP_DEFAULT_MODEL,
  abortError,
  defineStep,
  type CrawlFetch,
  type DnsResolver,
  type PipelineDeps,
  type StepResult,
} from '../types';
import type { ModelAlias } from '../../llm';

/** Сколько страниц берём с сайта: столько же, сколько живёт в `project_pages`. */
export const CRAWL_MAX_PAGES = 40;

/** Файлы, которые не являются страницами: их не краулим. */
const NON_PAGE_RE =
  /\.(pdf|jpe?g|png|gif|webp|svg|ico|xml|json|zip|rar|7z|mp[34]|avi|mov|webm|css|js|txt|md|csv)$/i;

/** Служебные разделы: вход, корзина, теги, поиск — контентной ценности нет. */
const SKIP_PATH_RE =
  /\/(login|signin|signup|register|cart|checkout|account|admin|api|search|privacy|terms|cookies|tag|tags|author|feed|amp)(\/|$)/i;

/** Признак ключевой страницы: продукт, услуга, контакты, «о нас». */
const KEY_PATH_RE =
  /(about|contact|product|service|catalog|catalogue|price|pricing|delivery|payment|team|company|case|faq|контакт|услуг|товар|каталог|цена|стоимость|доставка|оплат|о-нас|о-компании)/iu;

export interface CrawlInput {
  readonly siteUrl: string;
  readonly projectName: string;
  readonly language: string;
  readonly maxPages?: number;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** Сколько дочерних sitemap читать в индексе. */
  readonly maxSitemapFiles?: number;
  readonly model?: ModelAlias;
  /** Потолок длины ответа профиля бренда: по умолчанию `LLM_MAX_OUTPUT_TOKENS.crawl`. */
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

/** Отмена задачи: её нельзя проглатывать как «страница не открылась». */
/** Отменена ли задача (обёртка нужна, чтобы TS не «сужал» флаг до false). */
function abortRequested(signal: AbortSignal | undefined): boolean {
  return signal !== undefined && signal.aborted;
}

function isAborted(error: unknown, signal: AbortSignal | undefined): boolean {
  if (abortRequested(signal)) {
    return true;
  }
  if (!(error instanceof AppError) || error.code !== 'internal_error') {
    return false;
  }
  const details = error.details as { readonly reason?: unknown } | undefined;
  return details?.reason === 'aborted';
}

interface NetworkOptions {
  readonly fetchImpl: CrawlFetch;
  readonly dns: DnsResolver;
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

function networkOptions(deps: PipelineDeps, input: CrawlInput): NetworkOptions {
  return {
    // Транспорт по умолчанию подключается к закреплённому IP (init.pin),
    // а не резолвит имя заново; тело читается потоково с лимитом maxBytes.
    fetchImpl: deps.fetch ?? defaultPublicFetch,
    dns: deps.dns ?? systemDnsResolver,
    timeoutMs: input.timeoutMs ?? CRAWL_TIMEOUT_MS,
    maxBytes: input.maxBytes ?? CRAWL_MAX_BYTES,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  };
}

/** Годится ли ссылка как внутренняя страница сайта. */
function isCrawlable(url: URL, origin: string): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false;
  }
  if (url.origin !== origin) {
    return false;
  }
  if (NON_PAGE_RE.test(url.pathname)) {
    return false;
  }
  return !SKIP_PATH_RE.test(url.pathname);
}

function isKeyPage(path: string): boolean {
  return pathDepth(path) <= 1 || KEY_PATH_RE.test(path);
}

/** Скачать и разобрать один sitemap; индекс разворачивается в список страниц. */
async function loadSitemapPages(
  sitemapUrl: string,
  network: NetworkOptions,
  maxChildren: number,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const resource = await fetchPublicPage(sitemapUrl, network);
  const parsed = parseSitemap(resource.body);
  if (parsed.kind === 'urlset') {
    return parsed.entries.map((entry) => entry.url);
  }

  const urls: string[] = [];
  for (const child of parsed.entries.slice(0, maxChildren)) {
    try {
      const childResource = await fetchPublicPage(child.url, network);
      urls.push(...parseSitemap(childResource.body).entries.map((entry) => entry.url));
    } catch (error) {
      if (isAborted(error, signal)) {
        throw error;
      }
    }
  }
  return urls;
}

async function loadSitemap(
  origin: string,
  network: NetworkOptions,
  input: CrawlInput,
): Promise<{ readonly urls: string[]; readonly used: boolean }> {
  const candidates = [`${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`];
  for (const candidate of candidates) {
    let urls: string[];
    try {
      urls = await loadSitemapPages(
        candidate,
        network,
        input.maxSitemapFiles ?? 5,
        input.signal,
      );
    } catch (error) {
      if (isAborted(error, input.signal)) {
        throw error;
      }
      continue;
    }
    if (urls.length > 0) {
      return { urls, used: true };
    }
  }
  return { urls: [], used: false };
}

/** Строка «заголовок — описание» для профиля бренда. */
function pageBrief(page: CrawledPage): string {
  const title = page.title ?? page.path;
  const description = page.description ?? page.summary ?? '';
  return description === '' ? title : `${title} — ${description}`;
}

async function summarizeBrand(
  input: CrawlInput,
  pages: readonly CrawledPage[],
  deps: PipelineDeps,
): Promise<{ readonly text: string; readonly usage: StepResult<CrawlArtifact>['usage'] }> {
  const keyBriefs = pages.filter((page) => page.isKey).map(pageBrief);
  const briefs = keyBriefs.length > 0 ? keyBriefs : pages.slice(0, 8).map(pageBrief);
  const fallback = truncate(
    `${input.projectName}: ${briefs.join('; ')}`,
    800,
  );

  const prompt = buildBrandSummaryPrompt({
    projectName: input.projectName,
    language: input.language,
    pages: briefs,
  });

  try {
    const answer = await deps.llm.generate({
      prompt: prompt.prompt,
      system: prompt.system,
      model: input.model ?? STEP_DEFAULT_MODEL.crawl,
      temperature: 0.2,
      maxTokens: input.maxTokens ?? LLM_MAX_OUTPUT_TOKENS.crawl,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    const text = collapseInline(answer.text);
    return { text: text === '' ? fallback : truncate(text, 4000), usage: [answer.usage] };
  } catch (error) {
    if (isAborted(error, input.signal)) {
      throw error;
    }
    // Профиль бренда вспомогательный: без него статья пишется, просто хуже.
    return { text: fallback, usage: [] };
  }
}

/** Разобрать страницу: артефакт `project_pages` плюс ссылки для дальнейшего обхода. */
async function fetchPage(
  url: string,
  origin: string,
  network: NetworkOptions,
): Promise<{ readonly page: CrawledPage; readonly links: readonly string[] } | undefined> {
  let resource: FetchedResource;
  try {
    resource = await fetchPublicPage(url, network);
  } catch (error) {
    if (error instanceof AppError && error.code === 'internal_error') {
      const details = error.details as { readonly reason?: unknown } | undefined;
      if (details?.reason === 'aborted') {
        throw error;
      }
    }
    return undefined;
  }

  if (!isCrawlable(resource.url, origin)) {
    return undefined;
  }
  const parsed = parseHtmlPage(resource.body, resource.url);
  const path = pagePath(resource.url);
  return {
    page: {
      url: resource.url.toString(),
      path,
      ...(parsed.title === undefined ? {} : { title: truncate(parsed.title, 300) }),
      ...(parsed.description === undefined
        ? {}
        : { description: truncate(parsed.description, 500) }),
      summary: pageSummary(parsed, 900),
      isKey: isKeyPage(path),
    },
    links: parsed.links,
  };
}

export async function runCrawl(
  input: CrawlInput,
  deps: PipelineDeps,
): Promise<StepResult<CrawlArtifact>> {
  const signal = input.signal;
  if (signal?.aborted === true) {
    throw abortError('crawl');
  }
  const network = networkOptions(deps, input);
  const maxPages = input.maxPages ?? CRAWL_MAX_PAGES;

  const start = await assertPublicTarget(input.siteUrl, network.dns ?? systemDnsResolver);
  const origin = start.origin;
  const sitemap = await loadSitemap(origin, network, input);

  const queue: string[] = [start.toString(), ...dedupe(sitemap.urls)];
  const pages: CrawledPage[] = [];
  const visited = new Set<string>();
  const seenPaths = new Set<string>();

  for (let index = 0; index < queue.length && pages.length < maxPages; index += 1) {
    if (abortRequested(signal)) {
      throw abortError('crawl');
    }
    let candidate: URL;
    try {
      candidate = new URL(queue[index] ?? '', `${origin}/`);
    } catch {
      continue;
    }
    candidate.hash = '';
    const key = candidate.toString();
    if (!isCrawlable(candidate, origin) || visited.has(key)) {
      continue;
    }
    visited.add(key);

    const loaded = await fetchPage(key, origin, network);
    if (loaded === undefined || seenPaths.has(loaded.page.path)) {
      continue;
    }
    seenPaths.add(loaded.page.path);
    pages.push(loaded.page);

    if (pages.length < maxPages) {
      for (const link of loaded.links) {
        if (queue.length >= maxPages * 2) {
          break;
        }
        queue.push(link);
      }
    }
  }

  if (pages.length === 0) {
    throw new AppError('external_service_error', 'Не удалось загрузить ни одной страницы сайта', {
      details: { reason: 'no_pages', origin },
    });
  }

  const brand = await summarizeBrand(input, pages, deps);
  const artifact: CrawlArtifact = {
    pages,
    brandSummary: brand.text,
    sitemapUsed: sitemap.used,
  };
  return { artifact: crawlArtifactSchema.parse(artifact), usage: brand.usage };
}

export const crawlStep = defineStep<CrawlInput, CrawlArtifact>({
  name: 'crawl',
  model: STEP_DEFAULT_MODEL.crawl,
  output: crawlArtifactSchema,
  run: runCrawl,
});
