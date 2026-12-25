/**
 * Контракт пайплайна: имена шагов, вход оркестратора, зависимости и колбэки.
 *
 * Разделение ответственности (раздел 8 docs/design/mvp-design.md):
 * - шаг получает данные и возвращает артефакт, ничего не зная про БД;
 * - `runPipeline` вызывает шаги по одному и через колбэки сообщает воркеру
 *   о начале, конце и стоимости шага — тот пишет `step_runs` и `llm_calls`;
 * - воркер держит у себя ретраи, кредиты и публикацию.
 *
 * Порядок шагов зафиксирован здесь и совпадает с перечислением
 * `pipeline_step` в БД (`packages/db/src/schema/enums.ts`).
 */

import { AppError } from '@seoart/shared';
import { ARTICLE_DEFAULT_WORDS } from '@seoart/shared';
import type { ImageProvider } from '../images';
import type { LlmProvider, LlmUsage, ModelAlias } from '../llm';
import type { SerpProvider, SuggestProvider } from '../serp';
import type { Storage } from '../storage';
import type { Schema } from './schema';
import type { WordsTarget } from './artifacts';

/** Шаги генерации в порядке выполнения. */
export const PIPELINE_STEPS = [
  'crawl',
  'research',
  'outline',
  'write',
  'fact-check',
  'internal-links',
  'cover-image',
  'meta',
] as const;

export type StepName = (typeof PIPELINE_STEPS)[number];

/**
 * Модель по умолчанию для шага: «дешёвые» шаги экономят токены,
 * «сильные» пишут и проверяют текст. Средней модели в двух алиасах нет,
 * поэтому план строится сильной — это можно переопределить на входе шага.
 */
export const STEP_DEFAULT_MODEL: Readonly<Record<StepName, ModelAlias>> = {
  crawl: 'fast',
  research: 'fast',
  outline: 'strong',
  write: 'strong',
  'fact-check': 'strong',
  'internal-links': 'fast',
  'cover-image': 'fast',
  meta: 'fast',
};

/**
 * Обязательные предшественники шага. Если шага нет в `options.steps` и его
 * артефакт не передали готовым, оркестратор отказывается стартовать —
 * иначе halfway генерации прилетит невнятная ошибка в середине работы.
 */
export const STEP_DEPENDENCIES: Readonly<Record<StepName, readonly StepName[]>> = {
  crawl: [],
  research: [],
  outline: [],
  write: ['outline'],
  'fact-check': ['write'],
  'internal-links': ['fact-check'],
  'cover-image': [],
  meta: ['internal-links'],
};

/** Связанная статья того же проекта: кандидат на внутреннюю ссылку. */
export interface RelatedArticle {
  readonly slug: string;
  readonly title: string;
}

export interface PipelineIdea {
  readonly title: string;
  /** Под каким углом раскрываем тему. */
  readonly angle?: string;
  /** Ключевой запрос, под который пишем. */
  readonly keyword?: string;
}

/**
 * Всё, что шагам известно о задаче. Это срез `Project` + `Idea` без
 * идентификаторов аккаунта: шаги не должны ходить в базу.
 */
export interface PipelineContext {
  readonly projectId: string;
  readonly projectName: string;
  /** Адрес сайта проекта — с него начинает краулер. */
  readonly siteUrl: string;
  /** Код языка из `projects.language`: `ru`, `en`, `de`… */
  readonly language: string;
  readonly idea: PipelineIdea;
  /**
   * Путь готовой статьи на сайте клиента (`/blog/kofemolka-dlya-doma`).
   * Нужен, чтобы `internal-links` не поставил ссылку на саму себя.
   */
  readonly articlePath?: string;
  /** Каталог блога: по нему строятся адреса связанных статей. */
  readonly blogBasePath?: string;
  readonly relatedArticles?: readonly RelatedArticle[];
  /** Целевой объём: по умолчанию `ARTICLE_DEFAULT_WORDS`. */
  readonly wordsTarget?: WordsTarget;
  /** Отмена: снятая задача очереди не должна дописывать статью. */
  readonly signal?: AbortSignal;
}

/** Источник адресов страниц по умолчанию. */
export const DEFAULT_BLOG_BASE_PATH = '/blog';

/** Значения по умолчанию для контекста. */
export function resolveWordsTarget(context: Pick<PipelineContext, 'wordsTarget'>): WordsTarget {
  return context.wordsTarget ?? ARTICLE_DEFAULT_WORDS;
}

/** Seam (точка подмены) DNS: один метод резолва хоста в адреса. */
export interface DnsResolver {
  lookup(host: string): Promise<string[]>;
}

export interface CrawlFetchInit {
  readonly method: 'GET';
  readonly headers: Record<string, string>;
  /** Редиректы обрабатывает краулер, а не транспорт: каждый переход проверяется. */
  readonly redirect: 'manual';
  readonly signal?: AbortSignal;
  /**
   * Проверенный адрес для этого запроса. Транспорт ОБЯЗАН подключаться
   * именно к нему, а не разрешать имя хоста заново, — иначе между
   * проверкой и подключением DNS может переключиться (DNS-rebinding).
   */
  readonly pin?: { readonly address: string; readonly family: 4 | 6 };
  /** Потолок размера ответа: транспорт/чтение обязаны оборваться при превышении. */
  readonly maxBytes?: number;
}

/**
 * Reader потока тела ответа — минимальный структурный подмножество
 * web `ReadableStreamDefaultReader`; DOM-типы не тянутся (в tsconfig
 * только ES2023).
 */
export interface CrawlBodyReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
}

/** Поток тела ответа: читается чанками, без ожидания всего ответа в памяти. */
export interface CrawlFetchBody {
  getReader(): CrawlBodyReader;
}

export interface CrawlFetchResponse {
  readonly status: number;
  readonly headers: {
    get(name: string): string | null;
  };
  /** Поток тела, если транспорт умеет отдавать его без считывания целиком. */
  readonly body?: CrawlFetchBody | null;
  /** Освободить сокет/поток при обрыве чтения (например, ответ больше лимита). */
  readonly cancel?: () => void;
  text(): Promise<string>;
}

/** Seam HTTP для краулера: форма близка к глобальному `fetch`, плюс `pin`/`maxBytes`. */
export type CrawlFetch = (url: string, init: CrawlFetchInit) => Promise<CrawlFetchResponse>;

/** Провайдеры и швы, без которых шаги не работают. */
export interface PipelineDeps {
  readonly llm: LlmProvider;
  readonly serp: SerpProvider;
  readonly suggest: SuggestProvider;
  /** Обложка: без неё шаг `cover-image` помечается пропущенным. */
  readonly images?: ImageProvider;
  readonly storage?: Storage;
  /** HTTP для краулера; по умолчанию — `defaultPublicFetch` (IP пиннится, тело читается потоково). */
  readonly fetch?: CrawlFetch;
  /** DNS для проверки приватных адресов; по умолчанию — `node:dns/promises`. */
  readonly dns?: DnsResolver;
  /** Часы: нужны для метки времени в событиях; в тестах передаётся фиксированная. */
  readonly now?: () => Date;
}

export interface StepStartEvent {
  readonly step: StepName;
  readonly startedAt: string;
}

export interface StepFinishEvent {
  readonly step: StepName;
  readonly status: 'succeeded' | 'failed';
  readonly durationMs: number;
  /** Стоимость и токены всех вызовов модели на шаге — для `llm_calls`. */
  readonly usage: readonly LlmUsage[];
  readonly error?: AppError;
}

/**
 * Колбэки воркера. Возвращают `Promise` — запись в журнал может быть
 * асинхронной, и оркестратор ждёт её: порядок событий в журнале важен.
 */
export interface PipelineHooks {
  onStepStart?(event: StepStartEvent): void | Promise<void>;
  onStepFinish?(event: StepFinishEvent): void | Promise<void>;
}

/** Результат одного шага: артефакт и учёт обращений к модели. */
export interface StepResult<A> {
  readonly artifact: A;
  readonly usage: readonly LlmUsage[];
}

/** Шаг: именованная функция с проверенными входом и выходом. */
export interface Step<I, A> {
  readonly name: StepName;
  readonly model: ModelAlias;
  readonly output: Schema<A>;
  run(input: I, deps: PipelineDeps): Promise<StepResult<A>>;
}

/** Собрать шаг из частей — чтобы в каждом файле шага был один и тот же каркас. */
export function defineStep<I, A>(
  definition: Omit<Step<I, A>, 'run'> & {
    run: (input: I, deps: PipelineDeps) => Promise<StepResult<A>>;
  },
): Step<I, A> {
  return definition;
}

/** Отмена задачи: единая ошибка, чтобы воркер не считал её сбоем провайдера. */
export function abortError(step: StepName): AppError {
  return new AppError('internal_error', 'Пайплайн отменён', {
    details: { step, reason: 'aborted' },
  });
}

function requireArtifactError(step: StepName, missing: readonly StepName[]): AppError {
  return new AppError(
    'validation_error',
    `Шаг «${step}» невозможен: нет артефактов «${missing.join(', ')}»`,
    { details: { step, missing } },
  );
}

/**
 * Проверить, что для запрошенных шагов есть все обязательные предшественники:
 * либо они тоже запускаются, либо их артефакты передали готовыми.
 *
 * @throws AppError `validation_error` на первом же шаге без зависимостей.
 */
export function resolvePlan(
  steps: readonly StepName[] | undefined,
  provided: Readonly<Record<string, unknown>>,
): readonly StepName[] {
  const plan = (steps ?? PIPELINE_STEPS).filter((step): step is StepName =>
    PIPELINE_STEPS.includes(step),
  );
  const inPlan = new Set<StepName>(plan);
  for (const step of plan) {
    const missing = STEP_DEPENDENCIES[step].filter(
      (dependency) => !inPlan.has(dependency) && provided[dependency] === undefined,
    );
    if (missing.length > 0) {
      throw requireArtifactError(step, missing);
    }
  }
  return plan;
}
