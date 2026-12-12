/**
 * Оркестратор генерации: `runPipeline(ctx, deps, hooks)`.
 *
 * Что он делает:
 * 1. собирает план шагов (`PIPELINE_STEPS` по умолчанию) и проверяет, что для
 *    каждого запускаемого шага есть обязательный предшественник — в плане или
 *    среди готовых артефактов;
 * 2. прогоняет шаги строго по одному, передавая артефакт предыдущего шага
 *    следующему, и проверяет каждый выход по схеме шага;
 * 3. сообщает воркеру о начале и конце шага вместе со стоимостью (`usage`) —
 *    тот пишет `step_runs` и `llm_calls`; сам оркестратор в базу не пишет;
 * 4. следит за отменой (`AbortSignal`) и не даёт шагам стартовать после отмены.
 *
 * Перезапуск одного шага: передайте в `options.artifacts` то, что уже получено
 * раньше, и в `options.steps` — что нужно сделать. Остальные шаги будут взяты
 * из артефактов и повторно не вызовут ни модель, ни сеть; в результате их видно
 * в поле `reused`.
 */

import { AppError, toAppError } from '@seoart/shared';
import type { LlmUsage } from '../llm';
import {
  coverArtifactSchema,
  crawlArtifactSchema,
  factCheckArtifactSchema,
  internalLinksArtifactSchema,
  metaArtifactSchema,
  outlineArtifactSchema,
  pipelineArtifactsSchema,
  researchArtifactSchema,
  writeArtifactSchema,
  type CrawlArtifact,
  type CrawledPage,
  type FactCheckArtifact,
  type InternalLinksArtifact,
  type MetaArtifact,
  type OutlineArtifact,
  type PipelineArtifacts,
  type ResearchArtifact,
  type WriteArtifact,
} from './artifacts';
import { headlineOf } from './text';
import type { Schema } from './schema';
import {
  DEFAULT_BLOG_BASE_PATH,
  abortError,
  resolvePlan,
  resolveWordsTarget,
  type PipelineContext,
  type PipelineDeps,
  type PipelineHooks,
  type StepName,
  type StepResult,
} from './types';
import { crawlStep } from './steps/crawl';
import { researchStep } from './steps/research';
import { outlineStep } from './steps/outline';
import { writeStep } from './steps/write';
import { factCheckStep } from './steps/factCheck';
import { internalLinksStep } from './steps/internalLinks';
import { coverImageStep } from './steps/coverImage';
import { metaStep } from './steps/meta';

export interface RunPipelineOptions {
  /** Какие шаги запускать; по умолчанию все восемь по порядку. */
  readonly steps?: readonly StepName[];
  /** Готовые артефакты: шаг с ними не выполняется, а берётся откуда есть. */
  readonly artifacts?: Partial<PipelineArtifacts>;
  readonly signal?: AbortSignal;
  /** Сколько страниц сайта скачать на шаге `crawl`. */
  readonly maxPages?: number;
  readonly maxInternalLinks?: number;
  /**
   * Пропускать ли шаг `cover-image`, если не заданы провайдер картинок или
   * хранилище (по умолчанию `true`: обложка не должна ломать генерацию).
   */
  readonly skipMissingProviders?: boolean;
}

export interface PipelineRunResult {
  readonly artifacts: PipelineArtifacts;
  /** Шаги, которые действительно выполнились, в порядке выполнения. */
  readonly executed: readonly StepName[];
  /** Шаги, взятые из готовых артефактов. */
  readonly reused: readonly StepName[];
  /** Шаги, которые не запускались. */
  readonly skipped: readonly StepName[];
  /** Суммарный учёт всех обращений к модели за прогон. */
  readonly usage: readonly LlmUsage[];
  readonly costUsd: number;
  readonly durationMs: number;
}

function requireArtifact<A>(step: StepName, artifact: A | undefined): A {
  if (artifact === undefined) {
    throw new AppError('internal_error', `Нет артефакта шага «${step}»`, {
      details: { step, reason: 'missing_artifact' },
    });
  }
  return artifact;
}

function emptyResearch(context: PipelineContext): ResearchArtifact {
  return {
    query: context.idea.keyword ?? context.idea.title,
    sources: [],
    questions: [],
  };
}

/** Имя статьи для файла обложки: последний сегмент пути или slug из заголовка. */
function articleSlugOf(context: PipelineContext): string | undefined {
  const path = context.articlePath?.trim();
  if (path === undefined || path === '') {
    return undefined;
  }
  const segments = path.split('/').filter((segment) => segment !== '');
  return segments[segments.length - 1];
}

export async function runPipeline(
  context: PipelineContext,
  deps: PipelineDeps,
  hooks: PipelineHooks = {},
  options: RunPipelineOptions = {},
): Promise<PipelineRunResult> {
  const signal = options.signal ?? context.signal;
  const clock = deps.now ?? ((): Date => new Date());
  const artifacts: PipelineArtifacts = pipelineArtifactsSchema.parse(options.artifacts ?? {});
  const plan = resolvePlan(options.steps, artifacts as Record<string, unknown>);
  const inPlan = new Set<StepName>(plan);

  const executed: StepName[] = [];
  const reused: StepName[] = [];
  const skipped: StepName[] = [];
  const usage: LlmUsage[] = [];
  const startedAtMs = clock().getTime();

  /**
   * Один шаг: готовый артефакт проверяется схемой выхода (он пришёл извне),
   * результат шага — той же схемой перед тем, как уйти дальше и в `artifacts`.
   * Так «артефакт провалидирован перед передачей» не зависит от добросовестности
   * конкретной функции шага.
   */
  async function stage<A>(
    step: StepName,
    prepared: A | undefined,
    output: Schema<A>,
    run: () => Promise<StepResult<A>>,
    put: (artifact: A) => void,
  ): Promise<A | undefined> {
    if (prepared !== undefined) {
      const fromOutside = output.validate(prepared, step);
      reused.push(step);
      return fromOutside;
    }
    if (!inPlan.has(step)) {
      skipped.push(step);
      return undefined;
    }
    if (signal?.aborted === true) {
      throw abortError(step);
    }

    const startedAt = clock().getTime();
    await hooks.onStepStart?.({ step, startedAt: new Date(startedAt).toISOString() });
    try {
      const result = await run();
      const artifact = output.validate(result.artifact, step);
      put(artifact);
      executed.push(step);
      usage.push(...result.usage);
      await hooks.onStepFinish?.({
        step,
        status: 'succeeded',
        durationMs: Math.max(0, clock().getTime() - startedAt),
        usage: result.usage,
      });
      return artifact;
    } catch (error) {
      const appError = toAppError(error);
      await hooks.onStepFinish?.({
        step,
        status: 'failed',
        durationMs: Math.max(0, clock().getTime() - startedAt),
        usage: [],
        error: appError,
      });
      throw appError;
    }
  }

  const wordsTarget = resolveWordsTarget(context);

  const crawl = await stage<CrawlArtifact>(
    'crawl',
    artifacts.crawl,
    crawlArtifactSchema,
    () =>
      crawlStep.run(
        {
          siteUrl: context.siteUrl,
          projectName: context.projectName,
          language: context.language,
          ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
          ...(signal === undefined ? {} : { signal }),
        },
        deps,
      ),
    (artifact) => {
      artifacts.crawl = artifact;
    },
  );

  const research = await stage<ResearchArtifact>(
    'research',
    artifacts.research,
    researchArtifactSchema,
    () =>
      researchStep.run(
        {
          ...(context.idea.keyword === undefined ? {} : { keyword: context.idea.keyword }),
          ideaTitle: context.idea.title,
          ...(context.idea.angle === undefined ? {} : { angle: context.idea.angle }),
          language: context.language,
          siteHost: hostOf(context.siteUrl),
          // Второй слой источников: если выдача молчит, research соберёт их из
          // уже скачанных страниц сайта.
          pages: crawl?.pages ?? [],
          ...(signal === undefined ? {} : { signal }),
        },
        deps,
      ),
    (artifact) => {
      artifacts.research = artifact;
    },
  );

  const sources = research?.sources ?? [];
  const outline = await stage<OutlineArtifact>(
    'outline',
    artifacts.outline,
    outlineArtifactSchema,
    () =>
      outlineStep.run(
        {
          language: context.language,
          ideaTitle: context.idea.title,
          ...(context.idea.angle === undefined ? {} : { angle: context.idea.angle }),
          ...(context.idea.keyword === undefined ? {} : { keyword: context.idea.keyword }),
          brandSummary: crawl?.brandSummary ?? context.projectName,
          questions: research?.questions ?? [],
          sources,
          wordsTarget,
          ...(signal === undefined ? {} : { signal }),
        },
        deps,
      ),
    (artifact) => {
      artifacts.outline = artifact;
    },
  );

  const write = await stage<WriteArtifact>(
    'write',
    artifacts.write,
    writeArtifactSchema,
    () =>
      writeStep.run(
        {
          language: context.language,
          outline: requireArtifact<OutlineArtifact>('outline', outline),
          research: research ?? emptyResearch(context),
          brandSummary: crawl?.brandSummary ?? context.projectName,
          ...(signal === undefined ? {} : { signal }),
        },
        deps,
      ),
    (artifact) => {
      artifacts.write = artifact;
    },
  );

  const factCheck = await stage<FactCheckArtifact>(
    'fact-check',
    artifacts['fact-check'],
    factCheckArtifactSchema,
    () =>
      factCheckStep.run(
        {
          language: context.language,
          markdown: requireArtifact<WriteArtifact>('write', write).markdown,
          sources,
          ...(signal === undefined ? {} : { signal }),
        },
        deps,
      ),
    (artifact) => {
      artifacts['fact-check'] = artifact;
    },
  );

  const internalLinks = await stage<InternalLinksArtifact>(
    'internal-links',
    artifacts['internal-links'],
    internalLinksArtifactSchema,
    () =>
      internalLinksStep.run(
        {
          language: context.language,
          markdown: requireArtifact<FactCheckArtifact>('fact-check', factCheck).markdown,
          pages: crawl?.pages ?? ([] as CrawledPage[]),
          citations: requireArtifact<FactCheckArtifact>('fact-check', factCheck).citations,
          sources,
          siteUrl: context.siteUrl,
          blogBasePath: context.blogBasePath ?? DEFAULT_BLOG_BASE_PATH,
          ...(context.articlePath === undefined ? {} : { selfPath: context.articlePath }),
          ...(context.relatedArticles === undefined
            ? {}
            : { relatedArticles: context.relatedArticles }),
          ...(options.maxInternalLinks === undefined
            ? {}
            : { maxInternalLinks: options.maxInternalLinks }),
        },
        deps,
      ),
    (artifact) => {
      artifacts['internal-links'] = artifact;
    },
  );

  const coverReady = deps.images !== undefined && deps.storage !== undefined;
  const coverPrepared = artifacts['cover-image'];
  const coverSlug = articleSlugOf(context);
  if (
    coverPrepared === undefined &&
    !coverReady &&
    options.skipMissingProviders !== false &&
    inPlan.has('cover-image')
  ) {
    skipped.push('cover-image');
  } else {
    await stage(
      'cover-image',
      coverPrepared,
      coverArtifactSchema,
      () =>
        coverImageStep.run(
          {
            headline:
              outline?.title ??
              headlineOf(artifacts['internal-links']?.markdown ?? '') ??
              context.idea.title,
            language: context.language,
            projectId: context.projectId,
            ...(coverSlug === undefined ? {} : { articleSlug: coverSlug }),
            ...(signal === undefined ? {} : { signal }),
          },
          deps,
        ),
      (artifact) => {
        artifacts['cover-image'] = artifact;
      },
    );
  }

  await stage<MetaArtifact>(
    'meta',
    artifacts.meta,
    metaArtifactSchema,
    () =>
      metaStep.run(
        {
          language: context.language,
          markdown: requireArtifact<InternalLinksArtifact>('internal-links', internalLinks).markdown,
          headlineHint: outline?.title ?? context.idea.title,
          ...(context.idea.keyword === undefined ? {} : { keyword: context.idea.keyword }),
          brandName: context.projectName,
          ...(signal === undefined ? {} : { signal }),
        },
        deps,
      ),
    (artifact) => {
      artifacts.meta = artifact;
    },
  );

  return {
    artifacts,
    executed,
    reused,
    skipped,
    usage,
    costUsd: usage.reduce((sum, item) => sum + item.costUsd, 0),
    durationMs: Math.max(0, clock().getTime() - startedAtMs),
  };
}

/** Хост сайта: нужен research'у, чтобы выбросить собственные страницы из выдачи. */
function hostOf(siteUrl: string): string | undefined {
  try {
    return new URL(siteUrl).hostname;
  } catch {
    return undefined;
  }
}
