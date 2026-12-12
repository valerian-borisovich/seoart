/**
 * Шаг `research`: что уже написано по теме.
 *
 * Два бесплатных источника дают два разных типа данных:
 * - `SerpProvider` (Bing с фолбэком на DuckDuckGo) — ссылки с заголовками и сниппетами: из них
 *   собираются **источники** (3–5 штук) и их тезисы;
 * - `SuggestProvider` (Google Suggest) — формулировки людей: из них получаются
 *   **вопросы**, которые потом становятся подзаголовками и FAQ-блоком.
 *
 * Собственный сайт проекта из выдачи исключается: он уже есть в артефакте
 * `crawl`, и ссылаться на себя как на внешний источник — значит надуть
 * цитирования и увести `internal-links` в неверную сторону.
 *
 * Тезис источника выводится из сниппета детерминированно (первые два
 * предложения): вызов модели здесь добавил бы стоимость и нестабильность,
 * а на качестве тезисов — почти нет.
 *
 * Нишевая русскоязычная тема (НИОКР, роботизация производства) может не дать
 * выдачи ни в одном бесплатном источнике. Ронять из-за этого генерацию нельзя,
 * поэтому есть второй слой: если выдача пуста или источник упал, источники
 * строятся из страниц сайта, собранных шагом `crawl`, — это настоящие URL и
 * настоящие тексты сайта, никаких домыслов. Только если страниц тоже нет,
 * наружу уходит прежняя `external_service_error`: данных для источников нет
 * вообще. О том, что сработал второй слой, сообщает `onFallback` (по умолчанию
 * — stdout процесса), в артефакте поля для метки нет.
 */

import { AppError, isAppError } from '@seoart/shared';
import {
  researchArtifactSchema,
  type CrawledPage,
  type ResearchArtifact,
  type ResearchSource,
} from '../artifacts';
import type { SerpResult } from '../../serp';
import { collapseInline, dedupe, firstSentences, truncate } from '../text';
import { STEP_DEFAULT_MODEL, defineStep, type PipelineDeps, type StepResult } from '../types';

/** Сколько источников берём: дизайн требует 3–5. */
export const RESEARCH_SOURCE_LIMIT = 5;
export const RESEARCH_SOURCE_MIN = 3;
export const RESEARCH_QUESTION_LIMIT = 8;

/** Сколько результатов запросить у выдачи: часть отсеется по хостам и мусору. */
const SERP_OVERFETCH = 3;

/** Слово вопросительного предложения для разных языков. */
const QUESTION_HINT_RE =
  /^(\s*)(как|что|чем|какой|какие|какая|какое|сколько|когда|где|куда|почему|зачем|каким|какой|кто|ли\b|how|what|why|when|where|which|who|is\b|are\b|can\b|do\b|does\b)/iu;

export interface ResearchInput {
  /** Ключевой запрос идеи; если пуст — берём заголовок идеи. */
  readonly keyword?: string;
  readonly ideaTitle: string;
  readonly angle?: string;
  readonly language: string;
  /** Хост сайта проекта: его страницы из выдачи убираем. */
  readonly siteHost?: string;
  /**
   * Страницы сайта из шага `crawl`. Нужны как второй слой источников: когда
   * выдача пуста или источник упал, источники собираются из них.
   */
  readonly pages?: readonly CrawledPage[];
  /** Сообщить, что источники взяты из страниц сайта; по умолчанию — stdout. */
  readonly onFallback?: (notice: ResearchFallbackNotice) => void;
  readonly sourceLimit?: number;
  readonly questionLimit?: number;
  readonly signal?: AbortSignal;
}

/** Почему пришлось идти в страницы сайта и что из этого вышло. */
export interface ResearchFallbackNotice {
  /** `empty_serp` — выдача вернула ноль строк, `serp_error` — источник ошибся. */
  readonly reason: 'empty_serp' | 'serp_error';
  readonly query: string;
  /** Сколько источников удалось собрать из страниц сайта. */
  readonly sourcesFromPages: number;
  /** Код или имя ошибки выдачи: для журнала, наружу не уходит. */
  readonly serpError?: string;
}

/** Поиск и страницы сайта не дали ничего: шаг повторим, но не молча. */
function noResultsError(
  query: string,
  failure: SerpFailure | undefined,
): AppError {
  return new AppError('external_service_error', 'Поиск не дал результатов', {
    details: {
      reason: 'empty_serp',
      query,
      ...(failure === undefined ? {} : { serp: failure }),
    },
  });
}

/** Печатается в процесс, когда подхватил второй слой источников. */
function defaultOnFallback(notice: ResearchFallbackNotice): void {
  console.info('[research] источники взяты из страниц сайта (fallback)', notice);
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Хост из любой записи: `example.com`, `https://example.com/`, `www.example.com`. */
function normalizeHostInput(raw: string): string {
  const withoutScheme = raw.trim().replace(/^https?:\/\//i, '');
  const withoutPath = withoutScheme.split('/')[0] ?? '';
  return withoutPath.toLowerCase().replace(/^www\./, '');
}

/** Хост уже использован `used` раз: не больше двух ссылок на один домен. */
function tooManyFromSameHost(host: string, counts: Map<string, number>, max = 2): boolean {
  return host !== '' && (counts.get(host) ?? 0) >= max;
}

/**
 * Превратить строку выдачи в источник: тезис — первые два предложения
 * сниппета, а если сниппета нет — заголовок.
 */
function toSource(result: { url: string; title: string; snippet: string }): ResearchSource {
  const title = collapseInline(result.title);
  const snippet = collapseInline(result.snippet);
  const thesis = snippet === '' ? title : firstSentences(snippet, 2);
  return {
    url: result.url,
    title: truncate(title === '' ? hostOf(result.url) : title, 300),
    snippet: truncate(snippet, 1000),
    thesis: truncate(thesis === '' ? title : thesis, 600),
  };
}

/** Абсолютный http(s)-адрес без якоря; пустая строка — «адреса нет». */
function absoluteUrl(raw: string): string {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return '';
    }
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

/** Что сниппет у страницы: сначала `description`, потом `summary`. */
function pageSnippet(page: CrawledPage): string {
  return collapseInline(page.description ?? '') || collapseInline(page.summary ?? '');
}

/**
 * Второй слой источников — страницы сайта из `crawl`: те же поля, что у строки
 * выдачи (url/title/snippet), поэтому тезис считается тем же `toSource`.
 * Ключевые страницы идут первыми, дубли по URL и страницы без текста отбрасываются.
 */
function sourcesFromPages(pages: readonly CrawledPage[], limit: number): ResearchSource[] {
  const ordered = [...pages.filter((page) => page.isKey), ...pages.filter((page) => !page.isKey)];
  const seen = new Set<string>();
  const sources: ResearchSource[] = [];

  for (const page of ordered) {
    const url = absoluteUrl(page.url);
    const title = collapseInline(page.title ?? '');
    const snippet = pageSnippet(page);
    if (url === '' || (title === '' && snippet === '')) {
      continue;
    }
    if (seen.has(url)) {
      continue;
    }
    seen.add(url);
    sources.push(toSource({ url, title, snippet }));
    if (sources.length >= limit) {
      break;
    }
  }
  return sources;
}

/** Как назвать ошибку выдачи в журнале, не показывая её наружу. */
function failureCode(error: unknown): string {
  if (isAppError(error)) {
    return error.code;
  }
  return error instanceof Error ? error.name : 'unknown';
}

/** Работу сняли: fallback не имеет права прятать отмену за удачным ответом. */
function isAbort(signal: AbortSignal | undefined, error: unknown): boolean {
  if (signal?.aborted === true) {
    return true;
  }
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

interface SerpFailure {
  readonly reason: 'empty_serp' | 'serp_error';
  readonly error: string;
}

/**
 * Выдача и её итог: пустой список и ошибка источника — одинаково «источников
 * нет, идём в страницы сайта». Не терпим только отмену и `internal_error`:
 * это снятая задача и наш баг, их прятать нельзя.
 */
async function searchSerp(
  serp: PipelineDeps['serp'],
  query: string,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<{ results: SerpResult[]; failure?: SerpFailure }> {
  try {
    const results = await serp.search(query, limit);
    if (results.length > 0) {
      return { results };
    }
    return { results: [], failure: { reason: 'empty_serp', error: 'empty' } };
  } catch (error) {
    if (isAbort(signal, error) || (isAppError(error) && error.code === 'internal_error')) {
      throw error;
    }
    return { results: [], failure: { reason: 'serp_error', error: failureCode(error) } };
  }
}

/** Вопрос ли это: подсказки ввода бывают и простыми фразами. */
function isQuestion(phrase: string): boolean {
  return QUESTION_HINT_RE.test(phrase) || phrase.includes('?');
}

export async function runResearch(
  input: ResearchInput,
  deps: PipelineDeps,
): Promise<StepResult<ResearchArtifact>> {
  const query = collapseInline(input.keyword ?? '') || collapseInline(input.ideaTitle);
  if (query === '') {
    throw new AppError('validation_error', 'Для research нужен ключевик или заголовок идеи');
  }

  const sourceLimit = Math.min(
    input.sourceLimit ?? RESEARCH_SOURCE_LIMIT,
    RESEARCH_SOURCE_LIMIT,
  );
  const questionLimit = Math.min(
    input.questionLimit ?? RESEARCH_QUESTION_LIMIT,
    RESEARCH_QUESTION_LIMIT,
  );
  const siteHost = input.siteHost === undefined ? '' : normalizeHostInput(input.siteHost);

  const { results, failure } = await searchSerp(
    deps.serp,
    query,
    sourceLimit * SERP_OVERFETCH,
    input.signal,
  );
  const counts = new Map<string, number>();
  const sources: ResearchSource[] = [];
  for (const result of results) {
    const host = hostOf(result.url);
    if (host === '' || (siteHost !== '' && host === siteHost) || tooManyFromSameHost(host, counts)) {
      continue;
    }
    counts.set(host, (counts.get(host) ?? 0) + 1);
    sources.push(toSource(result));
    if (sources.length >= sourceLimit) {
      break;
    }
  }

  if (sources.length === 0) {
    const fromPages = sourcesFromPages(input.pages ?? [], sourceLimit);
    if (fromPages.length === 0) {
      throw noResultsError(query, failure);
    }
    sources.push(...fromPages);
    const notice: ResearchFallbackNotice = {
      reason: failure?.reason ?? 'empty_serp',
      query,
      sourcesFromPages: fromPages.length,
      ...(failure === undefined ? {} : { serpError: failure.error }),
    };
    (input.onFallback ?? defaultOnFallback)(notice);
  }

  let questions: string[];
  try {
    const suggestions = await deps.suggest.suggestions(query, questionLimit * 2);
    const questionLike = dedupe(suggestions.filter(isQuestion)).slice(0, questionLimit);
    // Вопросительных фраз может не быть вовсе: берём обычные подсказки, они
    // всё равно формулировки людей, а не наши догадки.
    questions = questionLike.length > 0 ? questionLike : dedupe(suggestions).slice(0, questionLimit);
  } catch (error) {
    if (error instanceof AppError && error.code === 'internal_error') {
      throw error;
    }
    // Подсказки — источник идей, а не обязательные данные: без них идём дальше.
    questions = [];
  }

  const artifact: ResearchArtifact = { query, sources, questions };
  return { artifact: researchArtifactSchema.parse(artifact), usage: [] };
}

export const researchStep = defineStep<ResearchInput, ResearchArtifact>({
  name: 'research',
  model: STEP_DEFAULT_MODEL.research,
  output: researchArtifactSchema,
  run: runResearch,
});
