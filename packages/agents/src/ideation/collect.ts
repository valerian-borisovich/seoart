/**
 * Сбор кандидатов до обращения к модели.
 *
 * Три источника: заголовки и описания страниц из `crawl.pages`
 * (включая `isKey`), подсказки Google Suggest по заглавию проекта и
 * названию продукта, результаты DDG по теме сайта. Всё дедуплицируется
 * по нормализованной фразе, существующие заголовки отсекаются.
 *
 * Выдача — источник ДОПОЛНИТЕЛЬНЫЙ: бесплатные источники (Bing, DDG) на живом
 * прогоне отдают пустую страницу, капчу или 502, а страницы сайта и подсказки
 * никуда не деваются. Поэтому сбой `deps.serp.search` и пустая выдача не
 * роняют сбор: `fromSerp` отдаёт пустой список. Подсказки (`deps.suggest`) —
 * тот же бесплатный HTTP-скрейпинг и капризны не меньше, поэтому они
 * best-effort на тех же правах. Шаг падает только когда кандидатов нет
 * вообще: пусты и страницы, и подсказки, и выдача (см. `assertNonEmpty`).
 *
 * Чистая функция: нет сети внутри (сеть только в вызове `deps.serp.search`
 * и `deps.suggest.suggestions`), нет БД.
 */

import { AppError, isAppError } from '@seoart/shared';
import type { SerpResult } from '../serp';
import { normalizePhrase, phraseWordCount } from './normalize';
import type { IdeationContext, IdeationDeps, IdeaCandidate } from './types';

/** Внутренний кандидат до оценки: фраза, где она была и сколько раз. */
export interface RawCandidate {
  readonly phrase: string;
  readonly normalized: string;
  /** Сколько раз встретилась: мутируем при слиянии источников. */
  occurrences: number;
  /** Была ли в заголовке/описании ключевой страницы: мутируем. */
  inKeyPage: boolean;
  /** Откуда фраза: мутируем (`.add` при слиянии). */
  sources: Set<IdeaCandidate['source']>;
}

/** Сколько слов — нормальный диапазон для SEO-фразы. */
const MIN_WORDS = 2;
const MAX_WORDS = 6;

/** Сколько строк выдачи просить у одного запроса. */
const SERP_LIMIT = 10;

/** Сколько подсказок просить у одного запроса. */
const SUGGEST_LIMIT = 10;

/** Внешний источник кандидатов, кроме страниц сайта: у обоих свой HTTP. */
type ExternalSource = 'serp' | 'suggest';

/**
 * Что можно подстроить точечно, не меняя контракт кандидатов.
 */
export interface CollectOptions {
  /**
   * Внешний источник (выдача или подсказки) ничего не дал — бросил ошибку или
   * вернул пустой список. Сбор при этом продолжается: колбэк нужен только для
   * журнала, чтобы вызывающий код видел, какой источник молчит и по какому
   * запросу.
   */
  readonly onSourceMiss?: (info: {
    readonly source: ExternalSource;
    readonly query: string;
    readonly reason: string;
  }) => void;
}

/** Список без повторов, порядок сохраняется. */
function unique(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === '' || out.includes(trimmed)) {
      continue;
    }
    out.push(trimmed);
  }
  return out;
}

/**
 * Ошибка внешнего источника НЕ фатальна: фразу для идеи можно взять из
 * страниц сайта или из подсказок. Не терпим только `internal_error` — это наш
 * баг (например, fallback-цепочка выдачи собрана без источников), прятать его
 * за «всё хорошо» нельзя.
 */
function isFatalSourceError(error: unknown): boolean {
  return isAppError(error) && error.code === 'internal_error';
}

/** Причина сбоя для журнала: код ошибки, а не сообщение провайдера. */
function sourceFailureReason(error: unknown): string {
  if (isAppError(error)) {
    return error.code;
  }
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Кандидаты из crawl-страниц: заголовки и описания.
 * `isKey` страниц даёт бонус в приоритете (см. scoring).
 */
function fromCrawl(ctx: IdeationContext): RawCandidate[] {
  const out: RawCandidate[] = [];
  for (const page of ctx.crawl.pages) {
    const texts: ReadonlyArray<readonly [string, boolean]> = [
      [page.title ?? '', page.isKey],
      [page.description ?? '', page.isKey],
    ];
    for (const [text, isKey] of texts) {
      if (text.trim() === '') {
        continue;
      }
      const normalized = normalizePhrase(text, ctx.language);
      if (normalized === '') {
        continue;
      }
      const existing = out.find((c) => c.normalized === normalized);
      if (existing !== undefined) {
        existing.occurrences += 1;
        existing.inKeyPage = existing.inKeyPage || isKey;
        existing.sources.add('sitemap');
      } else {
        out.push({
          phrase: text.trim(),
          normalized,
          occurrences: 1,
          inKeyPage: isKey,
          sources: new Set<IdeaCandidate['source']>(['sitemap']),
        });
      }
    }
  }
  return out;
}

/**
 * Кандидаты из Google Suggest: подсказки по заглавию проекта.
 *
 * Best-effort: подсказки — публичный эндпоинт без ключа, он так же доступен
 * не всегда, как и выдача. Каждый из двух запросов (по названию проекта и по
 * слову из него) живёт независимо: не ответил один — берём то, что дал
 * другой; не ответили оба — кандидаты всё равно останутся из crawl.
 */
async function fromSuggest(
  ctx: IdeationContext,
  deps: IdeationDeps,
  onMiss?: CollectOptions['onSourceMiss'],
): Promise<RawCandidate[]> {
  // По заглавию проекта: это даёт варианты «как выбрать X», «X цена» и пр.
  // По слову из названия продукта: берём первое содержательное слово.
  const productWord = ctx.projectName
    .split(/\s+/)
    .map((w) => w.trim())
    .find((w) => w.length >= 3 && !/^\d+$/.test(w)) ?? ctx.projectName;

  const out: RawCandidate[] = [];
  for (const query of unique([ctx.projectName, productWord])) {
    let phrases: string[];
    try {
      phrases = await deps.suggest.suggestions(query, SUGGEST_LIMIT);
    } catch (error: unknown) {
      if (isFatalSourceError(error)) {
        throw error;
      }
      onMiss?.({ source: 'suggest', query, reason: sourceFailureReason(error) });
      continue;
    }

    for (const phrase of phrases) {
      if (typeof phrase !== 'string' || phrase.trim() === '') {
        continue;
      }
      const normalized = normalizePhrase(phrase, ctx.language);
      if (normalized === '') {
        continue;
      }
      const existing = out.find((c) => c.normalized === normalized);
      if (existing !== undefined) {
        existing.occurrences += 1;
      } else {
        out.push({
          phrase: phrase.trim(),
          normalized,
          occurrences: 1,
          inKeyPage: false,
          sources: new Set<IdeaCandidate['source']>(['suggest']),
        });
      }
    }
  }
  return out;
}

/**
 * Поисковые запросы к выдаче по порядку: сначала узкий (домен + название
 * проекта), затем широкий (только название проекта).
 *
 * Узкий запрос точнее, но на новом или малоизвестном сайте отдаёт пустую
 * выдачу — домен ещё не в индексе. Широкий по названию остаётся шансом
 * найти обзоры и упоминания. Дублей нет: если домен не извлёкся или название
 * пустое, в списке остаётся один запрос.
 */
export function serpQueries(ctx: IdeationContext): string[] {
  const host = ctx.siteUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '').trim();
  const name = ctx.projectName.trim();
  return unique([host === '' ? name : `${host} ${name}`, name]);
}

/**
 * Кандидаты из выдачи: заголовки и сниппеты. Best-effort по построению —
 * пустой список возвращается, когда источники ничего не отдали.
 *
 * Запросы идут по порядку из `serpQueries` и останавливаются на первом
 * непустом ответе: при нормальной выдаче это один вызов, второго запроса
 * нет. Ошибка источника не прерывает цикл — это такой же «ничего не дал».
 */
async function fromSerp(
  ctx: IdeationContext,
  deps: IdeationDeps,
  onMiss?: CollectOptions['onSourceMiss'],
): Promise<RawCandidate[]> {
  const out: RawCandidate[] = [];

  for (const query of serpQueries(ctx)) {
    let results: SerpResult[];
    try {
      results = await deps.serp.search(query, SERP_LIMIT);
    } catch (error: unknown) {
      if (isFatalSourceError(error)) {
        throw error;
      }
      onMiss?.({ source: 'serp', query, reason: sourceFailureReason(error) });
      continue;
    }

    if (results.length === 0) {
      onMiss?.({ source: 'serp', query, reason: 'empty' });
      continue;
    }

    for (const result of results) {
      for (const text of [result.title, result.snippet]) {
        if (typeof text !== 'string' || text.trim() === '') {
          continue;
        }
        const normalized = normalizePhrase(text, ctx.language);
        if (normalized === '') {
          continue;
        }
        const existing = out.find((c) => c.normalized === normalized);
        if (existing !== undefined) {
          existing.occurrences += 1;
        } else {
          out.push({
            phrase: text.trim(),
            normalized,
            occurrences: 1,
            inKeyPage: false,
            sources: new Set<IdeaCandidate['source']>(['ddg']),
          });
        }
      }
    }
    return out;
  }

  return out;
}

/** Слить списки кандидатов и удалить дубли (по нормализованной фразе). */
function merge(raw: RawCandidate[]): RawCandidate[] {
  const byNormalized = new Map<string, RawCandidate>();
  for (const candidate of raw) {
    const existing = byNormalized.get(candidate.normalized);
    if (existing === undefined) {
      byNormalized.set(candidate.normalized, {
        ...candidate,
        sources: new Set(candidate.sources),
      });
      continue;
    }
    existing.occurrences += candidate.occurrences;
    existing.inKeyPage = existing.inKeyPage || candidate.inKeyPage;
    for (const source of candidate.sources) {
      existing.sources.add(source);
    }
  }
  return [...byNormalized.values()];
}

/**
 * Собрать кандидатов и отфильтровать: дубли, слишком короткие/длинные фразы,
 * уже существующие заголовки.
 *
 * Выдача — источник дополнительный: её сбой или пустой ответ не ошибка, а
 * «одного источника нет». Кандидатов может не быть только если пусты все три
 * источника — тогда бросается `validation_error` (см. `assertNonEmpty`).
 */
export async function collectCandidates(
  ctx: IdeationContext,
  deps: IdeationDeps,
  options: CollectOptions = {},
): Promise<RawCandidate[]> {
  const [crawl, suggest, serp] = await Promise.all([
    fromCrawl(ctx),
    fromSuggest(ctx, deps, options.onSourceMiss),
    fromSerp(ctx, deps, options.onSourceMiss),
  ]);
  const merged = merge([...crawl, ...suggest, ...serp]);

  const existingTitles = new Set(
    (ctx.existingTitles ?? []).map((t) => normalizePhrase(t, ctx.language)),
  );

  return merged.filter((c) => {
    const words = phraseWordCount(c.phrase, ctx.language);
    if (words < MIN_WORDS || words > MAX_WORDS) {
      return false;
    }
    if (existingTitles.has(c.normalized)) {
      return false;
    }
    return true;
  });
}

/**
 * Ошибка, если кандидатов нет вообще: crawl пустой, suggest пустой и выдача
 * ничего не дала. Воркер решит, повторять ли шаг.
 *
 * Сбой самой выдачи здесь не при чём: он кандидатов не отменяет, а только
 * сужает источники (см. `fromSerp`).
 */
export function assertNonEmpty(candidates: readonly RawCandidate[]): void {
  if (candidates.length === 0) {
    throw new AppError('validation_error', 'Кандидатов для генерации идей нет', {
      details: {
        reason: 'no_candidates',
        hint: 'crawl.pages пуст, подсказки пусты и выдача ничего не дала, либо все фразы отфильтрованы',
      },
    });
  }
}
