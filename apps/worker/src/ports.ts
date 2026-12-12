/**
 * Сборка воркера: база, репозиторий, провайдеры — в один объект.
 *
 * Нужен ровно в двух местах: `src/index.ts` (процесс воркера) и
 * `src/scheduler.ts` (процесс планировщика). Оба поднимают своё подключение
 * (`@seoart/db` держит пул на процесс), дальше работают с `repo` и не знают,
 * откуда взялись ключи и URL.
 */

import { runPipeline, type StepName } from '@seoart/agents';
import { getDb, type Db } from '@seoart/db';
import { getEnv, type Env } from '@seoart/shared';
import { buildPipelineDeps, llmModelLabel, type DepsOptions } from './deps';
import type { ArticleGeneratePorts } from './generate';
import type { IdeationJobPorts } from './ideation-job';
import { createRepository, type Repository } from './repository';

/** Готовые к работе зависимости процесса. */
export interface WorkerRuntime {
  readonly env: Env;
  readonly db: Db;
  readonly repo: Repository;
  readonly generatePorts: ArticleGeneratePorts;
  /**
   * Онбординг идей для планировщика: те же провайдеры, что у генерации, и тот
   * же репозиторий — генерация идей ничего не списывает и статей не создаёт.
   */
  readonly ideationPorts: IdeationJobPorts;
}

/**
 * Собрать зависимости одного процесса: база, репозиторий, провайдеры.
 *
 * `env` и `db` — параметры, а не внутренние вызовы: прогон с подставным
 * подключением (например, в разовом скрипте проверки) не должен лезть в
 * `process.env` и в пул синглтона.
 */
export function createRuntime(env: Env = getEnv(), db: Db = getDb()): WorkerRuntime {
  const repo = createRepository(db);
  const generatePorts: ArticleGeneratePorts = {
    repo,
    buildDeps: (language: string, options: DepsOptions) =>
      buildPipelineDeps(language, env, options),
    modelLabel: (step: StepName, options: DepsOptions) => llmModelLabel(step, env, options),
    markupPercent: env.CLIENT_MARKUP_PERCENT,
    runPipeline,
  };
  const ideationPorts: IdeationJobPorts = {
    repo,
    buildDeps: (language: string, options: DepsOptions) =>
      buildPipelineDeps(language, env, options),
  };
  return { env, db, repo, generatePorts, ideationPorts };
}
