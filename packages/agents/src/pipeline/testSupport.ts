/**
 * Заглушки провайдеров для тестов пайплайна.
 *
 * Тесты не должны выходить в сеть, поднимать базу и требовать ключей, поэтому
 * всё внешнее подставляется сюда: языковая модель, выдача, подсказки, DNS,
 * HTTP. Каждый стаб записывает, чем его вызывали, — тест проверяет не только
 * результат шага, но и то, что модель звали ровно нужное число раз.
 *
 * `generateStructured` в стабе прогоняет ответ через схему вызывающего кода:
 * так тесты ловят то же нарушение схемы, что поймает настоящий провайдер.
 */

import type {
  LlmProvider,
  LlmRequest,
  LlmStructuredResult,
  LlmTextResult,
  LlmUsage,
  StructuredSchema,
} from '../llm';
import type { SerpProvider, SerpResult, SuggestProvider } from '../serp';
import type { ImageProvider, CoverImage, CoverRequest } from '../images';
import type { CrawlFetch, CrawlFetchInit, CrawlFetchResponse, DnsResolver } from './types';

export function fakeUsage(promptTokens = 1200, completionTokens = 800): LlmUsage {
  return { promptTokens, completionTokens, costUsd: 0.0123 };
}

export type LlmAnswer = { readonly text: string } | { readonly object: unknown };

export interface StubLlm extends LlmProvider {
  readonly textCalls: readonly LlmRequest[];
  readonly structuredCalls: readonly LlmRequest[];
}

export function stubLlm(answer: (request: LlmRequest) => LlmAnswer): StubLlm {
  const textCalls: LlmRequest[] = [];
  const structuredCalls: LlmRequest[] = [];

  return {
    name: 'stub-llm',
    textCalls,
    structuredCalls,
    async generate(request: LlmRequest): Promise<LlmTextResult> {
      textCalls.push(request);
      const response = answer(request);
      const text = 'text' in response ? response.text : JSON.stringify(response.object);
      return { model: request.model ?? 'stub-model', text, usage: fakeUsage() };
    },
    async generateStructured<T>(
      request: LlmRequest,
      schema: StructuredSchema<T>,
    ): Promise<LlmStructuredResult<T>> {
      structuredCalls.push(request);
      const response = answer(request);
      const data = 'object' in response ? response.object : JSON.parse(response.text);
      return {
        model: request.model ?? 'stub-model',
        text: JSON.stringify(data),
        usage: fakeUsage(),
        object: schema.parse(data),
      };
    },
  };
}

export interface StubSerp extends SerpProvider {
  readonly queries: readonly string[];
}

export function stubSerp(results: readonly SerpResult[]): StubSerp {
  const queries: string[] = [];
  return {
    name: 'stub-serp',
    queries,
    async search(query: string, limit: number): Promise<SerpResult[]> {
      queries.push(query);
      return results.slice(0, limit);
    },
  };
}

export interface StubSuggest extends SuggestProvider {
  readonly queries: readonly string[];
}

export function stubSuggest(phrases: readonly string[]): StubSuggest {
  const queries: string[] = [];
  return {
    name: 'stub-suggest',
    queries,
    async suggestions(query: string, limit: number): Promise<string[]> {
      queries.push(query);
      return phrases.slice(0, limit);
    },
  };
}

/** DNS по фиксированной таблице: хост → адреса. Пустой список — «не разрешилось». */
export interface StubDns extends DnsResolver {
  readonly lookups: readonly string[];
}

export function stubDns(map: Readonly<Record<string, readonly string[]>>): StubDns {
  const lookups: string[] = [];
  return {
    lookups,
    async lookup(host: string): Promise<string[]> {
      lookups.push(host);
      return [...(map[host] ?? [])];
    },
  };
}

export interface StubPage {
  /** Точный адрес, по которому ждём запрос (без якоря). */
  readonly url: string;
  readonly status?: number;
  readonly body?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Куда вести редирект (301 + Location). */
  readonly redirectTo?: string;
}

export interface StubFetch extends CrawlFetch {
  readonly requested: readonly string[];
  /** `init` каждого запроса в порядке вызовов — для проверки `pin` и `maxBytes`. */
  readonly inits: readonly CrawlFetchInit[];
}

/**
 * HTTP-стаб краулера: страница по точному адресу, редирект или 404.
 * Заголовки по умолчанию — `content-type: text/html`.
 */
export function stubFetch(pages: readonly StubPage[]): StubFetch {
  const requested: string[] = [];
  const inits: CrawlFetchInit[] = [];
  const byUrl = new Map(pages.map((page) => [page.url, page]));

  const call = async (url: string, init: CrawlFetchInit): Promise<CrawlFetchResponse> => {
    requested.push(url);
    inits.push(init);
    const page = byUrl.get(url);
    if (page === undefined) {
      return {
        status: 404,
        headers: { get: () => null },
        text: async () => '<html><body>Not found</body></html>',
      };
    }
    const status = page.status ?? (page.redirectTo === undefined ? 200 : 301);
    const headers = new Map<string, string>(Object.entries(page.headers ?? {}));
    if (page.redirectTo !== undefined) {
      headers.set('location', page.redirectTo);
    }
    if (!headers.has('content-type')) {
      headers.set('content-type', 'text/html; charset=utf-8');
    }
    return {
      status,
      headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
      text: async () => page.body ?? '',
    };
  };

  return Object.assign(call, { requested, inits });
}

export interface StubImages extends ImageProvider {
  readonly prompts: readonly string[];
}

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function stubImages(bytes: Uint8Array = PNG_HEADER): StubImages {
  const prompts: string[] = [];
  return {
    name: 'stub-images',
    prompts,
    async generateCover(request: CoverRequest): Promise<CoverImage> {
      prompts.push(request.prompt);
      return { bytes, mime: 'image/png', model: 'stub-image-model', size: '1536x1024' };
    },
  };
}
