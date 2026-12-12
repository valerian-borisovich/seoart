/**
 * Онбординг проекта: пустую очередь идей наполняет генератор идей.
 *
 * Первый тик проекта, у которого в базе нет ни одной идеи `planned`, не должен
 * означать «подождите, пока вы заведёте ключевики руками». Поэтому тик делает
 * так: обход сайта (`crawlStep.run`) → `generateIdeas` по артефакту обхода →
 * пачка в `keywords` + `ideas` → и сразу обычным путём берёт первую идею в
 * работу. Сквозной сценарий «ввёл URL → получил статью» сходится без ручного
 * заполнения БД.
 *
 * Правила, которые важны для денег и для повторяемости:
 *
 * - онбординг не списывает кредит: статьи за него нет, а идеи — заготовка на
 *   несколько прогонов вперёд, и заплатит за них тот тик, который пишет статью;
 * - перед обходом сравнивается число идей `planned` (`plannedIdeasCount`): при
 *   непустой очереди сеть и модель не вызываются вовсе;
 * - сбой (сайт недоступен, модель ответила не по контракту) — это
 *   `projects.status = 'error'` и строка в логе, а не исключение: соседние
 *   проекты тикают дальше, а повторится онбординг в следующем слоте проекта;
 * - запись идемпотентна: ключевик по `(project_id, phrase)` с `DO NOTHING`,
 *   заголовки идей отсекаются до вставки — и по базе, и внутри пачки.
 *
 * Формой данных (`planIdeation`, `dropExistingTitles`, `pickFirstIdea`,
 * `plannedFromSeed`) заведуют чистые функции: ни базы, ни сети, ни модели им не
 * нужно, поэтому и проверяются тестами без них.
 */

import {
  collectCandidates,
  crawlStep,
  generateIdeas as generateIdeasWithModel,
  normalizePhrase,
  type CrawlArtifact,
  type CrawlInput,
  type IdeaCandidate,
  type IdeationContext,
  type IdeationDeps,
  type PipelineDeps,
  type RawCandidate,
  type StepResult,
} from '@seoart/agents';
import { AppError, type EnvSource } from '@seoart/shared';
import type { DepsOptions } from './deps';
import { describeError } from './errors';
import type {
  DueProject,
  IdeaInsert,
  IdeationRepository,
  KeywordInsert,
  PlannedIdea,
  SeededIdea,
} from './repository';

/**
 * Сколько идей просить у модели.
 *
 * `generateIdeas` принимает часть ответа модели (не меньше 60%) и при
 * сбое/недоборе собирает идеи детерминированно из кандидатов, не выдумывая
 * фразы. Чем меньше запрос, тем меньше шанс недобора. 20 — нижняя граница
 * диапазона 20–30 из `packages/agents/src/ideation/types.ts`.
 */
export const IDEATION_IDEAS_DEFAULT = 20;

/** Границы `IDEATION_IDEAS_COUNT`: за ними почти всегда опечатка. */
const IDEATION_IDEAS_MIN = 1;
const IDEATION_IDEAS_MAX = 100;

/** Сколько существующих заголовков и фраз подставлять генератору. */
export const EXISTING_ROWS_LIMIT = 500;

/** Строка `keywords` из плана записи. */
export type KeywordPlan = KeywordInsert;

/** Строка `ideas` из плана записи. */
export type IdeaPlan = IdeaInsert;

/** Что онбординг пишет в базу одной транзакцией. */
export interface IdeationPlan {
  readonly keywords: readonly KeywordPlan[];
  readonly ideas: readonly IdeaPlan[];
}

/** Контекст дедупликации: язык и то, что уже лежит в базе. */
export interface PlanOptions {
  readonly language: string;
  /** Заголовки существующих идей проекта (любой статус). */
  readonly existingTitles?: readonly string[];
  /** Фразы существующих ключевиков проекта: переиспользуются, а не копируются. */
  readonly existingKeywords?: readonly string[];
}

/** Срез строки `ideas`, нужный выбору первой идеи. */
export interface IdeaQueueRow {
  readonly id: string;
  readonly title: string;
  readonly priority: number;
  /** Строка enum `idea_status`. */
  readonly status: string;
  readonly notBefore: Date | null;
}

/**
 * Число идей из `IDEATION_IDEAS_COUNT`, иначе `IDEATION_IDEAS_DEFAULT`.
 *
 * Как и `SCHEDULER_TICK_MS`, переменная читается напрямую из окружения: в
 * строгой схеме `getEnv()` её нет, а пакеты править нельзя. Всё, что не целое
 * число в разумных границах, — ошибка на старте, а не промпт с «null идей».
 */
export function ideationIdeasCount(source: EnvSource = process.env): number {
  const raw = source.IDEATION_IDEAS_COUNT;
  if (raw === undefined || raw.trim() === '') {
    return IDEATION_IDEAS_DEFAULT;
  }
  const value = Number(raw);
  if (
    !Number.isInteger(value) ||
    value < IDEATION_IDEAS_MIN ||
    value > IDEATION_IDEAS_MAX
  ) {
    throw new AppError(
      'validation_error',
      `IDEATION_IDEAS_COUNT: ожидалось целое число от ${IDEATION_IDEAS_MIN} до ${IDEATION_IDEAS_MAX}, ` +
        `получено «${raw}»`,
      { details: { IDEATION_IDEAS_COUNT: raw } },
    );
  }
  return value;
}

/** Нужен ли онбординг: только когда очередь `planned` пуста. */
export function shouldRunIdeation(plannedCount: number): boolean {
  return plannedCount <= 0;
}

/**
 * Сколько идей просить у модели: запрошенное число, но не больше числа
 * кандидатов.
 *
 * `generateIdeas` требует вернуть ровно `count` идей и берёт их из списка
 * кандидатов (выдуманную фразу он отбрасывает). Если кандидатов меньше, чем
 * `count`, контракт невыполним ни для какой модели и шаг падает всегда — на
 * маленьком сайте из десяти страниц это норма. Ноль возвращается на пустом
 * пуле: это отдельная, понятная ошибка, а не запрос «напиши ноль идей».
 */
export function ideasToRequest(requested: number, candidatesCount: number): number {
  if (candidatesCount <= 0) {
    return 0;
  }
  const wanted = Number.isFinite(requested) ? Math.trunc(requested) : IDEATION_IDEAS_DEFAULT;
  return Math.max(1, Math.min(Math.max(1, wanted), candidatesCount));
}

/**
 * Отбросить кандидатов с заголовком, который уже есть в базе, и с дублем
 * заголовка внутри самой пачки.
 *
 * Ключ — нормализованная фраза (`normalizePhrase`): регистр, пунктуация и
 * стоп-слова не считаются различием, поэтому «Как выбрать диван?» и
 * «как выбрать диван» — одна идея.
 */
export function dropExistingTitles(
  candidates: readonly IdeaCandidate[],
  existingTitles: readonly string[],
  language: string,
): IdeaCandidate[] {
  const taken = new Set(
    existingTitles.map((title) => normalizePhrase(title, language)).filter((key) => key !== ''),
  );
  const seen = new Set<string>();

  return candidates.filter((candidate) => {
    const key = normalizePhrase(candidate.title, language);
    if (key === '' || taken.has(key) || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * Превратить ответ модели в строки двух таблиц.
 *
 * Слияние ключевиков: одна нормализованная фраза — одна строка `keywords` с
 * наибольшим из приоритетов; идеи, у которых фраза уже есть в проекте,
 * ссылаются на существующую фразу, а не заводят копию с другим регистром
 * (уникальный индекс у `(project_id, phrase)` точный, он такие копии пропустил
 * бы). Идея без осмысленной фразы остаётся идеей без ключевика.
 */
export function planIdeation(
  candidates: readonly IdeaCandidate[],
  options: PlanOptions,
): IdeationPlan {
  const { language } = options;
  const existingKeywords = new Map<string, string>();
  for (const phrase of options.existingKeywords ?? []) {
    const key = normalizePhrase(phrase, language);
    if (key !== '' && !existingKeywords.has(key)) {
      existingKeywords.set(key, phrase);
    }
  }

  const keywords = new Map<string, KeywordPlan>();
  const ideas: IdeaPlan[] = [];

  for (const candidate of dropExistingTitles(
    candidates,
    options.existingTitles ?? [],
    language,
  )) {
    ideas.push({
      title: candidate.title,
      angle: candidate.angle,
      priority: candidate.priority,
      keywordPhrase: keywordPhraseFor(candidate, keywords, existingKeywords, language),
    });
  }

  return { keywords: [...keywords.values()], ideas };
}

/**
 * Фраза ключевику идеи: уже существующая в проекте, строка этой же пачки или
 * `null`, если у кандидата нет осмысленной фразы (нормализация съела всё).
 *
 * Побочный эффект один и тот же, что и у `planIdeation`: новая фраза попадает
 * в `keywords` с наибольшим из приоритетов.
 */
function keywordPhraseFor(
  candidate: IdeaCandidate,
  keywords: Map<string, KeywordPlan>,
  existingKeywords: ReadonlyMap<string, string>,
  language: string,
): string | null {
  const key = normalizePhrase(candidate.keyword, language);
  if (key === '') {
    return null;
  }

  const known = existingKeywords.get(key);
  if (known !== undefined) {
    return known;
  }

  const current = keywords.get(key);
  if (current === undefined) {
    const row: KeywordPlan = {
      phrase: candidate.keyword,
      intent: candidate.intent,
      source: candidate.source,
      priority: candidate.priority,
    };
    keywords.set(key, row);
    return row.phrase;
  }

  if (candidate.priority > current.priority) {
    // Та же фраза остаётся на своём месте в пачке, но с приоритетом и интентом
    // более сильной идеи.
    const row: KeywordPlan = { ...current, intent: candidate.intent, priority: candidate.priority };
    keywords.set(key, row);
    return row.phrase;
  }

  return current.phrase;
}

/**
 * Первая идея очереди: `planned`, срок (`not_before`) наступил, приоритет
 * максимальный. Порядок совпадает с `nextPlannedIdea` в репозитории
 * (`priority DESC`, дальше — порядок вставки), чтобы онбординг и обычный тик
 * брали одну и ту же идею.
 */
export function pickFirstIdea<Row extends IdeaQueueRow>(
  rows: readonly Row[],
  at: Date,
): Row | null {
  let best: Row | null = null;
  for (const row of rows) {
    if (row.status !== 'planned') {
      continue;
    }
    if (row.notBefore !== null && row.notBefore.getTime() > at.getTime()) {
      continue;
    }
    if (best === null || row.priority > best.priority) {
      best = row;
    }
  }
  return best;
}

/** Вставленная идея — в форму, которую ждёт `scheduleArticle`. */
export function plannedFromSeed(seed: SeededIdea): PlannedIdea {
  return {
    id: seed.id,
    title: seed.title,
    angle: seed.angle,
    keywordId: seed.keywordId,
    keyword: seed.keyword,
    priority: seed.priority,
    notBefore: seed.notBefore,
  };
}

/** Зависимости онбординга: репозиторий, провайдеры и две подменяемые точки входа. */
export interface IdeationJobPorts {
  readonly repo: IdeationRepository;
  /**
   * Провайдеры по языку проекта: `llm`, `serp`, `suggest` у краулера и
   * генератора общие. Второй аргумент — режим прогона (`freeOnly`), тот же, что
   * у генерации статей.
   */
  readonly buildDeps: (language: string, options: DepsOptions) => PipelineDeps;
  readonly runCrawl?: (input: CrawlInput, deps: PipelineDeps) => Promise<StepResult<CrawlArtifact>>;
  /** Сбор кандидатов: нужен, чтобы заранее узнать, сколько идей вообще возможно. */
  readonly collectCandidates?: (
    ctx: IdeationContext,
    deps: IdeationDeps,
  ) => Promise<readonly RawCandidate[]>;
  readonly generateIdeas?: (
    ctx: IdeationContext,
    deps: IdeationDeps,
  ) => Promise<IdeaCandidate[]>;
  readonly now?: () => Date;
  readonly log?: (message: string) => void;
  readonly errorLog?: (message: string) => void;
  /** Сколько идей просить; по умолчанию `IDEATION_IDEAS_COUNT` или 20. */
  readonly ideaCount?: number;
  /** Потолок страниц обхода; по умолчанию `CRAWL_MAX_PAGES` из шага. */
  readonly maxPages?: number;
  /**
   * Писать только бесплатными моделями. Онбординг кредита не списывает, но
   * деньги у аккаунта такие же: при исчерпанном бюджете и он обязан сидеть на
   * `FREE_MODEL_*`. Значение приносит планировщик со своим решением бюджета.
   */
  readonly freeOnly?: boolean;
}

/**
 * Один онбординг одного проекта: проверка пустоты очереди → обход → идеи →
 * запись → первая идея.
 *
 * Возвращает идею, которую тик может сразу ставить в статью, или `null`:
 * очередь уже непуста, либо что-то пошло не так (тогда в проекте
 * `status = 'error'`, а в логе — причина). Исключений наружу не отдаём:
 * один непобедимый сайт не должен останавливать тик остальных проектов.
 */
export async function runIdeationForProject(
  project: DueProject,
  ports: IdeationJobPorts,
): Promise<SeededIdea | null> {
  const at = ports.now?.() ?? new Date();
  const log = ports.log ?? ((message: string): void => console.log(message));
  const errorLog = ports.errorLog ?? ((message: string): void => console.error(message));

  const planned = await ports.repo.plannedIdeasCount(project.id);
  if (!shouldRunIdeation(planned)) {
    log(`ideation: проект «${project.name}» — идей planned ${planned}, генерация не нужна`);
    return null;
  }

  log(
    `ideation: проект «${project.name}» (${project.siteUrl}) — идей planned ${planned}, ` +
      `запускаю онбординг: crawl → generateIdeas (кредит не списываю, ` +
      `модели ${ports.freeOnly === true ? 'бесплатные' : 'обычные'})`,
  );

  try {
    // Режим моделей тот же, что у ближайшей статьи этого проекта: онбординг
    // денег не тратит, но аккаунт у него тот же.
    const depsOptions: DepsOptions = { freeOnly: ports.freeOnly === true };
    const deps = ports.buildDeps(project.language, depsOptions);
    const crawl = await (ports.runCrawl ?? crawlStep.run)(
      {
        siteUrl: project.siteUrl,
        projectName: project.name,
        language: project.language,
        ...(ports.maxPages === undefined ? {} : { maxPages: ports.maxPages }),
      },
      deps,
    );

    const existingTitles = await ports.repo.existingIdeaTitles(project.id, EXISTING_ROWS_LIMIT);
    const existingKeywords = await ports.repo.existingKeywordPhrases(
      project.id,
      EXISTING_ROWS_LIMIT,
    );

    const context: IdeationContext = {
      siteUrl: project.siteUrl,
      projectName: project.name,
      language: project.language,
      crawl: crawl.artifact,
      existingTitles,
    };
    const ideationDeps: IdeationDeps = {
      serp: deps.serp,
      suggest: deps.suggest,
      llm: deps.llm,
      now: (): Date => at,
    };

    // Сначала узнаём пул кандидатов: у маленького сайта их может быть меньше,
    // чем идей в запросе, а `generateIdeas` требует ровно `count`.
    const pool = await (ports.collectCandidates ?? collectCandidates)(context, ideationDeps);
    const count = ideasToRequest(ports.ideaCount ?? ideationIdeasCount(), pool.length);
    if (count === 0) {
      throw new AppError('validation_error', 'Кандидатов для генерации идей нет', {
        details: { reason: 'no_candidates', siteUrl: project.siteUrl },
      });
    }

    const candidates = await (ports.generateIdeas ?? generateIdeasWithModel)(
      { ...context, count },
      ideationDeps,
    );

    const plan = planIdeation(candidates, {
      language: project.language,
      existingTitles,
      existingKeywords,
    });
    const seeded = await ports.repo.insertIdeationBatch({
      projectId: project.id,
      keywords: plan.keywords,
      ideas: plan.ideas,
    });
    const first = pickFirstIdea(seeded, at);

    log(
      `ideation: проект «${project.name}» — страниц ${crawl.artifact.pages.length}, ` +
        `кандидатов ${pool.length}, просили ${count} идей, модель дала ${candidates.length}; ` +
        `ключей ${plan.keywords.length}, идей ${seeded.length}` +
        (first === null ? '' : `, первая «${first.title}» (priority ${first.priority})`),
    );
    return first;
  } catch (error: unknown) {
    errorLog(
      `ideation: проект «${project.name}» — онбординг не удался: ${describeError(error)}; ` +
        'статус проекта → error, кредит не списан',
    );
    try {
      await ports.repo.markProjectError(project.id);
    } catch (markError: unknown) {
      errorLog(
        `ideation: проект «${project.name}» — не удалось поставить status=error: ` +
          describeError(markError),
      );
    }
    return null;
  }
}
