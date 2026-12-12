/**
 * Доступ к базе для воркера.
 *
 * Здесь живёт весь SQL генерации, планировщика и онбординга идей; оркестрация
 * (`generate.ts`, `scheduler.ts`, `ideation-job.ts`) работает с интерфейсами и
 * в тестах подменяет их заглушкой —
 * иначе «проверить, что кредит вернулся» означало бы поднимать Postgres.
 *
 * Почему `db.$client`, а не drizzle-билдеры: `drizzle-orm` не является
 * зависимостью `@seoart/web` и `@seoart/worker` напрямую (он внутри
 * `@seoart/db`), поэтому SQL пишется tagged template-ом postgres.js — как в
 * `apps/web/src/app/api/v1/articles/route.ts`.
 *
 * Про `updated_at`: drizzle подставляет его сам только в своих builder-запросах,
 * поэтому в сыром SQL каждый `UPDATE` пишет `updated_at = NOW()` явно.
 */

import type { Db } from '@seoart/db';
import type { LlmUsage } from '@seoart/agents';
import type { BudgetPolicy } from '@seoart/shared';

/** Статья, загруженная под генерацию: всё, что нужно контексту пайплайна. */
export interface ArticleForGeneration {
  readonly articleId: string;
  readonly projectId: string;
  readonly accountId: string;
  readonly slug: string;
  readonly title: string;
  /** Строка enum `article_status`: проверяется `parseArticleStatus`. */
  readonly status: string;
  /** Строка enum `project_mode`. */
  readonly mode: string;
  readonly projectName: string;
  readonly siteUrl: string;
  readonly language: string;
  readonly ideaId: string | null;
  readonly ideaTitle: string | null;
  readonly angle: string | null;
  readonly keyword: string | null;
}

/** Проект с наступившим слотом. */
export interface DueProject {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  /** Адрес сайта: с него начинает обход онбординг идей. */
  readonly siteUrl: string;
  /** `projects.language`: нужен краулеру и генератору идей. */
  readonly language: string;
  readonly mode: string;
  readonly postsPerWeek: number;
  readonly preferredWeekday: number | null;
  readonly preferredHour: number | null;
  readonly timezone: string;
  readonly nextRunAt: Date | null;
}

/**
 * Проект без планового слота, который автопланирование должно вооружить первым
 * запуском: `projects.next_run_at IS NULL`.
 *
 * `autoSchedule` приезжает из базы и в диспетчерской проверке, и в SQL-фильтре.
 * Намеренно дважды: фильтр — чтобы не тянуть лишние строки, проверка в коде —
 * чтобы правило «выключенное автопланирование слот не ставит» было видно и
 * проверялось тестом без живой базы.
 */
export interface UnslottedProject {
  readonly id: string;
  readonly name: string;
  readonly postsPerWeek: number;
  readonly preferredWeekday: number | null;
  readonly preferredHour: number | null;
  readonly timezone: string;
  /** `projects.auto_schedule`: разрешено ли планировщику самому назначать слоты. */
  readonly autoSchedule: boolean;
}

/** Идея, взятая планировщиком в работу. */
export interface PlannedIdea {
  readonly id: string;
  readonly title: string;
  readonly angle: string | null;
  readonly keywordId: string | null;
  readonly keyword: string | null;
  readonly priority: number;
  readonly notBefore: Date | null;
}

/** Headline, взятый планировщиком в работу: статья создаётся под его заголовок. */
export interface PlannedHeadline {
  readonly id: string;
  readonly title: string;
  readonly angle: string | null;
  /** `headline_source`: `manual` | `api` | `generated`. */
  readonly source: string;
}

/**
 * Строка журнала обращений к модели (`llm_calls`).
 *
 * `clientCostUsd` и `markupPercent` обязательны осознанно: пропущенное значение
 * колонки получили бы дефолт 0, и по журналу нельзя было бы отличить «писали
 * бесплатной моделью» от «забыли посчитать цену».
 */
export interface LlmCallInsert {
  readonly accountId: string;
  readonly projectId: string;
  readonly articleId: string;
  readonly step: string;
  readonly model: string;
  readonly usage: LlmUsage;
  /** Клиентская цена вызова (`cost_usd` + наценка): по ней считается бюджет. */
  readonly clientCostUsd: number;
  /** Наценка, с которой посчитана `clientCostUsd`; у `:free`-моделей — 0. */
  readonly markupPercent: number;
}

/**
 * Денежный бюджет аккаунта за расчётный период — то, из чего `budgetDecision`
 * собирает решение «обычные модели / бесплатные / пауза».
 *
 * `budgetUsd` берётся из снимка подписки, а не из текущей тарифной сетки:
 * изменённый бюджет тарифа не должен переписывать уже оплаченный период (тот же
 * принцип, что у `credits_snapshot`).
 */
export interface AccountBudget {
  readonly accountId: string;
  /** Выданный бюджет периода: `COALESCE(budget_snapshot, plans.budget_usd, 0)`. */
  readonly budgetUsd: number;
  /** Сколько уже потрачено: сумма `llm_calls.client_cost_usd` за период. */
  readonly spentUsd: number;
  /** `accounts.budget_policy`: что делать при нехватке. */
  readonly policy: BudgetPolicy;
  /** Начало периода: от него считаем `spentUsd`. */
  readonly periodStart: Date;
}

/**
 * Ожидаемая цена одной статьи: медиана клиентской цены по последним успешным
 * статьям аккаунта. `null` — успешных статей с журналом ещё нет, зовущий код
 * берёт запасную оценку (`expectedArticleClientUsd`).
 */
export interface ExpectedArticleCost {
  readonly accountId: string;
  readonly medianClientUsd: number | null;
  /** Сколько статей реально попало в выборку. */
  readonly sampleSize: number;
}

/** Содержимое новой версии статьи (`article_versions`). */
export interface VersionInsert {
  readonly articleId: string;
  readonly markdown: string;
  readonly html: string;
  readonly outline: unknown;
  readonly metaTitle: string;
  readonly metaDescription: string;
  readonly metaKeywords: string;
  readonly readingTime: number;
}

/** Итог постановки статьи планировщиком. */
export type ScheduleResult =
  | { readonly ok: true; readonly articleId: string }
  | {
      readonly ok: false;
      /** `insufficient_credits` — нечем платить; `stale_slot` — слот уже сдвинут; `duplicate` — статья уже есть. */
      readonly reason: 'insufficient_credits' | 'stale_slot' | 'duplicate';
    };

/** Вход планировщика на создание статьи. */
export interface ScheduleArticleInput {
  readonly projectId: string;
  readonly accountId: string;
  /** Пусто (`null`) для статьи, созданной из planned-headline: `articles.idea_id` останется NULL. */
  readonly ideaId: string | null;
  readonly slug: string;
  readonly title: string;
  /** Заголовок, назначенный клиентом: статья создаётся с `custom_headline = title`. */
  readonly customHeadline?: string;
  /** Id строки `headlines`: помечается `used` и получает `article_id` (идемпотентность). */
  readonly headlineId?: string;
  /** Headline из `source='generated'` (новость): статья создаётся с `is_news = true`. */
  readonly isNews?: boolean;
  /** Новый `projects.next_run_at` — следующий слот после наступившего. */
  readonly nextRunAt: Date;
  /** Момент тика: по нему сверяется актуальность слота. */
  readonly at: Date;
}

/**
 * Исход компенсации «статья закоммичена, а задачи нет» (см.
 * `failScheduledArticle`).
 */
export interface FailScheduledArticleResult {
  /**
   * Перевёл ли ЭТОТ вызов строку статьи в `failed`: `false` — строка уже не
   * `generating` (компенсацию вызвали второй раз или генерация завершилась сама).
   */
  readonly marked: boolean;
  /** Вернул ли ЭТОТ вызов кредит: `false` — списания нет или его уже вернули. */
  readonly refunded: boolean;
}

/** Всё, что читает и пишет обработчик генерации. */
export interface GenerationRepository {
  loadArticle(articleId: string): Promise<ArticleForGeneration | null>;
  loadRelatedArticles(
    projectId: string,
    excludeArticleId: string,
    limit: number,
  ): Promise<Array<{ slug: string; title: string }>>;
  markGenerating(articleId: string): Promise<void>;
  startStepRun(input: {
    articleId: string;
    step: string;
    attempt: number;
    startedAt: Date;
  }): Promise<void>;
  finishStepRun(input: {
    articleId: string;
    step: string;
    attempt: number;
    status: 'succeeded' | 'failed';
    error: string | null;
    finishedAt: Date;
  }): Promise<void>;
  insertLlmCalls(rows: readonly LlmCallInsert[]): Promise<void>;
  /** Максимальный номер версии + 1 (первая версия — 1). */
  nextVersionNumber(articleId: string): Promise<number>;
  insertVersion(input: VersionInsert): Promise<{ id: string; version: number }>;
  /** Итог генерации: версия становится текущей, статус — `review`/`published`. */
  finalizeArticle(input: {
    articleId: string;
    versionId: string;
    /** Строка enum `article_status`: `review` или `published`. */
    status: string;
    coverPath: string | null;
    publishedAt: Date | null;
  }): Promise<void>;
  markFailed(articleId: string, error: string): Promise<void>;
  /**
   * Вернуть кредит за проваленную генерацию.
   * `false` — возвращать нечего: по этой статье нет не возвращенного списания
   * (значит, её уже вернули на прошлой попытке или списания не было вовсе).
   */
  refundCredit(input: { articleId: string; accountId: string }): Promise<boolean>;
}

/** Всё, что нужно планировщику за один тик. */
export interface SchedulerRepository {
  dueProjects(at: Date, limit: number): Promise<DueProject[]>;
  /**
   * Проекты с `auto_schedule = true` и `next_run_at IS NULL`: их планировщик
   * ещё не видел, потому что `dueProjects` берёт только наступившие слоты.
   * Порядок — по времени создания, чтобы новый проект не ждал своей очереди
   * за тысячей старых.
   */
  unslottedProjects(limit: number): Promise<UnslottedProject[]>;
  /**
   * Поставить первый слот, только если его всё ещё нет.
   *
   * Условие `next_run_at IS NULL` в `UPDATE` — это гонка с кнопкой «Generate
   * now» и с вторым экземпляром планировщика: кто первый записал слот, тот его
   * и поставил. `false` значит «слот уже есть чужой, не перезаписываем».
   */
  setFirstRunAt(projectId: string, nextRunAt: Date): Promise<boolean>;
  /**
   * Headline проекта, назначенный статьёй к моменту тика: `planned`,
   * статья ещё не привязана, `scheduled_for` пуст или уже наступил.
   * Ближайший по дате, без даты — по времени создания.
   */
  nextPlannedHeadline(projectId: string, at: Date): Promise<PlannedHeadline | null>;
  nextPlannedIdea(projectId: string, at: Date): Promise<PlannedIdea | null>;
  /** Занятые slug'и проекта: точное совпадение и `base-2`, `base-3`, … */
  takenSlugs(projectId: string, base: string): Promise<string[]>;
  /** Сдвинуть `next_run_at`, ничего больше не меняя (пропуск тика). */
  shiftNextRun(projectId: string, nextRunAt: Date): Promise<void>;
  /**
   * Денежный бюджет аккаунта за расчётный период — из него планировщик решает,
   * обычными моделями писать статью, бесплатными или не писать вовсе.
   * `null` — аккаунта в базе нет.
   */
  accountBudget(accountId: string): Promise<AccountBudget | null>;
  /**
   * Ожидаемая клиентская цена статьи (медиана последних ≤20 успешных статей).
   * Нужна, чтобы решить о переходе на бесплатные модели *до* списания кредита.
   */
  expectedArticleCost(
    accountId: string,
    limit?: number,
  ): Promise<ExpectedArticleCost>;
  /**
   * Кредит + статья + идея + следующий слот — одной транзакцией.
   *
   * Задачу в очередь планировщик ставит сам, СРАЗУ ПОСЛЕ возврата этого метода,
   * то есть после коммита: внутри транзакции её не видно (статья ещё не
   * закоммичена), и воркер успевал взять задачу за десятки миллисекунд и
   * ответить «статьи нет» (гонка из живого лога: INSERT в 19:06:18.395, старт
   * задачи в 19:06:18.416).
   */
  scheduleArticle(input: ScheduleArticleInput): Promise<ScheduleResult>;
  /**
   * Компенсация провала постановки задачи: статья становится `failed`, кредит
   * возвращается. Идемпотентна: повторный вызов ничего не начисляет и не
   * трогает статью, которая вышла из `generating` (её уже обслуживает воркер).
   */
  failScheduledArticle(
    articleId: string,
    accountId: string,
  ): Promise<FailScheduledArticleResult>;
}

/** Строка `keywords`, которую пишет онбординг. Ключ идемпотентности — `(project_id, phrase)`. */
export interface KeywordInsert {
  readonly phrase: string;
  readonly intent: string;
  readonly source: string;
  readonly priority: number;
}

/** Строка `ideas` из онбординга. `keywordPhrase` ссылается на `KeywordInsert` или на уже существующий ключ. */
export interface IdeaInsert {
  readonly title: string;
  readonly angle: string | null;
  readonly priority: number;
  readonly keywordPhrase: string | null;
}

/** Идея, записанная онбордингом, в форме, пригодной для `PlannedIdea`. */
export interface SeededIdea {
  readonly id: string;
  readonly title: string;
  readonly angle: string | null;
  readonly keywordId: string | null;
  readonly keyword: string | null;
  readonly priority: number;
  /** Строка enum `idea_status`: вставленные идеи всегда `planned`. */
  readonly status: string;
  readonly notBefore: Date | null;
}

/** Доступ к базе для онбординга: проверка пустоты очереди идей, чтение контекста, пакетная запись. */
export interface IdeationRepository {
  /** Число идей `planned`; 0 — онбординг нужен и допустим. */
  plannedIdeasCount(projectId: string): Promise<number>;
  /** Все заголовки идей проекта (любой статус) — отсев дублей в промпте. */
  existingIdeaTitles(projectId: string, limit: number): Promise<string[]>;
  /** Все фразы keywords проекта — чтобы не дублировать ключевик с другим регистром. */
  existingKeywordPhrases(projectId: string, limit: number): Promise<string[]>;
  /** Пакетная запись keywords + ideas идемпотентно (ON CONFLICT DO NOTHING по phrase). */
  insertIdeationBatch(input: {
    projectId: string;
    keywords: readonly KeywordInsert[];
    ideas: readonly IdeaInsert[];
  }): Promise<SeededIdea[]>;
  /** Пометить проект ошибкой, не меняя next_run_at: админ видит причину и может починить. */
  markProjectError(projectId: string): Promise<void>;
}

/** Репозиторий воркера: генерация + планировщик + онбординг. */
export type Repository = GenerationRepository & SchedulerRepository & IdeationRepository;

/**
 * Причина в `articles.error` для статьи, которую не удалось поставить в
 * очередь: строка читает человек, поэтому она про действие системы, а не про
 * стек вызовов (техническая деталь остаётся в логе планировщика).
 */
export const SCHEDULE_ENQUEUE_FAILURE = 'не удалось поставить задачу генерации';

/** Колонки `keywords` для пакетной вставки онбординга (порядок задаёт `sql()`-хелпер). */
const KEYWORD_COLUMNS = ['project_id', 'phrase', 'intent', 'source', 'priority'] as const;

/** Колонки `ideas` для пакетной вставки онбординга. */
const IDEA_COLUMNS = ['project_id', 'keyword_id', 'title', 'angle', 'priority', 'status'] as const;

/**
 * Сколько последних успешных статей участвует в прогнозе цены статьи
 * (`expectedArticleCost`): 20 — несколько недель публикаций на самом
 * популярном тарифе (30 статей в месяц), старнее этого уже не про текущие модели.
 */
export const EXPECTED_COST_SAMPLE_SIZE = 20;

/** Целое из строки/числа: postgres.js отдаёт `int4` числом, `count()` — строкой. */
function toInt(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Число из строки/числа: `numeric` postgres.js отдаёт строкой (иначе потеряли бы
 * знаки после запятой), `count()` — тоже строкой.
 *
 * Пустая строка, `null`, `NaN` и `Infinity` превращаются в `fallback`: в расчёт
 * бюджета не должно попадать NaN из битого значения колонки.
 */
function toNum(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  const parsed = Number.parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Политика бюджета из колонки enum.
 *
 * Всё, что не `pause`, — `free`: это значение по умолчанию в схеме, и мягкий
 * режим безопаснее для клиента, если когда-нибудь появится третий вариант.
 */
function toBudgetPolicy(value: unknown): BudgetPolicy {
  return String(value ?? '').trim().toLowerCase() === 'pause' ? 'pause' : 'free';
}

function toText(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value);
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

/**
 * Параметр-timestamptz для postgres.js.
 *
 * Проверено на этой версии клиента (4.1.1): `Date` в параметре tagged template
 * даёт `ERR_INVALID_ARG_TYPE` («The "string" argument must be of type string…»),
 * а ISO-строка работает и в сравнении (`next_run_at <= $1`), и в присваивании
 * (`SET next_run_at = $1`). Наружу timestamptz приходит так же строкой — её
 * читает `toDate`.
 */
function toIso(value: Date): string {
  if (Number.isNaN(value.getTime())) {
    throw new Error('Запрос в базу с некорректной датой: ' + String(value));
  }
  return value.toISOString();
}

/**
 * Реализация всех интерфейсов поверх `db.$client` (postgres.js).
 *
 * Одна фабрика на три интерфейса намеренно: запросы планировщика, генерации и
 * онбординга работают с одними и теми же таблицами, и держать три подключения
 * («один на процесс» по правилам `@seoart/db») было бы правдой лишь наполовину.
 */
export function createRepository(db: Db): Repository {
  const sql = db.$client;

  async function loadArticle(articleId: string): Promise<ArticleForGeneration | null> {
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT
        a.id AS article_id,
        a.project_id,
        p.account_id,
        a.slug,
        a.title,
        a.status::text AS status,
        p.mode::text AS mode,
        p.name AS project_name,
        p.url AS site_url,
        p.language,
        a.idea_id,
        i.title AS idea_title,
        i.angle,
        k.phrase AS keyword
      FROM articles a
      JOIN projects p ON p.id = a.project_id
      LEFT JOIN ideas i ON i.id = a.idea_id
      LEFT JOIN keywords k ON k.id = i.keyword_id
      WHERE a.id = ${articleId}
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      articleId: String(row['article_id']),
      projectId: String(row['project_id']),
      accountId: String(row['account_id']),
      slug: String(row['slug']),
      title: String(row['title']),
      status: String(row['status']),
      mode: String(row['mode']),
      projectName: String(row['project_name']),
      siteUrl: String(row['site_url']),
      language: String(row['language']),
      ideaId: toText(row['idea_id']),
      ideaTitle: toText(row['idea_title']),
      angle: toText(row['angle']),
      keyword: toText(row['keyword']),
    };
  }

  async function loadRelatedArticles(
    projectId: string,
    excludeArticleId: string,
    limit: number,
  ): Promise<Array<{ slug: string; title: string }>> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) {
      return [];
    }
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT slug, title
      FROM articles
      WHERE project_id = ${projectId}
        AND id <> ${excludeArticleId}
        AND status IN ('ready', 'published')
      ORDER BY published_at DESC NULLS LAST, created_at DESC
      LIMIT ${safeLimit}
    `;
    return rows.map((row) => ({ slug: String(row['slug']), title: String(row['title']) }));
  }

  async function markGenerating(articleId: string): Promise<void> {
    await sql`
      UPDATE articles
      SET status = 'generating', error = NULL, updated_at = NOW()
      WHERE id = ${articleId}
    `;
  }

  async function startStepRun(input: {
    articleId: string;
    step: string;
    attempt: number;
    startedAt: Date;
  }): Promise<void> {
    // UPSERT: перезапуск шага в рамках попытки не должен ругаться на уникальный
    // индекс `(article_id, step, attempt)` — журнал перезаписывается.
    await sql`
      INSERT INTO step_runs (article_id, step, attempt, status, started_at, updated_at)
      VALUES (${input.articleId}, ${input.step}, ${input.attempt}, 'running', ${input.startedAt.toISOString()}, NOW())
      ON CONFLICT (article_id, step, attempt) DO UPDATE SET
        status = 'running',
        started_at = EXCLUDED.started_at,
        finished_at = NULL,
        error = NULL,
        updated_at = NOW()
    `;
  }

  async function finishStepRun(input: {
    articleId: string;
    step: string;
    attempt: number;
    status: 'succeeded' | 'failed';
    error: string | null;
    finishedAt: Date;
  }): Promise<void> {
    await sql`
      UPDATE step_runs
      SET status = ${input.status},
          finished_at = ${input.finishedAt.toISOString()},
          error = ${input.error},
          updated_at = NOW()
      WHERE article_id = ${input.articleId}
        AND step = ${input.step}
        AND attempt = ${input.attempt}
    `;
  }

  /**
   * Строка журнала модели.
   *
   * `client_cost_usd` и `markup_percent` пишутся всегда — и в обычном режиме, и
   * на бесплатных моделях (там нули): бюджет тарифа считается именно по
   * `client_cost_usd`, и строка без этой суммы занизила бы потраченное за
   * период относительно того, что реально выставили клиенту.
   */
  async function insertLlmCalls(rows: readonly LlmCallInsert[]): Promise<void> {
    for (const row of rows) {
      await sql`
        INSERT INTO llm_calls
          (account_id, project_id, article_id, step, model,
           prompt_tokens, completion_tokens, cost_usd, client_cost_usd, markup_percent)
        VALUES
          (${row.accountId}, ${row.projectId}, ${row.articleId}, ${row.step}, ${row.model},
           ${row.usage.promptTokens}, ${row.usage.completionTokens}, ${row.usage.costUsd},
           ${row.clientCostUsd}, ${row.markupPercent})
      `;
    }
  }

  async function nextVersionNumber(articleId: string): Promise<number> {
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT COALESCE(MAX(version), 0) + 1 AS next_version
      FROM article_versions
      WHERE article_id = ${articleId}
    `;
    return toInt(rows[0]?.['next_version'], 1);
  }

  async function insertVersion(
    input: VersionInsert,
  ): Promise<{ id: string; version: number }> {
    const version = await nextVersionNumber(input.articleId);
    const outlineJson = input.outline === undefined ? null : JSON.stringify(input.outline);
    const rows: Array<Record<string, unknown>> = await sql`
      INSERT INTO article_versions
        (article_id, version, markdown, html, outline, meta_title, meta_description, meta_keywords, reading_time)
      VALUES
        (${input.articleId}, ${version}, ${input.markdown}, ${input.html}, ${outlineJson}::jsonb,
         ${input.metaTitle}, ${input.metaDescription}, ${input.metaKeywords}, ${input.readingTime})
      RETURNING id, version
    `;
    const row = rows[0];
    if (row === undefined) {
      throw new Error(`Не удалось создать версию статьи ${input.articleId}`);
    }
    return { id: String(row['id']), version: toInt(row['version'], version) };
  }

  async function finalizeArticle(input: {
    articleId: string;
    versionId: string;
    status: string;
    coverPath: string | null;
    publishedAt: Date | null;
  }): Promise<void> {
    await sql`
      UPDATE articles
      SET current_version_id = ${input.versionId},
          status = ${input.status},
          cover_path = ${input.coverPath},
          published_at = ${input.publishedAt === null ? null : toIso(input.publishedAt)},
          error = NULL,
          updated_at = NOW()
      WHERE id = ${input.articleId}
    `;
  }

  async function markFailed(articleId: string, error: string): Promise<void> {
    await sql`
      UPDATE articles
      SET status = 'failed', error = ${error}, updated_at = NOW()
      WHERE id = ${articleId}
    `;
  }

  /**
   * Транзакция postgres.js: колбэк `sql.begin` получает того же «клиента», но
   * в рамках одной транзакции. Нужна, чтобы один и тот же возврат кредита
   * работал и отдельно, и внутри большей транзакции (`failScheduledArticle`).
   */
  type SqlTransaction = Parameters<Parameters<typeof sql.begin>[1]>[0];

  /**
   * Возврат кредита внутри уже открытой транзакции.
   *
   * `false` — возвращать нечего: по этой статье нет не возвращенного списания
   * (значит, его уже вернули на прошлой попытке или списания не было вовсе).
   * Именно эта проверка делает возврат идемпотентным.
   */
  async function refundCreditIn(
    tx: SqlTransaction,
    input: { articleId: string; accountId: string },
  ): Promise<boolean> {
    // Сколько кредитов списано и не возвращено: списание даёт -1 (→ +1),
    // возврат +1 (→ -1). Ноль — возвращать нечего, повторный возврат
    // удвоил бы баланс.
    const ledger: Array<Record<string, unknown>> = await tx`
      SELECT COALESCE(SUM(-delta), 0) AS net
      FROM credit_transactions
      WHERE article_id = ${input.articleId}
        AND reason IN ('spend', 'refund')
    `;
    if (toInt(ledger[0]?.['net']) <= 0) {
      return false;
    }

    // Блокировка счёта: два параллельных возврата не должны прочитать
    // один и тот же баланс до записи.
    await tx`SELECT id FROM accounts WHERE id = ${input.accountId} FOR UPDATE`;
    await tx`
      INSERT INTO credit_transactions (account_id, delta, reason, article_id)
      VALUES (${input.accountId}, 1, 'refund', ${input.articleId})
    `;
    await tx`
      UPDATE accounts
      SET credits = credits + 1, updated_at = NOW()
      WHERE id = ${input.accountId}
    `;
    return true;
  }

  async function refundCredit(input: {
    articleId: string;
    accountId: string;
  }): Promise<boolean> {
    return sql.begin((tx) => refundCreditIn(tx, input));
  }

  /**
   * Компенсация «статья закоммичена, а задачи в очереди нет».
   *
   * Планировщик ставит задачу после коммита (иначе воркер видел бы «статьи
   * нет» раньше, чем статья стала видимой), и если очередь в этот момент
   * недоступна, статья осталась бы в `generating` навсегда со списанным
   * кредитом — ровно то, что случилось со статьёй `d524c059` в живом прогоне.
   *
   * Условие `status = 'generating'` делает метод идемпотентным и безопасным:
   * второй вызов (или вызов уже после успеха/провала генерации) не трогает
   * ни статус, ни кредиты — расчёт кредитами завернувшейся статьи ведёт
   * только тот, кто перевёл её из `generating`.
   */
  async function failScheduledArticle(
    articleId: string,
    accountId: string,
  ): Promise<FailScheduledArticleResult> {
    return sql.begin(async (tx) => {
      const marked: Array<Record<string, unknown>> = await tx`
        UPDATE articles
        SET status = 'failed',
            error = ${SCHEDULE_ENQUEUE_FAILURE},
            updated_at = NOW()
        WHERE id = ${articleId} AND status = 'generating'
        RETURNING id
      `;
      if (marked.length === 0) {
        return { marked: false, refunded: false };
      }
      const refunded = await refundCreditIn(tx, { articleId, accountId });
      return { marked: true, refunded };
    });
  }

  /**
   * Денежный бюджет аккаунта за текущий расчётный период.
   *
   * Три вещи, которые решаются прямо в запросе, а не в коде:
   *
   * 1. **Какая подписка текущая.** Берём одну строку: сначала действующая
   *    (`active`, а следом `past_due` — платёж просрочен, но период ещё наш),
   *    среди них — с самым поздним `current_period_end`, дальше по времени
   *    создания. Иначе две записи в истории (отменённая старая + новая) сложили
   *    бы бюджеты.
   * 2. **Откуда считать период.** `current_period_end − 1 месяц` — платёжный
   *    период подписки; если подписки нет (trial, ручная выдача), отсчитываем
   *    30 дней назад. Оба варианта — одна точка `period.start_at`, и `spentUsd`,
   *    и ответ наружу ссылаются на неё.
   * 3. **Что считать потраченным.** Сумму берём по `client_cost_usd`, а не по
   *    `cost_usd`: бюджет тарифа — потолок того, что клиенту уже насчитали, а
   *    бесплатные модели (`:free`) с нулевой клиентской ценой в него не входят.
   *
   * Числа отдаём как `::text`: `numeric` иначе прилетел бы строкой в одном месте
   * и числом в другом, а `toNum` приводит по одному правилу.
   *
   * Возвращает `null`, если аккаунта в базе нет: решение по несуществующему
   * аккаунту принимать некому.
   */
  async function accountBudget(accountId: string): Promise<AccountBudget | null> {
    const rows: Array<Record<string, unknown>> = await sql`
      WITH current_subscription AS (
        SELECT s.budget_snapshot, s.plan_id, s.current_period_end
        FROM subscriptions s
        WHERE s.account_id = ${accountId}
        ORDER BY (s.status IN ('active', 'past_due')) DESC,
                 s.current_period_end DESC NULLS LAST,
                 s.created_at DESC
        LIMIT 1
      ),
      period AS (
        SELECT COALESCE(
          (SELECT cs.current_period_end FROM current_subscription cs) - interval '1 month',
          now() - interval '30 days'
        ) AS start_at
      )
      SELECT
        a.id AS account_id,
        COALESCE(
          (SELECT cs.budget_snapshot FROM current_subscription cs),
          p.budget_usd,
          0
        )::text AS budget_usd,
        COALESCE((
          SELECT SUM(l.client_cost_usd)
          FROM llm_calls l
          WHERE l.account_id = a.id
            AND l.created_at >= period.start_at
        ), 0)::text AS spent_usd,
        a.budget_policy::text AS policy,
        period.start_at AS period_start
      FROM accounts a
      CROSS JOIN period
      LEFT JOIN plans p
        ON p.id = COALESCE((SELECT cs.plan_id FROM current_subscription cs), a.plan_id)
      WHERE a.id = ${accountId}
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    const periodStart = toDate(row['period_start']) ?? new Date(0);
    return {
      accountId: String(row['account_id']),
      budgetUsd: toNum(row['budget_usd']),
      spentUsd: toNum(row['spent_usd']),
      policy: toBudgetPolicy(row['policy']),
      periodStart,
    };
  }

  /**
   * Ожидаемая клиентская цена одной статьи — медиана по последним ≤20 успешным
   * статьям аккаунта.
   *
   * Почему медиана, а не среднее: одна дорогая статья (длинный `write`, три
   * ретрая) сдвинула бы среднее вверх, и клиент ушёл бы на бесплатные модели
   * раньше времени; вниз её сдвигает дешевле, но ровно ноль даёт только
   * бесплатная история, а она как раз и означает «платить больше не за что».
   *
   * Успешная статья — `review` / `ready` / `published`: у `failed` затраты были
   * реальными, но кредит вернули, и в прогноз цены «обычной статьи» она не
   * должна попадать. Окно — 20 статей: этого хватает на несколько недель
   * публикаций и не даёт устаревшим тарифам влиять на сегодняшнее решение.
   */
  async function expectedArticleCost(
    accountId: string,
    limit = EXPECTED_COST_SAMPLE_SIZE,
  ): Promise<ExpectedArticleCost> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) {
      return { accountId, medianClientUsd: null, sampleSize: 0 };
    }

    const rows: Array<Record<string, unknown>> = await sql`
      WITH per_article AS (
        SELECT
          l.article_id,
          SUM(l.client_cost_usd) AS client_cost_usd,
          MAX(a.created_at) AS article_created_at
        FROM llm_calls l
        JOIN articles a ON a.id = l.article_id
        WHERE l.account_id = ${accountId}
          AND a.status IN ('review', 'ready', 'published')
        GROUP BY l.article_id
        ORDER BY MAX(a.created_at) DESC, l.article_id
        LIMIT ${safeLimit}
      )
      SELECT
        COUNT(*)::text AS sample_size,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY client_cost_usd)::text AS median
      FROM per_article
    `;
    const row = rows[0];
    const medianRaw = row?.['median'];
    const median =
      medianRaw === null || medianRaw === undefined ? null : toNum(medianRaw, Number.NaN);

    return {
      accountId,
      medianClientUsd: median === null || !Number.isFinite(median) ? null : median,
      sampleSize: toInt(row?.['sample_size'], 0),
    };
  }

  async function dueProjects(at: Date, limit: number): Promise<DueProject[]> {
    const safeLimit = Math.max(1, Math.trunc(limit));
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT
        id,
        account_id,
        name,
        url AS site_url,
        language,
        mode::text AS mode,
        posts_per_week,
        preferred_weekday,
        preferred_hour,
        timezone,
        next_run_at
      FROM projects
      WHERE next_run_at IS NOT NULL AND next_run_at <= ${toIso(at)}
      ORDER BY next_run_at ASC
      LIMIT ${safeLimit}
    `;
    return rows.map((row) => ({
      id: String(row['id']),
      accountId: String(row['account_id']),
      name: String(row['name']),
      siteUrl: String(row['site_url'] ?? ''),
      language: String(row['language'] ?? 'en'),
      mode: String(row['mode']),
      postsPerWeek: toInt(row['posts_per_week'], 1),
      preferredWeekday:
        row['preferred_weekday'] === null || row['preferred_weekday'] === undefined
          ? null
          : toInt(row['preferred_weekday'], 0),
      preferredHour:
        row['preferred_hour'] === null || row['preferred_hour'] === undefined
          ? null
          : toInt(row['preferred_hour'], 0),
      timezone: String(row['timezone'] ?? 'UTC'),
      nextRunAt: toDate(row['next_run_at']),
    }));
  }

  /**
   * Проекты, у которых слота ещё нет (`next_run_at IS NULL`) и включено
   * автопланирование.
   *
   * `auto_schedule` читаем в выборке, а не только в `WHERE`: планировщик
   * проверяет флаг ещё раз, и тест может доказать «выключенный флаг — слота
   * нет», не поднимая базу.
   */
  async function unslottedProjects(limit: number): Promise<UnslottedProject[]> {
    const safeLimit = Math.max(1, Math.trunc(limit));
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT
        id,
        name,
        posts_per_week,
        preferred_weekday,
        preferred_hour,
        timezone,
        auto_schedule
      FROM projects
      WHERE auto_schedule = TRUE AND next_run_at IS NULL
      ORDER BY created_at ASC
      LIMIT ${safeLimit}
    `;
    return rows.map((row) => ({
      id: String(row['id']),
      name: String(row['name']),
      postsPerWeek: toInt(row['posts_per_week'], 1),
      preferredWeekday:
        row['preferred_weekday'] === null || row['preferred_weekday'] === undefined
          ? null
          : toInt(row['preferred_weekday'], 0),
      preferredHour:
        row['preferred_hour'] === null || row['preferred_hour'] === undefined
          ? null
          : toInt(row['preferred_hour'], 0),
      timezone: String(row['timezone'] ?? 'UTC'),
      autoSchedule: row['auto_schedule'] === true,
    }));
  }

  /**
   * Первый слот проекта. Условие `next_run_at IS NULL` в `UPDATE` — единственная
   * защита от перезаписи: ручной «Generate now» пишет `next_run_at = NOW()`
   * своим запросом, и если он успел раньше, здесь обновление не задевает строк.
   */
  async function setFirstRunAt(projectId: string, nextRunAt: Date): Promise<boolean> {
    const rows: Array<Record<string, unknown>> = await sql`
      UPDATE projects
      SET next_run_at = ${toIso(nextRunAt)}, updated_at = NOW()
      WHERE id = ${projectId} AND next_run_at IS NULL
      RETURNING id
    `;
    return rows.length > 0;
  }

  /**
   * Ближайший headline проекта, которому наступило время стать статьёй.
   *
   * Headline приоритетнее идей (см. `scheduler.ts`): клиент назначил
   * заголовок сам, и статья создаётся именно с ним. `scheduled_for` в будущем
   * ещё не наступил — такой headline тик пропускает до своей даты.
   */
  async function nextPlannedHeadline(
    projectId: string,
    at: Date,
  ): Promise<PlannedHeadline | null> {
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT id, title, angle, source
      FROM headlines
      WHERE project_id = ${projectId}
        AND status = 'planned'
        AND article_id IS NULL
        AND (scheduled_for IS NULL OR scheduled_for <= ${toIso(at)})
      ORDER BY scheduled_for ASC NULLS LAST, created_at ASC
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      id: String(row['id']),
      title: String(row['title']),
      angle: toText(row['angle']),
      source: String(row['source'] ?? 'manual'),
    };
  }

  async function nextPlannedIdea(projectId: string, at: Date): Promise<PlannedIdea | null> {
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT
        i.id,
        i.title,
        i.angle,
        i.keyword_id,
        i.priority,
        i.not_before,
        k.phrase AS keyword
      FROM ideas i
      LEFT JOIN keywords k ON k.id = i.keyword_id
      WHERE i.project_id = ${projectId}
        AND i.status = 'planned'
        AND (i.not_before IS NULL OR i.not_before <= ${toIso(at)})
      ORDER BY i.priority DESC, i.not_before NULLS LAST, i.created_at ASC
      LIMIT 1
    `;
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      id: String(row['id']),
      title: String(row['title']),
      angle: toText(row['angle']),
      keywordId: toText(row['keyword_id']),
      keyword: toText(row['keyword']),
      priority: toInt(row['priority'], 0),
      notBefore: toDate(row['not_before']),
    };
  }

  async function takenSlugs(projectId: string, base: string): Promise<string[]> {
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT slug
      FROM articles
      WHERE project_id = ${projectId} AND (slug = ${base} OR slug LIKE ${`${base}-%`})
      LIMIT 200
    `;
    return rows.map((row) => String(row['slug']));
  }

  async function shiftNextRun(projectId: string, nextRunAt: Date): Promise<void> {
    await sql`
      UPDATE projects
      SET next_run_at = ${toIso(nextRunAt)}, updated_at = NOW()
      WHERE id = ${projectId}
    `;
  }

  async function scheduleArticle(input: ScheduleArticleInput): Promise<ScheduleResult> {
    return sql.begin(async (tx) => {
      // Проект блокируем первым и сразу проверяем слот: если второй экземпляр
      // планировщика уже успел его сдвинуть, здесь получаем `stale_slot`,
      // а не вторую статью на тот же слот.
      const projects: Array<Record<string, unknown>> = await tx`
        SELECT id, account_id, next_run_at
        FROM projects
        WHERE id = ${input.projectId}
        FOR UPDATE
      `;
      const project = projects[0];
      if (project === undefined) {
        return { ok: false, reason: 'stale_slot' };
      }
      const slot = toDate(project['next_run_at']);
      if (slot !== null && slot.getTime() > input.at.getTime()) {
        return { ok: false, reason: 'stale_slot' };
      }

      if (input.headlineId !== undefined) {
        // Headline-путь: строка блокируется и проверяется так же, как идея,
        // и повторный тик по тому же headline получит `duplicate` — вторая
        // статья и второе списание кредита невозможны.
        const headlines: Array<Record<string, unknown>> = await tx`
          SELECT id
          FROM headlines
          WHERE id = ${input.headlineId}
            AND project_id = ${input.projectId}
            AND status = 'planned'
            AND article_id IS NULL
          FOR UPDATE
        `;
        if (headlines.length === 0) {
          return { ok: false, reason: 'duplicate' };
        }
      } else {
        const ideas: Array<Record<string, unknown>> = await tx`
          SELECT id
          FROM ideas
          WHERE id = ${input.ideaId} AND project_id = ${input.projectId} AND status = 'planned'
          FOR UPDATE
        `;
        if (ideas.length === 0) {
          return { ok: false, reason: 'duplicate' };
        }
      }

      const accounts: Array<Record<string, unknown>> = await tx`
        SELECT credits
        FROM accounts
        WHERE id = ${input.accountId}
        FOR UPDATE
      `;
      const credits = toInt(accounts[0]?.['credits'], 0);
      if (credits < 1) {
        return { ok: false, reason: 'insufficient_credits' };
      }

      const inserted: Array<Record<string, unknown>> = await tx`
        INSERT INTO articles (project_id, idea_id, slug, title, status, custom_headline, is_news)
        VALUES
          (${input.projectId}, ${input.ideaId}, ${input.slug}, ${input.title}, 'generating',
           ${input.customHeadline ?? null}, ${input.isNews === true ? 1 : 0})
        ON CONFLICT DO NOTHING
        RETURNING id
      `;
      const articleId = inserted[0]?.['id'];
      if (articleId === undefined) {
        return { ok: false, reason: 'duplicate' };
      }
      const id = String(articleId);

      await tx`
        INSERT INTO credit_transactions (account_id, delta, reason, article_id)
        VALUES (${input.accountId}, -1, 'spend', ${id})
      `;
      await tx`
        UPDATE accounts
        SET credits = credits - 1, updated_at = NOW()
        WHERE id = ${input.accountId}
      `;
      if (input.headlineId !== undefined) {
        // Headline потреблён: `used` + back-link на статью.
        await tx`
          UPDATE headlines
          SET status = 'used', article_id = ${id}, updated_at = NOW()
          WHERE id = ${input.headlineId}
        `;
      } else {
        await tx`
          UPDATE ideas
          SET status = 'used', updated_at = NOW()
          WHERE id = ${input.ideaId}
        `;
      }
      await tx`
        UPDATE projects
        SET next_run_at = ${toIso(input.nextRunAt)}, updated_at = NOW()
        WHERE id = ${input.projectId}
      `;

      // Никакой постановки в очередь внутри транзакции: задача, поставленная
      // до коммита, стартует раньше, чем статья становится видна другим
      // соединениям (у воркера свой пул). За это отвечает вызывающий код —
      // сразу после возврата из этой функции, с компенсацией через
      // `failScheduledArticle`, если очередь не ответила.
      return { ok: true, articleId: id };
    });
  }

  /**
   * Число идей `planned` у проекта — по нему планировщик решает, нужен ли
   * онбординг.
   *
   * `not_before` в счёт не входит: идея, запланированная на потом, — это всё
   * ещё идея, и перегенерировать очередь из-за неё означало бы платить модели
   * каждые 15 минут. Такой проект тик просто пропускает до наступления даты.
   */
  async function plannedIdeasCount(projectId: string): Promise<number> {
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT COUNT(*) AS count
      FROM ideas
      WHERE project_id = ${projectId} AND status = 'planned'
    `;
    return toInt(rows[0]?.['count'], 0);
  }

  /** Заголовки всех идей проекта: генератор идей не должен предлагать то, что уже писали. */
  async function existingIdeaTitles(projectId: string, limit: number): Promise<string[]> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) {
      return [];
    }
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT title
      FROM ideas
      WHERE project_id = ${projectId}
      ORDER BY created_at DESC
      LIMIT ${safeLimit}
    `;
    return rows.map((row) => String(row['title']));
  }

  /** Фразы всех ключевиков проекта: они переиспользуются, а не копируются с другим регистром. */
  async function existingKeywordPhrases(projectId: string, limit: number): Promise<string[]> {
    const safeLimit = Math.max(0, Math.trunc(limit));
    if (safeLimit === 0) {
      return [];
    }
    const rows: Array<Record<string, unknown>> = await sql`
      SELECT phrase
      FROM keywords
      WHERE project_id = ${projectId}
      ORDER BY created_at DESC
      LIMIT ${safeLimit}
    `;
    return rows.map((row) => String(row['phrase']));
  }

  /**
   * Пакетная запись онбординга: сперва ключевики одной пачкой (дубли фраз
   * молча отбрасывает уникальный индекс), затем идеи той же пачкой.
   *
   * Порядок важен: идея ссылается на `keywords.id`, а его мы узнаём из
   * `SELECT` после вставки — он же находит и фразы, которые в проекте уже
   * были (их идеи и должны получить, а не плодить копию с другим регистром).
   * Всё в одной транзакции: половины идей быть не должно.
   */
  async function insertIdeationBatch(input: {
    projectId: string;
    keywords: readonly KeywordInsert[];
    ideas: readonly IdeaInsert[];
  }): Promise<SeededIdea[]> {
    if (input.keywords.length === 0 && input.ideas.length === 0) {
      return [];
    }

    return sql.begin(async (tx) => {
      if (input.keywords.length > 0) {
        const rows = input.keywords.map((keyword) => ({
          project_id: input.projectId,
          phrase: keyword.phrase,
          intent: keyword.intent,
          source: keyword.source,
          priority: keyword.priority,
        }));
        await tx`
          INSERT INTO keywords ${tx(rows, KEYWORD_COLUMNS)}
          ON CONFLICT (project_id, phrase) DO NOTHING
        `;
      }

      const phrases = [
        ...new Set([
          ...input.keywords.map((keyword) => keyword.phrase),
          ...input.ideas
            .map((idea) => idea.keywordPhrase)
            .filter((phrase): phrase is string => phrase !== null && phrase !== ''),
        ]),
      ];
      /** Точная фраза → id строки `keywords` (вставленной или бывшей в проекте). */
      const idByPhrase = new Map<string, string>();
      if (phrases.length > 0) {
        const found: Array<Record<string, unknown>> = await tx`
          SELECT id, phrase
          FROM keywords
          WHERE project_id = ${input.projectId} AND phrase = ANY(${phrases}::text[])
        `;
        for (const row of found) {
          idByPhrase.set(String(row['phrase']), String(row['id']));
        }
      }
      /** Обратная связь нужна, чтобы вернуть идее её фразу вместе с id. */
      const phraseById = new Map<string, string>();
      for (const [phrase, id] of idByPhrase) {
        phraseById.set(id, phrase);
      }

      if (input.ideas.length === 0) {
        return [];
      }
      const ideaRows = input.ideas.map((idea) => ({
        project_id: input.projectId,
        keyword_id:
          idea.keywordPhrase === null ? null : (idByPhrase.get(idea.keywordPhrase) ?? null),
        title: idea.title,
        angle: idea.angle,
        priority: idea.priority,
        status: 'planned',
      }));
      const inserted: Array<Record<string, unknown>> = await tx`
        INSERT INTO ideas ${tx(ideaRows, IDEA_COLUMNS)}
        RETURNING id, title, angle, priority, keyword_id, not_before, status::text AS status
      `;

      return inserted.map((row) => {
        const keywordId = toText(row['keyword_id']);
        return {
          id: String(row['id']),
          title: String(row['title']),
          angle: toText(row['angle']),
          keywordId,
          keyword: keywordId === null ? null : (phraseById.get(keywordId) ?? null),
          priority: toInt(row['priority'], 0),
          status: String(row['status'] ?? 'planned'),
          notBefore: toDate(row['not_before']),
        };
      });
    });
  }

  /**
   * Проект в `error`: онбординг не получился. `next_run_at` не трогаем —
   * слот сдвинет планировщик, и до следующего раза админ успеет починить
   * адрес сайта или ключ модели.
   */
  async function markProjectError(projectId: string): Promise<void> {
    await sql`
      UPDATE projects
      SET status = 'error', updated_at = NOW()
      WHERE id = ${projectId}
    `;
  }

  return {
    loadArticle,
    loadRelatedArticles,
    markGenerating,
    startStepRun,
    finishStepRun,
    insertLlmCalls,
    nextVersionNumber,
    insertVersion,
    finalizeArticle,
    markFailed,
    refundCredit,
    dueProjects,
    unslottedProjects,
    setFirstRunAt,
    nextPlannedHeadline,
    nextPlannedIdea,
    takenSlugs,
    shiftNextRun,
    accountBudget,
    expectedArticleCost,
    scheduleArticle,
    failScheduledArticle,
    plannedIdeasCount,
    existingIdeaTitles,
    existingKeywordPhrases,
    insertIdeationBatch,
    markProjectError,
  };
}
