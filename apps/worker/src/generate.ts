/**
 * Обработчик задачи генерации: статья → `runPipeline` → версия + статусы + кредит.
 *
 * Порядок такой, а не «сначала пайплайн, потом всё остальное», по трем причинам:
 *
 * 1. Терминальный статус проверяется до единого обращения к модели: перечитать
 *    опубликованную статью означало бы списать деньги за то, чего не просили.
 * 2. Журнал (`step_runs`, `llm_calls`) пишется на каждом шаге, а не в конце:
 *    процесс убивают посреди прогона, а по журналу видно, где он встал.
 * 3. Статус и кредит — конечная операция: успех это `review` (или `published`
 *    в autopilot) с новой версией, провал последней попытки — `failed` и возврат
 *    кредита (раздел 9 дизайна).
 *
 * Ни провайдеры, ни база здесь не создаются: всё приходит через `ports`,
 * поэтому оркестацию можно прогнать в тесте с заглушками — без БД, сети и ключей.
 *
 * Одно исключение из «возвращаем результат, а не бросаем» — статья, которой в
 * базе нет (см. `skipOrRetryNotFound`): пока у задачи есть попытки, это бросок,
 * чтобы BullMQ повторил прогон, а не чтобы статья тихо осталась в `generating`.
 *
 * О деньгах здесь три решения. Каждому вызову модели считается клиентская цена
 * (`cost_usd` + наценка) и пишется в `llm_calls.client_cost_usd` — независимо от
 * того, включён ли бюджетный режим. Второе: `freeOnly` из задачи («денежный
 * бюджет исчерпан») уходит и в `buildDeps` (бесплатные модели вместо платных),
 * и в `modelLabel` (подпись шага для журнала). И третье: строку журнала подписывает
 * модель из ответа провайдера (`usage.model`), а `modelLabel` — только запасной
 * вариант, когда ответа модели нет. Иначе прогон, уехавший с платной запасной
 * модели, записывался бы под бесплатной запрошенной и обнулял клиентскую цену.
 */

import {
  DEFAULT_BLOG_BASE_PATH,
  type PipelineArtifacts,
  type PipelineContext,
  type PipelineDeps,
  type PipelineHooks,
  type PipelineRunResult,
  type RunPipelineOptions,
  type StepName,
} from '@seoart/agents';
import {
  AppError,
  DEFAULT_CLIENT_MARKUP_PERCENT,
  clientCostForModelUsd,
  isFreeModel,
} from '@seoart/shared';
import {
  isFinalAttempt,
  isTerminalStatus,
  parseArticleStatus,
  statusAfterGeneration,
  type ArticleStatus,
  type ProjectMode,
} from './article-status';
import type { DepsOptions } from './deps';
import { describeError } from './errors';
import { articlePath } from './slug';
import type { GenerationRepository, VersionInsert } from './repository';

/**
 * Шов вместо прямого `runPipeline`: тест и отладочный прогон подставляют свою
 * реализацию, продакционный код получает настоящую из `@seoart/agents`.
 */
export type RunPipelineFn = (
  context: PipelineContext,
  deps: PipelineDeps,
  hooks?: PipelineHooks,
  options?: RunPipelineOptions,
) => Promise<PipelineRunResult>;

/** Данные задачи, урезанные до того, что нужно обработчику. */
export interface ArticleGenerateInput {
  readonly articleId: string;
  /** Проверка «задача про этот проект»: несовпадение — задача чужая, не трогаем. */
  readonly projectId?: string;
  /** Номер попытки, начиная с 1. */
  readonly attempt?: number;
  /** Сколько попыток всего. Не задан — текущая попытка считается последней. */
  readonly maxAttempts?: number;
  /**
   * Писать только бесплатными моделями: денежный бюджет тарифа исчерпан, и
   * планировщик решил мягким режимом (`budget_policy = 'free'`).
   */
  readonly freeOnly?: boolean;
}

/** Зависимости обработчика. Всё подменяемо — иначе тест потребует базу и ключи. */
export interface ArticleGeneratePorts {
  readonly repo: GenerationRepository;
  /**
   * Провайдеры пайплайна под язык проекта и режим (`freeOnly`): бесплатные
   * модели вместо платных, когда бюджет исчерпан.
   */
  readonly buildDeps: (language: string, options: DepsOptions) => PipelineDeps;
  /**
   * Подпись модели шага для `llm_calls`, когда провайдер не назвал её в учёте:
   * та, что реально запрошена в этом режиме (`freeOnly`). Модель из ответа
   * провайдера (`usage.model`) важнее этой подписи.
   */
  readonly modelLabel: (step: StepName, options: DepsOptions) => string;
  /**
   * Наценка к реальной стоимости, процентов сверху (`CLIENT_MARKUP_PERCENT`).
   * Пишется в каждую строку `llm_calls`, чтобы история не переписывалась при
   * смене настройки. По умолчанию — `DEFAULT_CLIENT_MARKUP_PERCENT`.
   */
  readonly markupPercent?: number;
  readonly runPipeline?: RunPipelineFn;
  readonly now?: () => Date;
  readonly log?: (message: string) => void;
  readonly errorLog?: (message: string) => void;
  /** Сколько связанных статей подставлять шагу `internal-links`. */
  readonly relatedArticlesLimit?: number;
  /** Каталог блога на сайте клиента: по нему считается `articlePath`. */
  readonly blogBasePath?: string;
}

/** Чем закончился прогон. Отдельный тип, чтобы обработчик очереди не угадывал. */
export type ArticleGenerateOutcome =
  | {
      readonly status: 'skipped';
      readonly articleId: string;
      readonly reason: 'not_found' | 'project_mismatch' | 'unknown_status' | 'already_generated';
      readonly articleStatus?: string;
    }
  | {
      readonly status: 'retrying';
      readonly articleId: string;
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly error: string;
    }
  | {
      readonly status: 'failed';
      readonly articleId: string;
      readonly error: string;
      readonly refunded: boolean;
    }
  | {
      readonly status: 'generated';
      readonly articleId: string;
      readonly version: number;
      readonly articleStatus: ArticleStatus;
      readonly costUsd: number;
      readonly durationMs: number;
    };

/** Сколько чужих статей подставить шагу внутренних ссылок. */
const RELATED_ARTICLES_LIMIT = 8;

/** Режим проекта: всё, что не `autopilot`, ведём как `review` (безопаснее). */
function toMode(raw: string): ProjectMode {
  return raw === 'autopilot' ? 'autopilot' : 'review';
}

/**
 * Содержимое версии из артефактов пайплайна.
 *
 * Markdown берём у `internal-links` — это финальный текст со ссылками;
 * `html`, метатеги и время чтения — у `meta`. `outline` кладём как есть:
 * он нужен редактору в UI и ответу API.
 */
export function versionContent(
  articleId: string,
  artifacts: PipelineArtifacts,
): Omit<VersionInsert, 'articleId'> {
  const meta = artifacts.meta;
  if (meta === undefined) {
    throw new AppError('internal_error', 'Пайплайн завершился без артефакта meta', {
      details: { articleId, reason: 'missing_meta' },
    });
  }
  const links = artifacts['internal-links'];
  const markdown = links?.markdown ?? artifacts['fact-check']?.markdown;
  if (markdown === undefined) {
    throw new AppError('internal_error', 'Пайплайн завершился без текста статьи', {
      details: { articleId, reason: 'missing_markdown' },
    });
  }
  return {
    markdown,
    html: meta.html,
    outline: artifacts.outline ?? null,
    metaTitle: meta.metaTitle,
    metaDescription: meta.metaDescription,
    metaKeywords: meta.metaKeywords.join(', '),
    readingTime: meta.readingTimeMin,
  };
}

/**
 * «Статьи нет» — повторить задачу или сдаться.
 *
 * Раньше эта ветка срабатывала на ровном месте из-за гонки: задачу ставили
 * внутри транзакции создания статьи, и воркер успевал стартнуть до коммита.
 * Теперь постановка идёт после коммита, поэтому не найденная строка — это
 * либо отставание чтения (реплика/пул соединений), либо статью действительно
 * удалили.
 *
 * Пока попытки есть, бросаем `AppError` с кодом `not_found`: обработчик
 * очереди (`createArticleGenerateProcessor`) не ловит исключения, и BullMQ
 * повторяет задачу с паузой из `RETRY_DELAYS_MS` (30 с → 2 мин). Молчаливый
 * `skipped` на первой же попытке означал бы «генерация не началась, и никто
 * не вернётся».
 *
 * На последней попытке — штатный `skipped`, как было: удалённую статью или
 * задачу из другой базы повторять бессмысленно, а исключение оставило бы
 * задачу в `failed` там, где ничего не сломалось.
 */
async function skipOrRetryNotFound(
  articleId: string,
  attempt: number,
  maxAttempts: number,
  ports: ArticleGeneratePorts,
): Promise<ArticleGenerateOutcome> {
  const errorLog = ports.errorLog ?? ((message: string): void => console.error(message));

  if (!isFinalAttempt(attempt, maxAttempts)) {
    errorLog(
      `generate ${articleId}: статьи нет, попытка ${attempt}/${maxAttempts} — повторяю задачу, ` +
        'вдруг чтение отстало от записи',
    );
    throw new AppError('not_found', `Статья ${articleId} не найдена — нужна повторная попытка`, {
      details: { articleId, attempt, maxAttempts, reason: 'not_found' },
    });
  }

  errorLog(
    `generate ${articleId}: статьи нет и попытки кончились (удалена или задача из другой базы) ` +
      '— пропускаю',
  );
  return { status: 'skipped', articleId, reason: 'not_found' };
}

/**
 * Одна генерация статьи. Возвращает результат, а не бросает исключение, кроме
 * случая «попыток ещё есть»: тогда исключение нужно, чтобы BullMQ повторил
 * задачу с паузой (см. `createArticleGenerateWorker`).
 */
export async function processArticleGenerate(
  input: ArticleGenerateInput,
  ports: ArticleGeneratePorts,
): Promise<ArticleGenerateOutcome> {
  const articleId = input.articleId;
  const now = ports.now ?? ((): Date => new Date());
  const log = ports.log ?? ((message: string): void => console.log(message));
  const errorLog =
    ports.errorLog ?? ((message: string): void => console.error(message));
  const run = ports.runPipeline;
  if (run === undefined) {
    throw new AppError('internal_error', 'Не задан runPipeline', {
      details: { articleId, reason: 'missing_runner' },
    });
  }

  const attempt = Number.isFinite(input.attempt ?? NaN)
    ? Math.max(1, Math.trunc(input.attempt ?? 1))
    : 1;
  // По умолчанию считаем попытку последней: вызывающий код, который не передаёт
  // `maxAttempts`, повторять задачу не собирается, и кредит надо возвращать сразу.
  const maxAttempts = Number.isFinite(input.maxAttempts ?? NaN)
    ? Math.max(attempt, Math.trunc(input.maxAttempts ?? attempt))
    : attempt;

  // Режим выбора моделей и наценка известны до первого обращения к модели:
  // ими помечаются и строки `llm_calls`, и провайдеры пайплайна.
  const depsOptions: DepsOptions = { freeOnly: input.freeOnly === true };
  const freeOnly = depsOptions.freeOnly === true;
  const markupPercent = ports.markupPercent ?? DEFAULT_CLIENT_MARKUP_PERCENT;

  const article = await ports.repo.loadArticle(articleId);
  if (article === null) {
    return await skipOrRetryNotFound(articleId, attempt, maxAttempts, ports);
  }
  if (input.projectId !== undefined && input.projectId !== article.projectId) {
    errorLog(
      `generate ${articleId}: проект задачи ${input.projectId} не совпадает с проектом статьи ` +
        `${article.projectId} — пропускаю`,
    );
    return { status: 'skipped', articleId, reason: 'project_mismatch' };
  }

  const status = parseArticleStatus(article.status);
  if (status === undefined) {
    errorLog(`generate ${articleId}: незнакомый статус «${article.status}» — не трогаю`);
    return { status: 'skipped', articleId, reason: 'unknown_status', articleStatus: article.status };
  }
  if (isTerminalStatus(status)) {
    log(`generate ${articleId}: статус ${status} — содержимое готово, перегенерация не нужна`);
    return { status: 'skipped', articleId, reason: 'already_generated', articleStatus: status };
  }

  await ports.repo.markGenerating(articleId);

  const relatedArticles = await ports.repo.loadRelatedArticles(
    article.projectId,
    articleId,
    ports.relatedArticlesLimit ?? RELATED_ARTICLES_LIMIT,
  );
  const blogBasePath = ports.blogBasePath ?? DEFAULT_BLOG_BASE_PATH;

  const context: PipelineContext = {
    projectId: article.projectId,
    projectName: article.projectName,
    siteUrl: article.siteUrl,
    language: article.language,
    idea: {
      title: article.ideaTitle ?? article.title,
      ...(article.angle === null ? {} : { angle: article.angle }),
      ...(article.keyword === null ? {} : { keyword: article.keyword }),
    },
    articlePath: articlePath(article.slug, blogBasePath),
    blogBasePath,
    relatedArticles,
  };

  const hooks: PipelineHooks = {
    onStepStart: async (event) => {
      const startedAt = new Date(event.startedAt);
      await ports.repo.startStepRun({
        articleId,
        step: event.step,
        attempt,
        startedAt: Number.isNaN(startedAt.getTime()) ? now() : startedAt,
      });
    },
    onStepFinish: async (event) => {
      await ports.repo.finishStepRun({
        articleId,
        step: event.step,
        attempt,
        status: event.status,
        error: event.error === undefined ? null : describeError(event.error),
        finishedAt: now(),
      });
      if (event.usage.length === 0) {
        return;
      }
      // Подпись шага — запасной вариант: у части источников учёта модели нет.
      const stepModel = ports.modelLabel(event.step, depsOptions);
      await ports.repo.insertLlmCalls(
        event.usage.map((usage) => {
          // Модель из ответа провайдера важнее запрошенной: при fallback на
          // запасную модель строка должна остаться под реально ответившей,
          // иначе `:free`-id обнулит цену за платный ответ.
          const model = usage.model ?? stepModel;
          return {
            accountId: article.accountId,
            projectId: article.projectId,
            articleId,
            step: event.step,
            model,
            usage,
            clientCostUsd: clientCostForModelUsd(model, usage.costUsd, markupPercent),
            markupPercent: isFreeModel(model) ? 0 : markupPercent,
          };
        }),
      );
    },
  };

  try {
    const result = await run(context, ports.buildDeps(article.language, depsOptions), hooks);
    const saved = await ports.repo.insertVersion({
      articleId,
      ...versionContent(articleId, result.artifacts),
    });

    const nextStatus = statusAfterGeneration(toMode(article.mode));
    const publishedAt = nextStatus === 'published' ? now() : null;
    await ports.repo.finalizeArticle({
      articleId,
      versionId: saved.id,
      status: nextStatus,
      coverPath: result.artifacts['cover-image']?.url ?? null,
      publishedAt,
    });

    log(
      `generate ${articleId}: версия ${saved.version}, статус ${nextStatus}, ` +
        `шаги [${result.executed.join(', ')}], стоимость $${result.costUsd.toFixed(4)}` +
        `${freeOnly ? ' (бесплатные модели: бюджет тарифа исчерпан)' : ''}`,
    );
    return {
      status: 'generated',
      articleId,
      version: saved.version,
      articleStatus: nextStatus,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
    };
  } catch (error: unknown) {
    const message = describeError(error);

    if (!isFinalAttempt(attempt, maxAttempts)) {
      errorLog(
        `generate ${articleId}: попытка ${attempt}/${maxAttempts} не удалась (${message}) — повтор`,
      );
      return { status: 'retrying', articleId, attempt, maxAttempts, error: message };
    }

    await ports.repo.markFailed(articleId, message);
    const refunded = await ports.repo.refundCredit({
      articleId,
      accountId: article.accountId,
    });
    errorLog(
      `generate ${articleId}: провал после ${maxAttempts} попыт(ок/и) (${message}), ` +
        `кредит ${refunded ? 'возвращен' : 'не возвращен (списания не было)'}`,
    );
    return { status: 'failed', articleId, error: message, refunded };
  }
}
