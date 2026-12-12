/**
 * Bing как основной источник поисковой выдачи: бесплатный, без ключа и, в
 * отличие от DuckDuckGo, не прячет выдачу за капчей (`lite.duckduckgo.com`
 * отвечает HTTP 202 и страницей-вызовом, то есть нулём результатов).
 *
 * Разметка выдачи стабильна годами и состоит из блоков `<li class="b_algo">`:
 * заголовок со ссылкой лежит в `<h2><a href=…>`, сниппет — в
 * `<p class="b_lineclamp2">` (варианты `b_lineclamp3/4`, `<div class="b_caption">`).
 * Внутри блока бывают вложенные `<li>` (дополнительные ссылки результата),
 * поэтому блоки режем не парой `<li>…</li>`, а границами «от одного
 * `li.b_algo` до следующего».
 *
 * Ссылки Bing заворачивает в свой редирект `bing.com/ck/a?…&u=a1<base64url>`:
 * разворачиваем обратно — иначе в артефакт `research` попали бы сервисные
 * адреса вместо разных источников. То, что разворачивается в относительный
 * адрес (`/images/search?...` — это вкладки Bing), результатом не считается.
 */

import { AppError } from '@seoart/shared';
import { fetchSerpText, clampLimit } from './http';
import { attributeValue, cleanText, decodeEntities } from './html';
import { checkPublicHttpUrl } from './urlGuard';
import { type SerpCallOptions, type SerpFetch, type SerpProvider, type SerpResult } from './types';

/** Куда идём: обычная страница выдачи, JSON-API у Bing нет. */
export const BING_SEARCH_ENDPOINT = 'https://www.bing.com/search';

/**
 * Bing отдаёт пустую страницу «результатов нет» анонимному боту и обычную
 * выдачу браузеру, поэтому представляемся настольным Chrome: текст below —
 * единственный способ получить результаты без ключа.
 */
export const BING_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/** Больше этого Bing всё равно не отдаёт за одну страницу, а запросы «на вырост» режут IP. */
export const BING_MAX_COUNT = 30;

/**
 * Ответ Bing весит ~130 КБ; выше этого — страница не выдача (промо, ошибка),
 * и разбор такого только плодит ложные результаты. Хвост обрезаем, начало с
 * результатами сохраняется.
 */
export const BING_MAX_HTML_CHARS = 1_000_000;

/** Один блок результата: от открывающего `li.b_algo` до следующего (или `</ol>`). */
const MAX_BLOCK_CHARS = 40_000;

/** Начало блока результата. Класс в кавычках — как его отдаёт Bing. */
const BLOCK_OPEN_RE = /<li\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bb_algo\b[^"']*["'])[^>]*>/gi;

/** Заголовок результата: ссылка внутри `<h2>` — это она и есть. */
const H2_RE = /<h2\b[^>]*>([\s\S]*?)<\/h2\s*>/i;
const ANCHOR_RE = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/i;

/** Сниппет: `<p class="b_lineclamp2">`, затем запасной вариант — `<div class="b_caption">`. */
const LINECLAMP_RE =
  /<p\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bb_lineclamp\d*\b)[^>]*>([\s\S]*?)<\/p\s*>/i;
const CAPTION_RE =
  /<div\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bb_caption\b)[^>]*>([\s\S]*?)<\/div\s*>/i;
const CAPTION_PARAGRAPH_RE = /<p\b[^>]*>([\s\S]*?)<\/p\s*>/i;
/** «Читать далее» внутри сниппета: это не текст источника, а ссылка Bing. */
const READ_MORE_RE = /<a\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bb_algoReadMore\b)[^>]*>[\s\S]*?<\/a\s*>/gi;

/** Хосты Bing: они не могут быть источником, даже если разворачиваются в http(s). */
const BING_HOSTS: readonly string[] = ['bing.com', 'msn.com'];

function isBingHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return BING_HOSTS.some((name) => host === name || host.endsWith(`.${name}`));
}

/** Есть ли в строке управляющие символы (0x00–0x1f, 0x7f): в адресе их быть не может. */
function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Развернуть `u=a1<base64url>` из ссылки-редиректа Bing в адрес источника.
 * Кодировка — base64url без заполнения; префикс `a1` — версия обёртки.
 */
export function decodeBingRedirectParam(value: string): string | undefined {
  const compact = value.trim().replace(/^a\d/i, '');
  if (compact.length < 8 || compact.length > 4096) {
    return undefined;
  }
  const decoded = Buffer.from(compact, 'base64url').toString('utf8');
  // Принимаем только то, что похоже на адрес или путь: бинарный мусор из битой
  // ссылки не должен уходить ни в resolver, ни в лог, ни в артефакт.
  if (hasControlChars(decoded)) {
    return undefined;
  }
  return /^(?:https?:\/\/|\/\/|\/\w)/i.test(decoded) ? decoded : undefined;
}

/**
 * Развернуть `href` из блока выдачи в адрес источника.
 *
 * Отбрасываем: пустое и якоря, `javascript:` и прочие схемы, относительные
 * ссылки (это навигация Bing), собственные домены Bing и цепочки редиректов
 * глубже двух шагов.
 */
export function resolveBingHref(href: string | undefined, depth = 0): string | undefined {
  if (href === undefined || depth > 2) {
    return undefined;
  }
  const trimmed = decodeEntities(href).trim();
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

  if (isBingHost(url.hostname)) {
    const encoded = /\/ck\/a$/i.test(url.pathname) ? url.searchParams.get('u') : null;
    if (encoded === null) {
      return undefined;
    }
    const target = decodeBingRedirectParam(encoded);
    return target === undefined ? undefined : resolveBingHref(target, depth + 1);
  }

  // Якорь отбрасываем: для дедупликации и внутренних ссылок важен адрес страницы.
  url.hash = '';
  return url.toString();
}

/** Кусок разметки с текстом сниппета: lineclamp, иначе первая строка `b_caption`. */
function snippetHtmlOf(block: string): string {
  const clamp = LINECLAMP_RE.exec(block)?.[1];
  if (clamp !== undefined) {
    return clamp;
  }
  const caption = CAPTION_RE.exec(block)?.[1];
  return caption === undefined ? '' : (CAPTION_PARAGRAPH_RE.exec(caption)?.[1] ?? '');
}

/**
 * Разобрать HTML выдачи Bing в строки результатов.
 * Чистая функция: фикстура на входе, `SerpResult[]` на выходе, сети нет.
 *
 * Дополнительно к дедупликации фильтруем адреса через `checkPublicHttpUrl`:
 * приватные и служебные хосты (`http://127.0.0.1/`, `http://localhost/`) в
 * выдаче встречаются как мусор и красть у `research` источник не должны.
 */
export function parseBingResults(html: string, limit = 10): SerpResult[] {
  const max = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 1;

  const starts: number[] = [];
  for (const match of html.matchAll(BLOCK_OPEN_RE)) {
    starts.push(match.index);
  }

  const results: SerpResult[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < starts.length && results.length < max; index += 1) {
    const from = starts[index] ?? 0;
    const to = starts[index + 1] ?? html.length;
    // Обрезаем хвост: у последнего блока «до следующего» — это весь остаток
    // страницы, а в нём сайдбар и подвал со своими ссылками.
    const block = html.slice(from, Math.min(to, from + MAX_BLOCK_CHARS));

    const heading = H2_RE.exec(block)?.[1] ?? block;
    const anchor = ANCHOR_RE.exec(heading);
    const url = resolveBingHref(attributeValue(anchor?.[1] ?? '', 'href'));
    if (url === undefined || seen.has(url) || !checkPublicHttpUrl(url).ok) {
      continue;
    }
    seen.add(url);

    const title = anchor === null ? '' : cleanText(anchor[2] ?? '');
    const snippet = cleanText(snippetHtmlOf(block).replace(READ_MORE_RE, ' '));
    results.push({ url, title, snippet });
  }
  return results;
}

export interface BingOptions {
  /** По умолчанию `BING_SEARCH_ENDPOINT`; удобно подставить локальный сервер в тестах. */
  readonly endpoint?: string;
  /** Рынок выдачи `setmkt` и язык `setlang`: `ru-RU`, `en-US`. Не задан — решает Bing. */
  readonly market?: string;
  /** Язык выдачи `setlang`; по умолчанию совпадает с рынком. */
  readonly language?: string;
  /** Шапка `User-Agent`: Bing отдаёт выдачу только «браузеру». */
  readonly userAgent?: string;
  /** Обрезка ответа перед разбором, см. `BING_MAX_HTML_CHARS`. */
  readonly maxHtmlChars?: number;
  readonly fetchImpl?: SerpFetch;
  readonly timeoutMs?: number;
}

/** Провайдер выдачи Bing. */
export function createBingSerpProvider(options: BingOptions = {}): SerpProvider {
  const fetchImpl: SerpFetch = options.fetchImpl ?? fetch;
  const endpoint = options.endpoint ?? BING_SEARCH_ENDPOINT;
  const maxHtmlChars = options.maxHtmlChars ?? BING_MAX_HTML_CHARS;

  return {
    name: 'bing',
    async search(query: string, limit: number, callOptions?: SerpCallOptions) {
      const trimmed = query.trim();
      if (trimmed === '') {
        throw new AppError('validation_error', 'Поисковый запрос не может быть пустым');
      }

      const params = new URLSearchParams({
        q: trimmed,
        count: String(clampLimit(limit, BING_MAX_COUNT)),
      });
      if (options.market !== undefined && options.market !== '') {
        params.set('setmkt', options.market);
      }
      const language = options.language ?? options.market?.split('-')[1];
      if (language !== undefined && language !== '') {
        params.set('setlang', language.toLowerCase());
      }

      const html = await fetchSerpText(fetchImpl, `${endpoint}?${params.toString()}`, {
        label: 'Bing',
        headers: { 'user-agent': options.userAgent ?? BING_USER_AGENT },
        timeoutMs: options.timeoutMs,
        signal: callOptions?.signal,
      });

      return parseBingResults(html.slice(0, maxHtmlChars), limit);
    },
  };
}
