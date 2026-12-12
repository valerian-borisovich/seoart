/**
 * Разбор sitemap.xml — источника ProjectPage для шага `crawl`.
 *
 * XML разбираем строками, без DOM-парсера: структура sitemap зафиксирована
 * протоколом (sitemaps.org) и состоит из двух вложенных уровней. Зато не
 * боимся ни пространств имён (`<urlset xmlns=...>`), ни строк объявления,
 * ни BOM в начале файла.
 *
 * Две формы: `<urlset>` со страницами и `<sitemapindex>` со ссылками на
 * другие sitemap — различаем их явно, иначе крауллер принял бы индекс
 * за список страниц проекта.
 */

import { AppError } from '@seoart/shared';
import { fetchSerpText } from './http';
import { decodeEntities } from './html';
import { assertPublicHttpUrl } from './urlGuard';
import { type SerpFetch } from './types';

/** Одна запись: адрес страницы (или дочернего sitemap) и дата изменения. */
export interface SitemapEntry {
  readonly url: string;
  readonly lastmod?: string;
}

/** Разобранный sitemap: что в нём лежит и сами записи. */
export interface ParsedSitemap {
  readonly kind: 'urlset' | 'sitemapindex';
  readonly entries: SitemapEntry[];
}

/**
 * Блок записи: `<url>…</url>` для страниц и `<sitemap>…</sitemap>` для
 * индекса. `\b` после имени защищает от `<urlset>`; `\1` требует закрытия
 * тем же тегом.
 */
const ENTRY_RE = /<(url|sitemap)\b[\s\S]*?<\/\1>/gi;
const LOC_RE = /<loc\b[^>]*>([\s\S]*?)<\/loc>/i;
const LASTMOD_RE = /<lastmod\b[^>]*>([\s\S]*?)<\/lastmod>/i;

function textOf(block: string, pattern: RegExp): string | undefined {
  const raw = pattern.exec(block)?.[1];
  if (raw === undefined) {
    return undefined;
  }
  const value = decodeEntities(raw).replace(/\s+/g, ' ').trim();
  return value === '' ? undefined : value;
}

/**
 * Разобрать XML sitemap в записи. Пустые и повторяющиеся адреса отбрасываем:
 * sitemap'ы часто содержат дубли со слэшем и без.
 *
 * @throws AppError `external_service_error`, если это не sitemap (нет ни
 * `<urlset>`, ни `<sitemapindex>`) или в нём нет ни одного адреса.
 */
export function parseSitemap(xml: string): ParsedSitemap {
  const isIndex = /<sitemapindex\b/i.test(xml);
  if (!isIndex && !/<urlset\b/i.test(xml)) {
    throw new AppError('external_service_error', 'Файл не похож на sitemap.xml');
  }

  const entries: SitemapEntry[] = [];
  const seen = new Set<string>();
  for (const match of xml.matchAll(ENTRY_RE)) {
    const block = match[0] ?? '';
    const url = textOf(block, LOC_RE);
    if (url === undefined || seen.has(url)) {
      continue;
    }
    seen.add(url);
    const lastmod = textOf(block, LASTMOD_RE);
    entries.push(lastmod === undefined ? { url } : { url, lastmod });
  }

  if (entries.length === 0) {
    throw new AppError('external_service_error', 'В sitemap.xml нет ни одной ссылки');
  }
  return { kind: isIndex ? 'sitemapindex' : 'urlset', entries };
}

export interface FetchSitemapOptions {
  readonly fetchImpl?: SerpFetch;
  readonly timeoutMs?: number;
  /** Отмена запроса — снятая задача очереди не должна докачивать sitemap. */
  readonly signal?: AbortSignal;
}

/**
 * Скачать и разобрать sitemap по адресу от пользователя.
 *
 * Адрес обязательно проходит проверку публичности: sitemap задаёт клиент,
 * и без guards по нему можно было бы сходить в метаданные облака или во
 * внутреннюю сеть (`http://169.254.169.254/`, `http://localhost:9200/`).
 * Редиректы проверяет шаг `crawl` на каждом переходе.
 *
 * @throws AppError `validation_error` — приватный или кривой URL;
 * `external_service_error` — сеть, статус, битый XML.
 */
export async function fetchSitemap(
  rawUrl: string,
  options: FetchSitemapOptions = {},
): Promise<ParsedSitemap> {
  const target = assertPublicHttpUrl(rawUrl);
  const xml = await fetchSerpText(options.fetchImpl ?? fetch, target.toString(), {
    label: 'sitemap',
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  });
  return parseSitemap(xml);
}
