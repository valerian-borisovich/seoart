/**
 * DuckDuckGo как источник поисковой выдачи: бесплатный и без ключа.
 *
 * Разметки два варианта, и оба ловит один парсер:
 *  - `lite.duckduckgo.com/lite` — таблица, ссылка результата лежит в
 *    `<td class='result-link'>`, сниппет в соседнем `<td class='result-snippet'>`;
 *  - `html.duckduckgo.com/html` — блоки, ссылка это `<a class="result__a">`,
 *    сниппет — `<a class="result__snippet">`.
 *
 * DDG заворачивает ссылки в свой редирект `.../l/?uddg=<закодированный url>`:
 * разворачиваем обратно, иначе шаг `research` получил бы десятки одинаковых
 * сервисных адресов вместо разных источников.
 */

import { AppError } from '@seoart/shared';
import { fetchSerpText } from './http';
import { attributeValue, cleanText } from './html';
import { type SerpFetch, type SerpProvider, type SerpResult } from './types';

/** Куда идём по умолчанию: лёгкая страница без JS и лишней разметки. */
export const DDG_LITE_ENDPOINT = 'https://lite.duckduckgo.com/lite/';

/**
 * Блок результата: тег с классом результата и его содержимое. Класс проверяется
 * lookahead'ом (условие без захвата) прямо в шаблоне: иначе жадный `<div>`
 * верхнего уровня «съел» бы вложенные ссылки и сниппеты, и парсер вернул бы
 * пустой список вместо выдачи.
 *
 * Имя тега запоминается в `\1`, чтобы закрывающий тег совпал с открывающим, а
 * не с первым попавшимся.
 */
const LINK_RE =
  /<(td|div|span|p|h2|h3|a)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\b(?:result-link|result__a)\b)[^>]*>([\s\S]*?)<\/\1\s*>/gi;
const SNIPPET_RE =
  /<(td|div|span|p|a)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\b(?:result-snippet|result__snippet)\b)[^>]*>([\s\S]*?)<\/\1\s*>/gi;
/** Первая ссылка внутри блока результата — так устроена lite-разметка. */
const NESTED_ANCHOR_RE = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/i;

/** Ссылка результата до добавления сниппета. */
interface DdgLink {
  readonly url: string;
  readonly title: string;
}

/** Строка атрибутов тега из начала совпадения: всё до первого `>`. */
function tagAttrs(matched: string): string {
  const end = matched.indexOf('>');
  return end === -1 ? matched : matched.slice(0, end);
}

/**
 * Развернуть ссылку выдачи в адрес источника.
 *
 * Относительные ссылки (`/lite/?q=...` — навигация самого DDG), служебные
 * схемы и слишком глубокие цепочки редиректов отбрасываем: они не могут быть
 * источником.
 */
export function resolveDdgHref(href: string | undefined, depth = 0): string | undefined {
  if (href === undefined || depth > 3) {
    return undefined;
  }
  const trimmed = href.trim();
  if (trimmed === '' || trimmed.startsWith('#')) {
    return undefined;
  }
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return undefined;
  }

  const redirect = url.searchParams.get('uddg');
  if (redirect !== null) {
    return resolveDdgHref(redirect, depth + 1);
  }
  // Якорь отбрасываем: для дедупликации и внутренних ссылок важен адрес страницы.
  url.hash = '';
  return url.toString();
}

/**
 * Ссылка и заголовок из блока результата. DDG то кладёт ссылку в сам тег
 * блока (`<a class="result__a">`), то вкладывает её внутрь
 * (`<td class='result-link'><a href=…>`); разбираем обе формы.
 */
function pickLink(block: string, blockAttrs: string): DdgLink | undefined {
  const nested = NESTED_ANCHOR_RE.exec(block);
  const linkAttrs = nested?.[1] ?? blockAttrs;
  const titleSource = nested?.[2] ?? block;

  const url = resolveDdgHref(attributeValue(linkAttrs, 'href'));
  const title = cleanText(titleSource);
  if (url === undefined || title === '') {
    return undefined;
  }
  return { url, title };
}

/**
 * Разобрать HTML выдачи в строки результатов.
 * Чистая функция: фикстура на входе, `SerpResult[]` на выходе, сеть не нужна.
 *
 * Пары «ссылка — сниппет» сопоставляются по порядковому номеру результата:
 * DDG выдаёт их строго друг за другом. Дубли ссылок (одна страница в разных
 * блоках) убираем, но номер при этом не сдвигаем — иначе сниппеты уехали бы
 * на соседние строки.
 */
export function parseDdgResults(html: string, limit = 10): SerpResult[] {
  const max = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 1;

  const links: (DdgLink | undefined)[] = [];
  for (const match of html.matchAll(LINK_RE)) {
    links.push(pickLink(match[2] ?? '', tagAttrs(match[0] ?? '')));
  }

  const snippets: string[] = [];
  for (const match of html.matchAll(SNIPPET_RE)) {
    snippets.push(cleanText(match[2] ?? ''));
  }

  const results: SerpResult[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < links.length && results.length < max; index += 1) {
    const link = links[index];
    if (link === undefined || seen.has(link.url)) {
      continue;
    }
    seen.add(link.url);
    results.push({ url: link.url, title: link.title, snippet: snippets[index] ?? '' });
  }
  return results;
}

export interface DdgOptions {
  /** По умолчанию `DDG_LITE_ENDPOINT`; можно переключить на `html.duckduckgo.com/html`. */
  readonly endpoint?: string;
  /** Регион выдачи `kl`: `ru-ru`, `us-en`. Не задан — DDG решает сам. */
  readonly region?: string;
  readonly fetchImpl?: SerpFetch;
  readonly timeoutMs?: number;
}

/** Провайдер выдачи DuckDuckGo. */
export function createDdgSerpProvider(options: DdgOptions = {}): SerpProvider {
  const fetchImpl: SerpFetch = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? DDG_LITE_ENDPOINT;

  return {
    name: 'duckduckgo',
    async search(query: string, limit: number, callOptions?: { readonly signal?: AbortSignal }) {
      const trimmed = query.trim();
      if (trimmed === '') {
        throw new AppError('validation_error', 'Поисковый запрос не может быть пустым');
      }

      const params = new URLSearchParams({ q: trimmed });
      if (options.region !== undefined && options.region !== '') {
        params.set('kl', options.region);
      }
      const html = await fetchSerpText(fetchImpl, `${endpoint}?${params.toString()}`, {
        label: 'DuckDuckGo',
        timeoutMs: options.timeoutMs,
        signal: callOptions?.signal,
      });

      return parseDdgResults(html, limit);
    },
  };
}
