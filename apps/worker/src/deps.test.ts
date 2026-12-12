/**
 * Тесты сборки провайдеров: какие id моделей уходят провайдеру в обычном
 * режиме и в режиме «бюджет исчерпан».
 *
 * Сети здесь нет намеренно: `createOpenRouterProvider` читает окружение лениво
 * и обращается к нему только при первом запросе, поэтому собрать зависимости и
 * рассмотреть выбор моделей можно без ключей и без сети.
 */

import { describe, expect, it } from 'vitest';
import type { StepName } from '@seoart/agents';
import { parseEnv, type Env, type EnvSource } from '@seoart/shared';

import { buildPipelineDeps, fallbackModelChain, llmModelChoice, llmModelLabel } from './deps';

/** Минимальное корректное окружение + модели, отличные от дефолтов схемы. */
function envWith(source: EnvSource = {}): Env {
  return parseEnv({
    DATABASE_URL: 'postgres://seobot:seobot@postgres:5432/seobot',
    REDIS_URL: 'redis://redis:6379',
    SMTP_HOST: 'mailpit',
    MAIL_FROM: 'no-reply@example.com',
    APP_URL: 'http://localhost:3000',
    SESSION_SECRET: 'x'.repeat(32),
    OPENROUTER_MODEL_STRONG: 'paid/strong-model',
    OPENROUTER_MODEL_FAST: 'paid/fast-model',
    FREE_MODEL_STRONG: 'free/strong:free',
    FREE_MODEL_FAST: 'free/fast:free',
    ...source,
  });
}

describe('llmModelChoice: выбор моделей прогоном', () => {
  it('обычный режим — платные модели из окружения', () => {
    expect(llmModelChoice(envWith())).toMatchObject({
      strongModel: 'paid/strong-model',
      fastModel: 'paid/fast-model',
    });
  });

  it('обычный режим: цепочка = основная + 2 бесплатные + платный запасной', () => {
    // Это же правило в провайдере ограничено `MAX_MODEL_ATTEMPTS = 4`: список
    // запасных должен умещаться в четыре вызова, а не обрезаться на середине.
    expect(llmModelChoice(envWith()).fallbackModels).toEqual([
      'recursive/flint-v1.0:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'deepseek/deepseek-v4.1-flash-1017',
    ]);
  });

  it('freeOnly — обе модели бесплатные, из FREE_MODEL_*', () => {
    expect(llmModelChoice(envWith(), { freeOnly: true })).toMatchObject({
      strongModel: 'free/strong:free',
      fastModel: 'free/fast:free',
    });
  });

  it('freeOnly: вторая бесплатная модель пробуется, платная отрезана', () => {
    expect(llmModelChoice(envWith(), { freeOnly: true }).fallbackModels).toEqual([
      'recursive/flint-v1.0:free',
      'nvidia/nemotron-3.5-super-vl:free',
    ]);
  });

  it('freeOnly=false — тот же обычный режим, что и без опции', () => {
    expect(llmModelChoice(envWith(), { freeOnly: false })).toEqual(llmModelChoice(envWith()));
  });

  it('незадавать платные модели не ломает сборка: ключей просто нет, запасные — на месте', () => {
    const env = envWith({ OPENROUTER_MODEL_STRONG: '', OPENROUTER_MODEL_FAST: '' });
    expect(llmModelChoice(env)).toEqual({
      fallbackModels: [
        'recursive/flint-v1.0:free',
        'nvidia/nemotron-3.5-super-vl:free',
        'deepseek/deepseek-v4.1-flash-1017',
      ],
    });
  });
});

describe('fallbackModelChain: из чего состоит цепочка запасных', () => {
  it('обычный режим: бесплатные из окружения, платный запасной в конце', () => {
    const env = envWith({
      OPENROUTER_MODEL_FALLBACKS: 'a/one:free,b/two:free',
      OPENROUTER_PAID_FALLBACK: 'paid/three',
    });

    expect(fallbackModelChain(env)).toEqual(['a/one:free', 'b/two:free', 'paid/three']);
  });

  it('freeOnly: только :free, платный запасной не попадает даже по имени из env', () => {
    const env = envWith({
      // Оператор мог добавить платную модель в общий список — в режиме
      // исчерпанного бюджета она всё равно не должна зваться.
      OPENROUTER_MODEL_FALLBACKS: 'a/one:free,paid/two,c/three:free',
      OPENROUTER_PAID_FALLBACK: 'paid/three',
    });

    expect(fallbackModelChain(env, { freeOnly: true })).toEqual(['a/one:free', 'c/three:free']);
  });

  it('пустой id платного запасного не добавляет в цепочку пустую модель', () => {
    // Пустая строка в `.env` означает «не задано» и даёт default схемы, поэтому
    // пустой id собираем вручную: проверка на случай обрезанного значения.
    const env: Env = {
      ...envWith({ OPENROUTER_MODEL_FALLBACKS: ' , ' }),
      OPENROUTER_PAID_FALLBACK: '',
    };

    expect(fallbackModelChain(env)).toEqual([]);
    expect(fallbackModelChain(env, { freeOnly: true })).toEqual([]);
  });

  it('дублей нет: платный запасной уже в списке — второй раз его не зовём', () => {
    const env = envWith({
      OPENROUTER_MODEL_FALLBACKS: 'a/one:free,shared/paid',
      OPENROUTER_PAID_FALLBACK: 'shared/paid',
    });

    expect(fallbackModelChain(env)).toEqual(['a/one:free', 'shared/paid']);
  });

  it('повторы внутри списка схлопываются, порядок сохраняется', () => {
    const env = envWith({
      OPENROUTER_MODEL_FALLBACKS: 'a/one:free, a/one:free ,b/two:free',
      OPENROUTER_PAID_FALLBACK: 'paid/three',
    });

    expect(fallbackModelChain(env)).toEqual(['a/one:free', 'b/two:free', 'paid/three']);
  });

  it('цепочка обычного режима всегда на один шаг длиннее бесплатной', () => {
    const env = envWith();

    const normal = fallbackModelChain(env);
    const freeOnly = fallbackModelChain(env, { freeOnly: true });

    expect(normal).toEqual([...freeOnly, env.OPENROUTER_PAID_FALLBACK]);
    expect(normal.length - freeOnly.length).toBe(1);
  });
});

describe('llmModelLabel: подпись модели в llm_calls', () => {
  const strongStep: StepName = 'write';
  const fastStep: StepName = 'meta';

  it('обычный режим: шаг получает модель своего алиаса', () => {
    expect(llmModelLabel(strongStep, envWith())).toBe('paid/strong-model');
    expect(llmModelLabel(fastStep, envWith())).toBe('paid/fast-model');
  });

  it('freeOnly: в журнал идёт бесплатная модель, а не платная', () => {
    expect(llmModelLabel(strongStep, envWith(), { freeOnly: true })).toBe('free/strong:free');
    expect(llmModelLabel(fastStep, envWith(), { freeOnly: true })).toBe('free/fast:free');
  });

  it('алиас не настроен — в журнал попадает сам алиас, а не пустая строка', () => {
    const env = envWith({ OPENROUTER_MODEL_STRONG: '', OPENROUTER_MODEL_FAST: '' });
    expect(llmModelLabel(strongStep, env)).toBe('strong');
    expect(llmModelLabel(fastStep, env)).toBe('fast');
  });
});

describe('buildPipelineDeps: сборка провайдеров', () => {
  it('обычный режим: llm, serp, suggest и storage на месте, обложек нет', () => {
    const deps = buildPipelineDeps('ru', envWith());

    expect(Object.keys(deps).sort()).toEqual(['llm', 'serp', 'storage', 'suggest']);
  });

  it('freeOnly не меняет набор провайдеров — только модели внутри llm', () => {
    const deps = buildPipelineDeps('ru', envWith(), { freeOnly: true });

    expect(Object.keys(deps).sort()).toEqual(['llm', 'serp', 'storage', 'suggest']);
  });

  it('обложки подключаются только при открытом ключе OpenAI', () => {
    const withoutKey = buildPipelineDeps('en', envWith());
    const withKey = buildPipelineDeps('en', envWith({ OPENAI_API_KEY: 'sk-test' }));

    expect(withoutKey).not.toHaveProperty('images');
    expect(withKey).toHaveProperty('images');
  });
});
