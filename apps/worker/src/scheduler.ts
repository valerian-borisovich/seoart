/**
 * Точка входа планировщика (сервис `scheduler`): тикер раз в 15 минут.
 *
 * По дизайну (docs/design/mvp-design.md, раздел 4) планировщик раз в 15 минут
 * смотрит, у каких проектов наступил слот (`projects.next_run_at <= now`), и для
 * каждого ставит в `seoart:article.generate` одну задачу: берёт ближайшую идею
 * (`status = 'planned'`, `not_before <= now` или пусто), создаёт статью с
 * уникальным в проекте slug'ом, списывает 1 кредит и сдвигает `next_run_at`.
 *
 * Что не так с идеями и кредитами — не ошибка, а штатный пропуск: проект без
 * идей и проект без кредитов просто получает следующий слот и informative log
 * (кредиты кончаются чаще, чем всё остальное, и молчание здесь читается как
 * поломка).
 *
 * Идеи у проекта, впрочем, тоже могут не кончаться, а ещё не начаться. Тогда
 * тик сначала наполняет очередь сам — онбордингом (`ideation-job.ts`: обход
 * сайта и генератор идей, без списания кредита) — и только если после него
 * идеи так и нет, это `no_ideas`. Проект с сорванным онбордингом помечается
 * `status = 'error'`, но соседние проекты тика продолжают.
 *
 * До всего этого тик делает то, без чего автопилот вообще не стартует:
 * проектам с `auto_schedule = true` и пустым `next_run_at` он ставит первый
 * слот (`armUnslottedProjects`). Без этого прохода новый проект с NULL жил бы
 * вечно: планировщик берёт только `next_run_at <= now`.
 *
 * Структура та же, что была: что делать на тике — `runScheduledGeneration`,
 * как часто — `schedulerTickMs()`, цикл с чистой остановкой — `startScheduler()`.
 *
 * Интервал читается из `SCHEDULER_TICK_MS` (по умолчанию 15 минут) и берётся
 * напрямую из `process.env`: в строгой схеме окружения (`getEnv()`) переменной
 * нет, а пакеты править нельзя.
 *
 * Плюс к этому каждый тик оставляет в базе «сердцебиение» — строку
 * `scheduler_state` (последний тик, обещанный следующий, фактический интервал).
 * Запись происходит до разбора проектов и независимо от итога тика: пустой
 * тик, пропущенный из-за наложения и тик, развалившийся с ошибкой, — всё это
 * тики, и страница проекта должна показывать по ним честный обратный отсчёт, а
 * не дату из вчерашнего запуска.
 */

import {
  AppError,
  DEFAULT_CLIENT_MARKUP_PERCENT,
  firstRunAt,
  slotOrigin as slotOriginOf,
  type BudgetPolicy,
} from '@seoart/shared';
import type { EnvSource } from '@seoart/shared';
import type { Db } from '@seoart/db';
import type { Queue } from 'bullmq';
import {
  budgetDecision,
  expectedArticleClientUsd,
  type BudgetDecision,
} from './budget';
import {
  createArticleGenerateQueue,
  enqueueArticleGenerate,
  type ArticleGenerateJobData,
  type ArticleGenerateJobResult,
} from './queues';
import type { DepsOptions } from './deps';
import { describeError } from './errors';
import { plannedFromSeed, runIdeationForProject, type IdeationJobPorts } from './ideation-job';
import { nextRunAt } from './schedule';
import { slugifyTitle, uniqueSlug } from './slug';
import { createRuntime } from './ports';
import type {
  AccountBudget,
  DueProject,
  PlannedHeadline,
  PlannedIdea,
  SchedulerRepository,
  UnslottedProject,
} from './repository';

/** Интервал тика по умолчанию: 15 минут. */
export const DEFAULT_SCHEDULER_TICK_MS = 900_000;

/**
 * Нижний предел интервала: меньше 100 мс тикер начинает печатать логи быстрее,
 * чем их читает человек, и это почти всегда опечатка в переменной окружения.
 */
const MIN_SCHEDULER_TICK_MS = 100;

/** Сколько проектов успеть за один тик (порядок — по `next_run_at`). */
export const PROJECTS_PER_TICK = 20;

/**
 * На сколько отложить проект, которому не хватило кредита: час, а не неделя.
 * Покупка кредитов должна подхватиться быстро, а слот по расписанию — это
 * про регулярность публикаций, а не про «мы знаем, что у вас кончились деньги».
 */
export const NO_CREDITS_RETRY_MS = 3_600_000;

/**
 * На сколько отложить проект с исчерпанным денежным бюджетом и политикой
 * `pause`. Та же пауза, что и для кредитов (`NO_CREDITS_RETRY_MS`): покупка
 * кредитов или новый платёжный период должны подхватиться быстро, а проверка
 * бюджета дешёвая — два запроса к базе на проект.
 */
export const NO_BUDGET_RETRY_MS = NO_CREDITS_RETRY_MS;

/**
 * Интервал тика из `SCHEDULER_TICK_MS` в миллисекундах.
 *
 * Пустая строка означает «не задано» и даёт значение по умолчанию — как в
 * остальном окружении. Всё, что не целое число миллисекунд, — ошибка на старте,
 * а не таймер с NaN внутри.
 *
 * @throws AppError с текстом про испорченную переменную.
 */
export function schedulerTickMs(source: EnvSource = process.env): number {
  const raw = source.SCHEDULER_TICK_MS;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_SCHEDULER_TICK_MS;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_SCHEDULER_TICK_MS) {
    throw new AppError(
      'validation_error',
      `SCHEDULER_TICK_MS: ожидалось целое число миллисекунд не меньше ${MIN_SCHEDULER_TICK_MS}, ` +
        `получено «${raw}»`,
      { details: { SCHEDULER_TICK_MS: raw } },
    );
  }
  return value;
}

/**
 * Что планировщик сообщает о себе в `scheduler_state` после каждого тика.
 *
 * Три числа, и все три — про планировщик, а не про проекты: страница проекта
 * показывает по ним «ближайший тик будет через N минут» и должна врать ровно
 * настолько, насколько соврал сам тикер.
 */
export interface SchedulerTickState {
  /** Момент тика. */
  readonly lastTickAt: Date;
  /** До какого момента ждём следующий тик: `lastTickAt + intervalMs`. */
  readonly nextTickAt: Date;
  /** Фактический интервал тика — тот, что читается из `SCHEDULER_TICK_MS`. */
  readonly intervalMs: number;
}

/** Записать состояние тика в базу. */
export type TickStateRecorder = (state: SchedulerTickState) => Promise<void>;

/**
 * Состояние тика из «сейчас» и интервала.
 *
 * Отдельная чистая функция потому, что здесь единственное место, где из
 * интервала получается дата: rounding, часовой пояс и «а не назад ли считать»
 * проверяются тестом без базы и без таймера.
 */
export function schedulerTickState(at: Date, intervalMs: number): SchedulerTickState {
  return {
    lastTickAt: at,
    nextTickAt: new Date(at.getTime() + intervalMs),
    intervalMs,
  };
}

/**
 * Писатель состояния в таблицу `scheduler_state`.
 *
 * Один ряд с ключом `main`: `INSERT ... ON CONFLICT DO UPDATE`, поэтому строка
 * появляется на первом же тике и дальше только обновляется. `updated_at`
 * проставляется в SQL явно: drizzle подставляет его лишь в своих builder-запросах,
 * а здесь сырой tagged template (см. шапку `repository.ts`).
 *
 * Дата берётся из `${...}` — postgres.js передаёт их параметром запроса, так что
 * формат задаёт драйвер, а не склейка строк. В параметр уходит ISO-строка, а не
 * объект `Date`: postgres.js 4 сериализует `Date` как строку и на `timestamptz`
 * это не проходит, а `::timestamptz` снимает последнее сомнение в типе.
 */
export function createTickStateWriter(client: Db['$client']): TickStateRecorder {
  return async (state: SchedulerTickState): Promise<void> => {
    await client`
      INSERT INTO scheduler_state (id, last_tick_at, next_tick_at, interval_ms, created_at, updated_at)
      VALUES (
        'main',
        ${state.lastTickAt.toISOString()}::timestamptz,
        ${state.nextTickAt.toISOString()}::timestamptz,
        ${state.intervalMs},
        NOW(),
        NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        last_tick_at = EXCLUDED.last_tick_at,
        next_tick_at = EXCLUDED.next_tick_at,
        interval_ms = EXCLUDED.interval_ms,
        updated_at = NOW()
    `;
  };
}

/**
 * Записать состояние тика и не позволить этой записи сломать тик.
 *
 * Планировщик пришёл из другой задачи — публиковать статьи; если база в эту
 * секунду недоступна, клиент теряет минуту обратного отсчёта, а не автопилот.
 * Поэтому ошибка только логируется.
 */
async function recordTickState(
  ports: SchedulerPorts,
  at: Date,
  intervalMs: number,
): Promise<void> {
  const recorder = ports.recordTickState;
  if (recorder === undefined) {
    return;
  }

  try {
    await recorder(schedulerTickState(at, intervalMs));
  } catch (error: unknown) {
    const errorLog =
      ports.errorLog ?? ((message: string): void => console.error(message));
    errorLog(`scheduler: не записал состояние тика: ${describeError(error)}`);
  }
}

/** Зависимости одного тика. */
export interface SchedulerPorts {
  readonly repo: SchedulerRepository;
  readonly queue: Queue<ArticleGenerateJobData, ArticleGenerateJobResult>;
  readonly now?: () => Date;
  readonly log?: (message: string) => void;
  readonly errorLog?: (message: string) => void;
  /** Лимит проектов за тик (по умолчанию `PROJECTS_PER_TICK`). */
  readonly limit?: number;
  /** Сколько проектов без слота вооружить первым запуском (по умолчанию `ARM_PER_TICK`). */
  readonly armLimit?: number;
  /** Пауза для проекта без кредитов (по умолчанию `NO_CREDITS_RETRY_MS`). */
  readonly noCreditsRetryMs?: number;
  /** Пауза для проекта на паузе по бюджету (по умолчанию `NO_BUDGET_RETRY_MS`). */
  readonly noBudgetRetryMs?: number;
  /**
   * Наценка для запасной оценки цены статьи, процентов сверху
   * (по умолчанию `DEFAULT_CLIENT_MARKUP_PERCENT`). Нужна, только если истории
   * затрат у аккаунта ещё нет: медиана считается по уже посчитанным суммам.
   */
  readonly markupPercent?: number;
  /**
   * Онбординг идей: чем наполнить очередь проекта, у которого её нет. Без него
   * пустая очередь остаётся штатным пропуском `no_ideas` — так работают тесты
   * и прогоны без ключей модели.
   */
  readonly ideation?: IdeationJobPorts;
  /**
   * Запись «сердцебиения» в `scheduler_state` (см. `createTickStateWriter`).
   *
   * Поля нет — не пишем: так устроены тесты и dry-прогоны без базы. Ошибка
   * записи не прерывает тик: планирование важнее отсчёта на странице, а
   * молчаливо проглоченная ошибка — нет, она уходит в `errorLog`.
   */
  readonly recordTickState?: TickStateRecorder;
}

/** Чем закончился разбор одного проекта. */
export type ProjectTickOutcome =
  | 'scheduled'
  /** Транзакция прошла, а очередь задачу не приняла: статья откатана в `failed`, кредит возвращён. */
  | 'enqueue_failed'
  | 'no_ideas'
  | 'no_credits'
  | 'no_budget'
  | 'stale_slot'
  | 'duplicate';

/**
 * От какой точки считать следующий слот.
 *
 * Обычно это наступивший `next_run_at`: иначе расписание каждый тик уезжает
 * на время своей же обработки. Но если планировщик стоял неделю, отсчёт от
 * старого слота дал бы серию немедленных повторов; поэтому берём более позднюю
 * из двух точек. Правило живёт в `@seoart/shared` (там же, где и календарь),
 * здесь только проекция на поле записи проекта.
 */
export function slotOrigin(project: DueProject, at: Date): Date {
  return slotOriginOf(project.nextRunAt, at);
}

/**
 * Сколько проектов без слота вооружить за один тик.
 *
 * Проектов без `next_run_at` может быть сразу много (например, после импорта
 * базы), а вооружение — дешёвый `UPDATE` по одному проекту. 50 за тик значит,
 * что тысяча новых проектов встанет в расписание за ~20 минут тиков и ни один
 * из них не ждёт дольше получаса.
 */
export const ARM_PER_TICK = 50;

/**
 * Первый слот проекта, у которого расписания ещё нет.
 *
 * Считаем от «сейчас» и в таймзоне проекта: клиент, выбравший «понедельник,
 * 9:00» в `Europe/Moscow`, увидит в `next_run_at` 06:00 UTC понедельника, а не
 * девять утра по серверному времени.
 */
export function projectFirstRunAt(project: UnslottedProject, at: Date): Date {
  return firstRunAt(
    {
      postsPerWeek: project.postsPerWeek,
      preferredWeekday: project.preferredWeekday,
      preferredHour: project.preferredHour,
      timezone: project.timezone,
    },
    at,
  );
}

/**
 * Автопланирование: проектам без слота ставим первый.
 *
 * Планировщик берёт в работу только `next_run_at IS NOT NULL AND next_run_at
 * <= now`, поэтому проект, созданный с NULL, сам не стартовал бы никогда —
 * онбордингу идей и первому тиканию нужен хотя бы один слот. Этот проход
 * идёт ПЕРЕД выбором проектов с наступившим слотом и правил не меняет:
 *
 * - `auto_schedule = false` — слот не ставим вовсе (расписание ведёт человек
 *   или кнопка «Generate now»);
 * - слот уже есть — не перезаписываем: условие `next_run_at IS NULL` в `UPDATE`
 *   проигрывает гонку кнопке «Generate now» и второму экземпляру планировщика,
 *   и это правильный исход, а не ошибка;
 * - ошибка одного проекта не останавливает ни остальные проекты, ни тик.
 */
export async function armUnslottedProjects(
  ports: SchedulerPorts,
  at: Date,
): Promise<number> {
  const log = ports.log ?? ((message: string): void => console.log(message));
  const errorLog = ports.errorLog ?? ((message: string): void => console.error(message));

  let candidates: UnslottedProject[];
  try {
    candidates = await ports.repo.unslottedProjects(ports.armLimit ?? ARM_PER_TICK);
  } catch (error: unknown) {
    errorLog(
      `scheduler: не получил проекты без слота — автопланирование в этом тике пропущено: ` +
        describeError(error),
    );
    return 0;
  }

  let armed = 0;
  for (const project of candidates) {
    if (!project.autoSchedule) {
      // Основное правило в SQL-фильтре; эта проверка — страховка, что случайная
      // правка запроса не заставит планировщика включиться там, где его выключили.
      log(`scheduler: «${project.name}» — auto_schedule выключен, первый слот не ставлю`);
      continue;
    }
    try {
      const first = projectFirstRunAt(project, at);
      const set = await ports.repo.setFirstRunAt(project.id, first);
      if (!set) {
        log(
          `scheduler: «${project.name}» — слот уже поставили не мы (ручной запуск или ` +
            'второй экземпляр), не перезаписываю',
        );
        continue;
      }
      armed += 1;
      log(
        `scheduler: «${project.name}» — автопланирование: первый слот ${first.toISOString()} ` +
          `(${project.postsPerWeek} пост./нед, таймзона ${project.timezone})`,
      );
    } catch (error: unknown) {
      errorLog(
        `scheduler: «${project.name}» — не удалось поставить первый слот: ${describeError(error)}`,
      );
    }
  }

  return armed;
}

/** Следующий слот проекта по его расписанию. */
export function projectNextRunAt(project: DueProject, at: Date): Date {
  return nextRunAt({
    from: slotOrigin(project, at),
    postsPerWeek: project.postsPerWeek,
    preferredWeekday: project.preferredWeekday,
    preferredHour: project.preferredHour,
    timezone: project.timezone,
  });
}

/** Что тик создаёт как статью: headline клиента (приоритет) или идею. */
type TickTopic =
  | ({ readonly kind: 'headline' } & PlannedHeadline)
  | ({ readonly kind: 'idea' } & PlannedIdea);

/**
 * Итог проверки денежного бюджета одного проекта: решение и цифры, по которым
 * оно принято. Цифры возвращаем вместе с решением, потому что единственное, что
 * по ним потом разбираются (почему у клиента бесплатные модели), — это лог.
 */
export interface ProjectBudget {
  readonly decision: BudgetDecision;
  readonly budgetUsd: number;
  readonly spentUsd: number;
  readonly expectedClientUsd: number;
  readonly policy: BudgetPolicy;
}

/**
 * Бюджет проекта: аккаунт → потрачено → медиана цены статьи → решение.
 *
 * Проверка стоит ДО темы тика и до списания кредита. Порядок принципиальный:
 * `pause` должна означать «ни статьи, ни кредита, ни обращения к модели», а
 * онбординг идей (`pickTopicForTick`) тоже ходит в модель и тоже стоит денег.
 *
 * Аккаунта в базе нет — считаем обычный режим и громко пишем в errorLog:
 * молча поставить проект на паузу из-за собственной ошибки запроса было бы
 * хуже, чем пропустить тик клиенту, у которого всё в порядке.
 */
export async function resolveProjectBudget(
  project: DueProject,
  ports: SchedulerPorts,
): Promise<ProjectBudget> {
  const errorLog = ports.errorLog ?? ((message: string): void => console.error(message));
  const accountId = project.accountId;

  const snapshot: AccountBudget | null = await ports.repo.accountBudget(accountId);
  if (snapshot === null) {
    errorLog(
      `scheduler: проект «${project.name}» — аккаунт ${accountId} не найден, ` +
        'бюджет не проверить; пишу обычными моделями',
    );
    return {
      decision: 'normal',
      budgetUsd: 0,
      spentUsd: 0,
      expectedClientUsd: 0,
      policy: 'free',
    };
  }

  const expected = await ports.repo.expectedArticleCost(accountId);
  const expectedClientUsd = expectedArticleClientUsd(
    expected.medianClientUsd,
    ports.markupPercent ?? DEFAULT_CLIENT_MARKUP_PERCENT,
  );
  const decision = budgetDecision({
    budgetUsd: snapshot.budgetUsd,
    spentUsd: snapshot.spentUsd,
    expectedClientUsd,
    policy: snapshot.policy,
  });

  return {
    decision,
    budgetUsd: snapshot.budgetUsd,
    spentUsd: snapshot.spentUsd,
    expectedClientUsd,
    policy: snapshot.policy,
  };
}

/** Строка о бюджете в лог: её читают, когда объясняют клиенту бесплатный прогон. */
function describeBudget(project: DueProject, budget: ProjectBudget): string {
  return (
    `scheduler: «${project.name}» — бюджет $${budget.budgetUsd.toFixed(2)}, ` +
    `потрачено $${budget.spentUsd.toFixed(2)}, ожидаемая цена статьи ` +
    `$${budget.expectedClientUsd.toFixed(4)}, политика «${budget.policy}» → ${budget.decision}`
  );
}

/**
 * Тема тика: сначала planned-headline проекта (заголовок, назначенный
 * клиентом), затем очередь идей, и если она пуста — онбординг.
 *
 * Headline приоритетен, даже если идей в очереди уже много: это именно тот
 * заголовок, который клиент попросил опубликовать, и статья создаётся с ним
 * как `custom_headline`. Headline со `scheduled_for` в будущем тик не берёт —
 * его время ещё не наступило (проверка живёт в `repo.nextPlannedHeadline`).
 *
 * Онбординг вправе ничего не дать (генерация не удалось или проект уже наполнен
 * другим тиком): тогда `null`, и `tickProject` оформляет штатный пропуск.
 * Логи онбординга идут в те же потоки, что и логи тика.
 */
async function pickTopicForTick(
  project: DueProject,
  ports: SchedulerPorts,
  at: Date,
  depsOptions: DepsOptions,
): Promise<TickTopic | null> {
  const headline = await ports.repo.nextPlannedHeadline(project.id, at);
  if (headline !== null) {
    const log = ports.log ?? ((message: string): void => console.log(message));
    log(
      `scheduler: «${project.name}» — беру planned-headline «${headline.title}» ` +
        'вместо идеи очереди',
    );
    return { kind: 'headline', ...headline };
  }

  const idea = await ports.repo.nextPlannedIdea(project.id, at);
  if (idea !== null) {
    return { kind: 'idea', ...idea };
  }

  const ideation = ports.ideation;
  if (ideation === undefined) {
    return null;
  }

  const seeded = await runIdeationForProject(project, {
    ...ideation,
    now: (): Date => at,
    log: ports.log,
    errorLog: ports.errorLog,
    // Онбординг пишет в ту же очередь идей, из которой сейчас родится статья:
    // при исчерпанном бюджете он тоже обязан идти на бесплатных моделях.
    freeOnly: depsOptions.freeOnly === true,
  });
  if (seeded === null) {
    return null;
  }

  const log = ports.log ?? ((message: string): void => console.log(message));
  log(
    `scheduler: «${project.name}» — онбординг дал первую идею «${seeded.title}», ` +
      'беру её в работу тем же тиком',
  );
  return { kind: 'idea', ...plannedFromSeed(seeded) };
}

/**
 * Постановка задачи уже закоммиченной статьи и компенсация, если очередь
 * не ответила.
 *
 * Порядок «сначала коммит, потом очередь» принципиальный: задача, поставленная
 * внутри транзакции `scheduleArticle`, доставалась воркеру через 20 мс — он
 * поднимал свою транзакцию, не видел строку статьи и писал «статьи нет …
 * пропускаю». Статья при этом оставалась в `generating` навсегда, кредит —
 * списанным, `step_runs` — пустым.
 *
 * Обратная сторона медали: между коммитом и очередью есть окно, в котором
 * очередь может отказать (Redis лег). Тогда кредит возвращает
 * `repo.failScheduledArticle`, а статья становится `failed` — честный провал
 * вместо вечно висящей генерации.
 */
async function enqueueScheduledArticle(
  ports: SchedulerPorts,
  input: {
    readonly project: DueProject;
    readonly articleId: string;
    readonly topic: TickTopic;
    readonly slug: string;
    readonly freeOnly: boolean;
    readonly nextRunAt: Date;
  },
): Promise<ProjectTickOutcome> {
  const { project, articleId, topic, slug, freeOnly, nextRunAt } = input;
  const log = ports.log ?? ((message: string): void => console.log(message));
  const errorLog = ports.errorLog ?? ((message: string): void => console.error(message));
  const origin = topic.kind === 'headline' ? 'headline' : 'идея';

  try {
    const enqueued = await enqueueArticleGenerate(ports.queue, {
      articleId,
      projectId: project.id,
      // Решение о моделях живёт в задаче: обработчик может начаться через
      // минуту, в другой процесс и с другим остатком бюджета.
      ...(freeOnly ? { freeOnly: true } : {}),
    });
    const label = enqueued.outcome === 'queued' ? 'поставлена задача' : 'задача уже в очереди';
    log(
      `scheduler: «${project.name}» → ${label} ${enqueued.jobId} (статья ${articleId}, slug «${slug}», ` +
        `${origin} «${topic.title}», ${freeOnly ? 'бесплатные модели' : 'обычные модели'}); ` +
        `следующий слот ${nextRunAt.toISOString()}`,
    );
    return 'scheduled';
  } catch (error: unknown) {
    errorLog(
      `scheduler: «${project.name}» — статья ${articleId} закоммичена, но очередь ` +
        `не приняла задачу: ${describeError(error)} — возвращаю кредит`,
    );
  }

  try {
    const compensation = await ports.repo.failScheduledArticle(articleId, project.accountId);
    const credit = compensation.refunded ? 'кредит возвращен' : 'кредит не возвращен';
    const status = compensation.marked ? 'статья → failed' : 'статья уже не generating, не трогаю';
    log(`scheduler: «${project.name}» — компенсация для статьи ${articleId}: ${status}, ${credit}`);
  } catch (compensationError: unknown) {
    errorLog(
      `scheduler: «${project.name}» — компенсация НЕ прошла для статьи ${articleId}: ` +
        `${describeError(compensationError)} — статья осталась в generating со списанным ` +
        'кредитом, нужен ручной разбор',
    );
  }

  return 'enqueue_failed';
}

/**
 * Один проект: бюджет → идея → slug → статья + кредит + новый слот → задача.
 *
 * Транзакцию со списанием делает `repo.scheduleArticle`, а задачу в очередь
 * ставит `enqueueScheduledArticle` — уже после коммита и с компенсацией, если
 * очередь отказала (см. её комментарий про гонку 21 мс).
 *
 * Денежный бюджет проверяется первым — до темы тика и до транзакции. Причина не
 * в экономии запросов, а в обещании политики `pause`: «бюджет кончился» должно
 * означать ноль списанных кредитов и ноль обращений к модели, а кредит
 * списывается именно здесь, внутри `scheduleArticle`.
 */
export async function tickProject(
  project: DueProject,
  ports: SchedulerPorts,
): Promise<ProjectTickOutcome> {
  const at = ports.now?.() ?? new Date();
  const log = ports.log ?? ((message: string): void => console.log(message));

  const budget = await resolveProjectBudget(project, ports);
  if (budget.decision === 'pause') {
    const retryAt = new Date(at.getTime() + (ports.noBudgetRetryMs ?? NO_BUDGET_RETRY_MS));
    await ports.repo.shiftNextRun(project.id, retryAt);
    log(
      `${describeBudget(project, budget)}: статья не создана, кредит не списан; ` +
        `вернёмся к ${retryAt.toISOString()}`,
    );
    return 'no_budget';
  }
  const freeOnly = budget.decision === 'free';
  if (freeOnly) {
    log(`${describeBudget(project, budget)}: пишу бесплатными моделями`);
  }
  const depsOptions: DepsOptions = { freeOnly };

  const topic = await pickTopicForTick(project, ports, at, depsOptions);
  if (topic === null) {
    const next = projectNextRunAt(project, at);
    await ports.repo.shiftNextRun(project.id, next);
    log(
      `scheduler: проект «${project.name}» — нет ни одного planned-headline ` +
        `и ни одной идеи planned к ${at.toISOString()}, ` +
        `следующий слот ${next.toISOString()}`,
    );
    return 'no_ideas';
  }

  const base = slugifyTitle(topic.title);
  const taken = await ports.repo.takenSlugs(project.id, base);
  const slug = uniqueSlug(base, taken);
  const next = projectNextRunAt(project, at);
  const isHeadline = topic.kind === 'headline';
  const ideaId = topic.kind === 'idea' ? topic.id : null;
  const headlineId = topic.kind === 'headline' ? topic.id : undefined;
  /** Headline из новостной ленты (source='generated') → статья с is_news=true. */
  const isNews = isHeadline && topic.source === 'generated';

  const result = await ports.repo.scheduleArticle({
    projectId: project.id,
    accountId: project.accountId,
    ideaId,
    slug,
    title: topic.title,
    ...(isHeadline ? { customHeadline: topic.title, headlineId, ...(isNews ? { isNews: true as const } : {}) } : {}),
    nextRunAt: next,
    at,
  });

  if (!result.ok) {
    if (result.reason === 'insufficient_credits') {
      const retryAt = new Date(at.getTime() + (ports.noCreditsRetryMs ?? NO_CREDITS_RETRY_MS));
      await ports.repo.shiftNextRun(project.id, retryAt);
      log(
        `scheduler: проект «${project.name}» — кредиты кончились, статья не создана; ` +
          `вернёмся к ${retryAt.toISOString()}`,
      );
      return 'no_credits';
    }

    log(
      `scheduler: проект «${project.name}» — пропускаю (${result.reason}): ` +
        `слот уже обработан другим тиком или статья по идее уже есть`,
    );
    return result.reason === 'stale_slot' ? 'stale_slot' : 'duplicate';
  }

  // Транзакция закоммичена: статью видят все соединения, поэтому очередь —
  // сейчас, а не внутри `scheduleArticle`.
  return await enqueueScheduledArticle(ports, {
    project,
    articleId: result.articleId,
    topic,
    slug,
    freeOnly,
    nextRunAt: next,
  });
}

/**
 * Один тик планировщика: автопланирование, затем все проекты с наступившим слотом.
 *
 * Первым идёт проход автопланирования (`armUnslottedProjects`): у проекта без
 * `next_run_at` слота ещё нет, и пока его не поставили, он не появится ни в
 * одном последующем тике.
 *
 * Ошибка одного проекта не отменяет остальные — иначе один кривой проект
 * останавливает весь автопилот. Возвращает число поставленных задач.
 */
export async function runScheduledGeneration(ports: SchedulerPorts): Promise<number> {
  const at = ports.now?.() ?? new Date();
  const log = ports.log ?? ((message: string): void => console.log(message));
  const errorLog =
    ports.errorLog ?? ((message: string): void => console.error(message));

  const armed = await armUnslottedProjects(ports, at);
  if (armed > 0) {
    log(`scheduler tick ${at.toISOString()}: первый слот получен проектов ${armed}`);
  }

  const projects = await ports.repo.dueProjects(at, ports.limit ?? PROJECTS_PER_TICK);
  if (projects.length === 0) {
    log(`scheduler tick ${at.toISOString()}: проектов с наступившим слотом нет`);
    return 0;
  }

  let scheduled = 0;
  for (const project of projects) {
    try {
      const outcome = await tickProject(project, ports);
      if (outcome === 'scheduled') {
        scheduled += 1;
      }
    } catch (error: unknown) {
      errorLog(`scheduler: проект ${project.id} развалился: ${describeError(error)}`);
    }
  }
  log(`scheduler tick ${at.toISOString()}: проектов ${projects.length}, задач поставлено ${scheduled}`);
  return scheduled;
}

/**
 * Функция для `startScheduler`: один тик, но без наложения.
 *
 * Тик ходит в базу и в Redis и вполне может оказаться дольше интервала; два
 * одновременных тика удвоили бы нагрузку, а `next_run_at` уже защищает от
 * двойных статей — но предупреждение в логе полезнее, чем молчаливая гонка.
 *
 * Состояние в `scheduler_state` пишется ДО того, как стало ясно, состоится ли
 * разбор проектов: пропущенный из-за наложения тик — всё равно тик, и
 * обещанный в нём следующий тик честнее вчерашней даты. `intervalMs` — тот же,
 * что у `startScheduler`: расхождение было бы видно на странице как отсчёт,
 * который никогда не сходится.
 */
export function createTickHandler(
  ports: SchedulerPorts,
  intervalMs: number = DEFAULT_SCHEDULER_TICK_MS,
): (at: Date) => void {
  let running = false;
  const errorLog =
    ports.errorLog ?? ((message: string): void => console.error(message));

  return (at: Date): void => {
    void recordTickState(ports, at, intervalMs);

    if (running) {
      errorLog('scheduler: предыдущий тик ещё выполняется — этот пропускаю');
      return;
    }
    running = true;
    runScheduledGeneration({ ...ports, now: (): Date => at })
      .catch((error: unknown): void => {
        errorLog(`scheduler: тик завершился ошибкой: ${describeError(error)}`);
      })
      .finally(() => {
        running = false;
      });
  };
}

/**
 * Тик «только лог» — для запуска без базы и Redis (например, проверка, что
 * тикер вообще живёт). Продакционный процесс использует `createTickHandler`.
 */
export function tick(at: Date = new Date()): void {
  console.log(`scheduler tick ${at.toISOString()}`);
}

/**
 * Запускает цикл тиков: первый сразу, дальше — каждые `tickMs`.
 * Возвращает функцию остановки: снять таймер, чтобы процесс вышел чисто.
 */
export function startScheduler(
  tickMs: number,
  onTick: (at: Date) => void = (at: Date): void => tick(at),
): () => void {
  onTick(new Date());
  const timer = setInterval(() => onTick(new Date()), tickMs);
  return () => {
    clearInterval(timer);
  };
}

function main(): void {
  const tickMs = schedulerTickMs();
  const runtime = createRuntime();
  const queue = createArticleGenerateQueue();

  console.log(
    `scheduler: старт, интервал ${tickMs} мс, очередь seoart:article.generate (pid ${process.pid})`,
  );

  const stopTicker = startScheduler(
    tickMs,
    createTickHandler(
      {
        repo: runtime.repo,
        queue,
        ideation: runtime.ideationPorts,
        recordTickState: createTickStateWriter(runtime.db.$client),
      },
      tickMs,
    ),
  );

  let stopping = false;
  const onStop = (signal: string): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    console.log(`scheduler: получен ${signal}`);
    stopTicker();
    queue
      .close()
      .then(() => console.log('scheduler: остановлен'))
      .catch((error: unknown) => {
        console.error(`scheduler: ошибка при остановке: ${describeError(error)}`);
        process.exitCode = 1;
      });
  };

  process.on('SIGINT', onStop);
  process.on('SIGTERM', onStop);
}

// Модуль импортируют тесты (`import type` и чистые функции), поэтому запуск
// процесса остаётся только когда файл запустили как точку входа.
const entrypoint = process.argv[1] ?? '';
if (entrypoint.endsWith('scheduler.ts') || entrypoint.endsWith('scheduler.js')) {
  try {
    main();
  } catch (error: unknown) {
    console.error(`scheduler: не запустился: ${describeError(error)}`);
    process.exitCode = 1;
  }
}
