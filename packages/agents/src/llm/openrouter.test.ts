import { AppError, isAppError } from '@seoart/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  buildRequestBody,
  createOpenRouterProvider,
  extractJsonObject,
  parseCompletionResponse,
  resolveModelName,
  type LlmFetch,
  type LlmFetchInit,
} from './openrouter';

/** Ответ-заглушка: статус и текст, либо сбой сети на этом шаге. */
interface StubResult {
  readonly status?: number;
  readonly body?: string;
  /** Сбой при отправке запроса: DNS, обрыв соединения, таймаут. */
  readonly error?: Error;
  /** Сбой при чтении тела: заголовки пришли, тело доехать не успело. */
  readonly bodyError?: Error;
}

/** Ошибка, как её даёт в Node `AbortSignal.timeout` — таймаут, а не отмена человеком. */
const timeoutError = (): Error =>
  Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

/** Ошибка, как её даёт отменённый fetch. */
const abortError = (): Error =>
  Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });

/**
 * Подменяемая сеть: помнит, куда и с чем сходили. Возвращает результаты по
 * порядку, последний — повторяющимся, чтобы не настраивать лишнее в каждом тесте.
 * Снятый сигнал ведёт себя как настоящий fetch: бросает AbortError.
 */
function makeFetchStub(results: StubResult[]) {
  const calls: { url: string; init: LlmFetchInit }[] = [];
  const fetchImpl: LlmFetch = async (url, init) => {
    const result = results[calls.length] ?? results[results.length - 1];
    if (result === undefined) {
      throw new Error('в заглушке закончились ответы');
    }
    calls.push({ url, init });
    if (init.signal?.aborted === true) {
      throw abortError();
    }
    if (result.error !== undefined) {
      throw result.error;
    }
    const body = result.body ?? '';
    return {
      ok: (result.status ?? 200) < 400,
      status: result.status ?? 200,
      text: async () => {
        if (result.bodyError !== undefined) {
          throw result.bodyError;
        }
        return body;
      },
    };
  };
  return { fetchImpl, calls };
}

/** Ответ модели «в пустоту»: choices есть, текста нет (пустой ответ модели). */
const emptyTextBody = (model = 'openai/gpt-5-mini'): string =>
  JSON.stringify({ model, choices: [{ index: 0, message: { role: 'assistant' } }] });

/** Ответ модели с названной роутером стоимостью. */
const pricedBody = (content: string, cost: number, model = 'openai/gpt-5-mini'): string =>
  JSON.stringify({
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 2000, completion_tokens: 800, cost },
  });

/** Ответ OpenRouter с ненулевым usage. */
const completionBody = (content: string, prompt = 1000, completion = 500): string =>
  JSON.stringify({
    id: 'gen-1',
    model: 'openai/gpt-5-mini',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: prompt, completion_tokens: completion },
  });

const baseOptions = {
  apiKey: 'sk-or-test',
  baseUrl: 'https://openrouter.ai/api/v1',
  strongModel: 'anthropic/claude-sonnet-4.5',
  fastModel: 'google/gemini-2.5-flash',
  // Запасные модели задаём явно: юнит-тесты не должны зависеть от .env.
  fallbackModels: ['fallback/one:free', 'fallback/two:free'],
};

describe('resolveModelName', () => {
  it('полный id модели отдаёт как есть', () => {
    expect(resolveModelName('meta-llama/llama-3.3-70b-instruct', {})).toBe(
      'meta-llama/llama-3.3-70b-instruct',
    );
  });

  it('без модели берёт сильную, алиас fast — дешёвую', () => {
    const choices = { strong: 'strong/model', fast: 'fast/model' };
    expect(resolveModelName(undefined, choices)).toBe('strong/model');
    expect(resolveModelName('fast', choices)).toBe('fast/model');
    expect(resolveModelName('strong', choices)).toBe('strong/model');
  });

  it('пустой alias в окружении — ошибка с именем нужной переменной', () => {
    expect(() => resolveModelName('fast', {})).toThrowError(/Модель не задана/);
    try {
      resolveModelName(undefined, {});
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      expect((error as AppError).code).toBe('validation_error');
      expect((error as AppError).details).toEqual({ requested: null, needEnv: 'OPENROUTER_MODEL_STRONG' });
    }
  });
});

describe('buildRequestBody', () => {
  it('кладёт system и prompt в сообщения, добавляет usage.include', () => {
    const body = buildRequestBody({ prompt: 'Напиши абзац', system: 'Ты редактор' }, 'test/model');

    expect(body.model).toBe('test/model');
    expect(body.messages).toEqual([
      { role: 'system', content: 'Ты редактор' },
      { role: 'user', content: 'Напиши абзац' },
    ]);
    expect(body.usage).toEqual({ include: true });
    expect(body.response_format).toBeUndefined();
  });

  it('пустую system выбрасывает, а temperature и maxTokens передаёт в snake_case', () => {
    const body = buildRequestBody(
      { prompt: 'текст', system: '   ', temperature: 0.2, maxTokens: 900 },
      'test/model',
    );

    expect(body.messages).toEqual([{ role: 'user', content: 'текст' }]);
    expect(body.temperature).toBe(0.2);
    expect(body.max_tokens).toBe(900);
  });

  it('jsonMode включает response_format — иначе модель оборачивает JSON в прозу', () => {
    expect(buildRequestBody({ prompt: 'текст' }, 'test/model', { jsonMode: true }).response_format).toEqual(
      { type: 'json_object' },
    );
  });

  it('кривые параметры не уходят в сеть', () => {
    expect(() => buildRequestBody({ prompt: '  ' }, 'test/model')).toThrowError(/пустым/);
    expect(() => buildRequestBody({ prompt: 'текст', temperature: 2.5 }, 'test/model')).toThrowError(
      /temperature/,
    );
    expect(() => buildRequestBody({ prompt: 'текст', maxTokens: 0 }, 'test/model')).toThrowError(
      /maxTokens/,
    );
  });
});

describe('parseCompletionResponse', () => {
  it('достаёт текст, модель роутера и считает стоимость по таблице', () => {
    const parsed = parseCompletionResponse(completionBody('Привет', 1_000_000, 1_000_000), {
      model: 'запрошенная/модель',
      table: { 'openai/gpt-5-mini': { prompt: 0.25, completion: 2 } },
    });

    expect(parsed.text).toBe('Привет');
    expect(parsed.model).toBe('openai/gpt-5-mini');
    expect(parsed.usage).toEqual({
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      costUsd: 2.25,
      model: 'openai/gpt-5-mini',
    });
  });

  it('без usage считает нули: нулевая строка в llm_calls заметнее, чем падение шага', () => {
    const body = JSON.stringify({
      model: 'm',
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    });
    const parsed = parseCompletionResponse(body, { model: 'm' });

    expect(parsed.usage).toEqual({ promptTokens: 0, completionTokens: 0, costUsd: 0, model: 'm' });
  });

  it('ошибку провайдера и битый JSON превращает в AppError', () => {
    expect(() => parseCompletionResponse('не JSON вообще', { model: 'm' })).toThrowError(/не JSON/);
    expect(() =>
      parseCompletionResponse(JSON.stringify({ error: { message: 'quota' } }), { model: 'm' }),
    ).toThrowError(/отклонил запрос/);
    expect(() => parseCompletionResponse(JSON.stringify({ model: 'm', choices: [] }), { model: 'm' })).toThrowError(
      /пустой список/,
    );
    expect(() =>
      parseCompletionResponse(JSON.stringify({ model: 'm', choices: [{ message: {} }] }), { model: 'm' }),
    ).toThrowError(/без текста/);
  });
});

/**
 * Ответ OpenRouter с произвольным содержимым `usage` — в том числе мусорным.
 * Токены фиксированы (1000/500), чтобы по ним было видно fallback-расчёт.
 */
const bodyWithUsage = (
  usage: Record<string, unknown>,
  choiceExtra?: Record<string, unknown>,
): string =>
  JSON.stringify({
    id: 'gen-2',
    model: 'openai/gpt-5-mini',
    choices: [
      { index: 0, message: { role: 'assistant', content: 'ok' }, ...(choiceExtra ?? {}) },
    ],
    usage: { prompt_tokens: 1_000, completion_tokens: 500, ...usage },
  });

describe('parseCompletionResponse: стоимость из usage.cost', () => {
  /** За эти токены таблица взяла бы 0.00125 — по ней и узнаём fallback. */
  const table = { 'openai/gpt-5-mini': { prompt: 0.25, completion: 2 } };
  const TABLE_COST = 0.001_25;

  const parse = (usage: Record<string, unknown>, choiceExtra?: Record<string, unknown>) =>
    parseCompletionResponse(bodyWithUsage(usage, choiceExtra), {
      model: 'openai/gpt-5-mini',
      table,
    });

  it('стоимость 0 от бесплатной модели — именно 0, а не расчёт по таблице', () => {
    const parsed = parse({ prompt_tokens: 11_024, completion_tokens: 6_811, cost: 0 });

    expect(parsed.usage.costUsd).toBe(0);
    expect(Object.is(parsed.usage.costUsd, 0)).toBe(true);
    // Токены при этом сохраняются: без них журнал бессмысленен.
    expect(parsed.usage.promptTokens).toBe(11_024);
    expect(parsed.usage.completionTokens).toBe(6_811);
  });

  it('названная роутером стоимость берётся как есть, не пересчитывается', () => {
    expect(parse({ cost: 0.0123 }).usage.costUsd).toBe(0.0123);
  });

  it('без поля cost — fallback по таблице цен', () => {
    expect(parse({}).usage.costUsd).toBe(TABLE_COST);
  });

  it('строка, отрицательное, null и null-подобное — fallback, а не ноль', () => {
    expect(parse({ cost: '0.0123' }).usage.costUsd).toBe(TABLE_COST);
    expect(parse({ cost: '-0.5' }).usage.costUsd).toBe(TABLE_COST);
    expect(parse({ cost: -0.5 }).usage.costUsd).toBe(TABLE_COST);
    expect(parse({ cost: null }).usage.costUsd).toBe(TABLE_COST);
    expect(parse({ cost: false }).usage.costUsd).toBe(TABLE_COST);
    expect(parse({ cost: { amount: 0 } }).usage.costUsd).toBe(TABLE_COST);
  });

  it('мусорное число (Infinity из 1e400) — тоже fallback', () => {
    // JSON не умеет NaN, поэтому неконечное значение моделируем числом вне
    // диапазона: JSON.parse превращает его в Infinity.
    const raw =
      '{"model":"openai/gpt-5-mini","choices":[{"message":{"content":"ok"}}],' +
      '"usage":{"prompt_tokens":1000,"completion_tokens":500,"cost":1e400}}';

    expect(parseCompletionResponse(raw, { model: 'openai/gpt-5-mini', table }).usage.costUsd).toBe(
      TABLE_COST,
    );
  });

  it('стоимость роутера округляется до шести знаков, как в llm_calls', () => {
    expect(parse({ cost: 0.0123456789 }).usage.costUsd).toBe(0.012346);
    expect(parse({ cost: 0.000_000_4 }).usage.costUsd).toBe(0);
  });

  it('cost внутри choices не используется: засчитывают только верхний usage', () => {
    const withNested = parse({}, { usage: { cost: 5 } });
    expect(withNested.usage.costUsd).toBe(TABLE_COST);

    // Верхний ноль важнее «дорогого» вложенного.
    const both = parse({ cost: 0 }, { usage: { cost: 5 } });
    expect(both.usage.costUsd).toBe(0);
  });
});

describe('extractJsonObject', () => {
  it('раскрывает ```json-блок и режет текст вокруг него', () => {
    expect(extractJsonObject('Вот ответ:\n```json\n{"a":1}\n```\nГотово')).toEqual({ a: 1 });
    expect(extractJsonObject('предисловие {"a":[1,2]} послесловие')).toEqual({ a: [1, 2] });
  });

  it('если JSON отсутствует или битый — ошибка провайдера', () => {
    expect(() => extractJsonObject('никакого объекта')).toThrowError(/не JSON/);
    expect(() => extractJsonObject('{ "a": ')).toThrowError(/не JSON/);
  });
});

describe('createOpenRouterProvider.generate', () => {
  it('отправляет Bearer-ключ на chat/completions и возвращает текст с usage', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ body: completionBody('Готово', 1200, 300) }]);
    const provider = createOpenRouterProvider({ ...baseOptions, fetchImpl });

    const result = await provider.generate({ prompt: 'Текст', system: 'Система' });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(call?.init.method).toBe('POST');
    expect(call?.init.headers.authorization).toBe('Bearer sk-or-test');
    expect(call?.init.headers['content-type']).toBe('application/json');
    expect(JSON.parse(String(call?.init.body)).messages).toHaveLength(2);
    expect(result).toEqual({
      model: 'openai/gpt-5-mini',
      text: 'Готово',
      usage: expect.objectContaining({ promptTokens: 1200, completionTokens: 300 }),
    });
  });

  it('бесплатная модель: в usage.costUsd попадает 0 из ответа, а не оценка по таблице', async () => {
    // Модели нет в таблице цен, поэтому старый расчёт дал бы $0.676185 по
    // консервативной цене, хотя роутер списал ноль.
    const freeBody = JSON.stringify({
      id: 'gen-free',
      model: 'particle-ai/particle-1:free',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 11_024, completion_tokens: 6_811, total_tokens: 17_835, cost: 0 },
    });
    const { fetchImpl } = makeFetchStub([{ body: freeBody }]);

    const result = await createOpenRouterProvider({
      ...baseOptions,
      fetchImpl,
    }).generate({ prompt: 'текст', model: 'particle-ai/particle-1:free' });

    expect(result.usage).toEqual({
      promptTokens: 11_024,
      completionTokens: 6_811,
      costUsd: 0,
      model: 'particle-ai/particle-1:free',
    });
  });

  it('хвостовой слэш в baseUrl не рождает двойной слэш в URL', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ body: completionBody('ok') }]);
    await createOpenRouterProvider({
      ...baseOptions,
      baseUrl: 'https://proxy.internal/v1/',
      fetchImpl,
    }).generate({ prompt: 'текст' });

    expect(calls[0]?.url).toBe('https://proxy.internal/v1/chat/completions');
  });

  it('алиас fast уходит в тело запроса той моделью, что в окружении', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ body: completionBody('ok') }]);
    await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
      model: 'fast',
    });

    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ model: 'google/gemini-2.5-flash' });
  });

  it('без ключа не ходит в сеть и падает внутренней ошибкой', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ body: '{}' }]);
    const provider = createOpenRouterProvider({ ...baseOptions, apiKey: '', fetchImpl });

    await expect(provider.generate({ prompt: 'текст' })).rejects.toMatchObject({
      code: 'internal_error',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('ошибки сети и HTTP', () => {
  /** Спрашиваем и возвращаем ошибку — чтобы проверить и код, и сериализацию. */
  async function errorOf(fetchImpl: LlmFetch): Promise<AppError> {
    const provider = createOpenRouterProvider({ ...baseOptions, fetchImpl });
    try {
      await provider.generate({ prompt: 'текст' });
    } catch (error) {
      if (isAppError(error)) {
        return error;
      }
      throw error;
    }
    throw new Error('ожидалась ошибка, а вернулся ответ');
  }

  const throwing = (message: string): LlmFetch => async () => {
    throw new Error(message);
  };

  it('429 → rate_limited, 401 → unauthorized, 500 → external_service_error', async () => {
    expect((await errorOf(makeFetchStub([{ status: 429, body: 'slow down' }]).fetchImpl)).code).toBe(
      'rate_limited',
    );
    expect((await errorOf(makeFetchStub([{ status: 401, body: 'invalid key' }]).fetchImpl)).code).toBe(
      'unauthorized',
    );
    expect((await errorOf(makeFetchStub([{ status: 503, body: 'upstream' }]).fetchImpl)).code).toBe(
      'external_service_error',
    );
  });

  it('обрыв соединения — тоже external_service_error', async () => {
    const error = await errorOf(throwing('socket hang up'));

    expect(error.code).toBe('external_service_error');
    expect(error.message).toBe('OpenRouter недоступен');
  });

  it('ни ключ, ни тело чужого ответа не попадают в то, что уходит клиенту', async () => {
    const error = await errorOf(makeFetchStub([{ status: 500, body: 'internal: sk-or-secret-body' }]).fetchImpl);

    expect(error.message).not.toContain('sk-or');
    expect(error.message).not.toContain('secret');
    expect(JSON.stringify(error.toJSON())).not.toContain('sk-or');
    expect(JSON.stringify(error.toJSON())).not.toContain('secret-body');
    expect(JSON.stringify(error)).not.toContain('Bearer');
  });
});

describe('generateStructured', () => {
  const schema = {
    parse: (data: unknown): { title: string } => {
      if (typeof data === 'object' && data !== null && 'title' in data && typeof data.title === 'string') {
        return { title: data.title };
      }
      throw new Error('schema: title обязателен');
    },
  };

  it('проверяет отвёрнутый JSON схемой и возвращает объект вместе с usage', async () => {
    const text = '```json\n{"title":"Как выбрать кофемолку"}\n```';
    const { fetchImpl } = makeFetchStub([{ body: completionBody(text) }]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generateStructured(
      { prompt: 'заголовок' },
      schema,
    );

    expect(result.object).toEqual({ title: 'Как выбрать кофемолку' });
    expect(result.text).toBe(text);
    expect(result.usage.promptTokens).toBe(1000);
  });

  it('JSON не по схеме — external_service_error, текст схемы остаётся в cause', async () => {
    const { fetchImpl } = makeFetchStub([{ body: completionBody('{"wrong":1}') }]);

    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl }).generateStructured(
        { prompt: 'заголовок' },
        schema,
      ),
    ).rejects.toMatchObject({ code: 'external_service_error' });
  });

  it('structured запрашивает json_object у провайдера', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ body: completionBody('{"title":"t"}') }]);

    await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generateStructured(
      { prompt: 'заголовок' },
      schema,
    );

    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ response_format: { type: 'json_object' } });
  });
});

/** id модели, с которым реально ушёл запрос. */
const modelOf = (init: LlmFetchInit | undefined): string =>
  String(JSON.parse(String(init?.body)).model);

/**
 * Цепочка моделей при отказе: повтор на 429, пустом ответе, таймауте, сетевом
 * сбое и 5xx. Не повторяем: неверный ключ, кривой запрос, наш собственный
 * internal_error и отмену пользовательским сигналом.
 */
describe('Отказ модели: повтор на запасной модели', () => {
  // ── 429: работало и раньше, регрессия недопустима ─────────────────────────

  it('429 → успех на первом fallback: второй запрос уходит следующей моделью цепочки', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'slow down' },
      { body: completionBody('Готово с fallback', 1200, 300) },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(2);
    expect(modelOf(calls[0]?.init)).toBe('anthropic/claude-sonnet-4.5');
    expect(modelOf(calls[1]?.init)).toBe('fallback/one:free');
    expect(result.text).toBe('Готово с fallback');
    expect(result.usage).toEqual(
      expect.objectContaining({ promptTokens: 1200, completionTokens: 300 }),
    );
  });

  it('429 → 429 → успех на втором fallback: обход идёт по порядку', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'slow down' },
      { status: 429, body: 'still slow' },
      { body: completionBody('ok') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls.map((call) => modelOf(call.init))).toEqual([
      'anthropic/claude-sonnet-4.5',
      'fallback/one:free',
      'fallback/two:free',
    ]);
    expect(result.text).toBe('ok');
  });

  it('все попытки 429 → AppError rate_limited, вызовов ровно 3', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ status: 429, body: 'slow down' }]);

    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({ prompt: 'текст' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });

    expect(calls).toHaveLength(3);
  });

  it('пустой список fallback: 429 остаётся единственной попыткой', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ status: 429, body: 'slow down' }]);

    await expect(
      createOpenRouterProvider({ ...baseOptions, fallbackModels: [], fetchImpl }).generate({
        prompt: 'текст',
      }),
    ).rejects.toMatchObject({ code: 'rate_limited' });

    expect(calls).toHaveLength(1);
  });

  // ── Пустой ответ модели ──────────────────────────────────────────────────

  it('пустой ответ модели (текста нет) → повтор: вторая модель отдаёт текст', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { body: emptyTextBody() },
      { body: completionBody('Текст со второй попытки') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(2);
    expect(modelOf(calls[1]?.init)).toBe('fallback/one:free');
    expect(result.text).toBe('Текст со второй попытки');
  });

  it('пустой choices и битый JSON ответа — тот же повтор, что и пустой текст', async () => {
    const noChoices = makeFetchStub([
      { body: JSON.stringify({ model: 'm', choices: [] }) },
      { body: completionBody('ok') },
    ]);
    const brokenJson = makeFetchStub([
      { body: '<html>502Bad Gateway</html>' },
      { body: completionBody('ok') },
    ]);

    const first = await createOpenRouterProvider({
      ...baseOptions,
      fetchImpl: noChoices.fetchImpl,
    }).generate({ prompt: 'текст' });
    const second = await createOpenRouterProvider({
      ...baseOptions,
      fetchImpl: brokenJson.fetchImpl,
    }).generate({ prompt: 'текст' });

    expect(noChoices.calls).toHaveLength(2);
    expect(first.text).toBe('ok');
    expect(brokenJson.calls).toHaveLength(2);
    expect(second.text).toBe('ok');
  });

  // ── Сеть и таймаут ───────────────────────────────────────────────────────

  it('таймаут основной модели (TimeoutError от AbortSignal.timeout) → повтор', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { error: timeoutError() },
      { body: completionBody('дошло со второй') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(2);
    expect(modelOf(calls[1]?.init)).toBe('fallback/one:free');
    expect(result.text).toBe('дошло со второй');
  });

  it('таймаут при чтении тела ответа → повтор, а не internal_error у вызывающего кода', async () => {
    // Так падает живой прогон: заголовки пришли, длинная генерация оборвалась.
    const { fetchImpl, calls } = makeFetchStub([
      { status: 200, bodyError: timeoutError() },
      { body: completionBody('дошло после обрыва тела') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(2);
    expect(result.text).toBe('дошло после обрыва тела');
  });

  it('обрыв соединения → повтор: это отказ канала, а не запроса', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { error: new Error('socket hang up') },
      { error: new Error('socket hang up') },
      { body: completionBody('ок после двух обрывов') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(3);
    expect(result.text).toBe('ок после двух обрывов');
  });

  // ── 5xx провайдера ───────────────────────────────────────────────────────

  it('5xx шлюза → повтор на запасной модели', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 503, body: 'upstream busy' },
      { body: completionBody('после 503') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(2);
    expect(modelOf(calls[1]?.init)).toBe('fallback/one:free');
    expect(result.text).toBe('после 503');
  });

  it('все попытки 5xx → вызовов ровно 3, наружу external_service_error', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ status: 500, body: 'internal' }]);

    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({ prompt: 'текст' }),
    ).rejects.toMatchObject({ code: 'external_service_error' });

    expect(calls).toHaveLength(3);
  });

  // ── Смешанные отказы и границы числа попыток ─────────────────────────────

  it('смешанные отказы: 429 → пустой ответ → таймаут, вызовов 3, ошибка последней попытки', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'slow down' },
      { body: emptyTextBody() },
      { error: timeoutError() },
    ]);

    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({ prompt: 'текст' }),
    ).rejects.toMatchObject({
      code: 'external_service_error',
      message: 'OpenRouter недоступен',
    });

    expect(calls.map((call) => modelOf(call.init))).toEqual([
      'anthropic/claude-sonnet-4.5',
      'fallback/one:free',
      'fallback/two:free',
    ]);
  });

  it('число вызовов не больше четырёх, даже если запасных моделей пять', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'slow down' },
      { status: 500, body: 'internal' },
      { error: new Error('socket hang up') },
      { status: 429, body: 'и четвёртая занята' },
      { body: completionBody('эта модель уже не зовётся') },
    ]);

    await expect(
      createOpenRouterProvider({
        ...baseOptions,
        fallbackModels: ['fb/1:free', 'fb/2:free', 'fb/3:free', 'fb/4:free', 'fb/5:free'],
        fetchImpl,
      }).generate({ prompt: 'текст' }),
    ).rejects.toMatchObject({ code: 'rate_limited' });

    // Лимит `MAX_MODEL_ATTEMPTS` = 4: основная + три запасные, а не вся длина
    // списка — иначе прогон висел бы на заведомо занятом пуле.
    expect(calls.map((call) => modelOf(call.init))).toEqual([
      'anthropic/claude-sonnet-4.5',
      'fb/1:free',
      'fb/2:free',
      'fb/3:free',
    ]);
  });

  // Цепочка из живой конфигурации: основная, две бесплатные запасные и платный
  // запасной (`OPENROUTER_PAID_FALLBACK`). Именно до него должно хватить попыток,
  // когда бесплатный пул закрыт 429-м целиком.
  it('цепочка из четырёх моделей доезжает до платного запасного', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'free pool rate limited' },
      { status: 429, body: 'free pool rate limited' },
      { status: 429, body: 'free pool rate limited' },
      { body: pricedBody('Ответил платный запасной', 0.0004, 'deepseek/deepseek-v4.1-flash-1017') },
    ]);

    const result = await createOpenRouterProvider({
      ...baseOptions,
      fallbackModels: ['fb/free-1:free', 'fb/free-2:free', 'deepseek/deepseek-v4.1-flash-1017'],
      fetchImpl,
    }).generate({ prompt: 'текст' });

    expect(calls.map((call) => modelOf(call.init))).toEqual([
      'anthropic/claude-sonnet-4.5',
      'fb/free-1:free',
      'fb/free-2:free',
      'deepseek/deepseek-v4.1-flash-1017',
    ]);
    expect(result.text).toBe('Ответил платный запасной');
    expect(result.model).toBe('deepseek/deepseek-v4.1-flash-1017');
    expect(result.usage.costUsd).toBe(0.0004);
  });

  // ── Что повторять нельзя ────────────────────────────────────────────────

  it('401 не переключает модель: одна попытка, ошибка ключа', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ status: 401, body: 'invalid key' }]);

    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({ prompt: 'текст' }),
    ).rejects.toMatchObject({ code: 'unauthorized' });

    expect(calls).toHaveLength(1);
  });

  it('403, validation_error и internal_error повтора не дают', async () => {
    const forbidden = makeFetchStub([{ status: 403, body: 'blocked' }]);
    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl: forbidden.fetchImpl }).generate({
        prompt: 'текст',
      }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    expect(forbidden.calls).toHaveLength(1);

    // Кривой запрос отсекается до сети: с другой моделью он кривой не станет.
    const invalidPrompt = makeFetchStub([{ body: completionBody('ok') }]);
    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl: invalidPrompt.fetchImpl }).generate({
        prompt: '   ',
      }),
    ).rejects.toMatchObject({ code: 'validation_error' });
    expect(invalidPrompt.calls).toHaveLength(0);

    // Провайдер без ключа — internal_error, и сеть не трогается вовсе.
    const noKey = makeFetchStub([{ body: completionBody('ok') }]);
    await expect(
      createOpenRouterProvider({
        ...baseOptions,
        apiKey: '',
        fetchImpl: noKey.fetchImpl,
      }).generate({ prompt: 'текст' }),
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect(noKey.calls).toHaveLength(0);
  });

  it('отмена пользовательским AbortSignal: одна попытка, повтора нет', async () => {
    const { fetchImpl, calls } = makeFetchStub([{ body: completionBody('ok') }]);

    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
        prompt: 'текст',
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({
      code: 'external_service_error',
      message: 'Запрос к OpenRouter отменён',
      details: { aborted: true },
    });

    expect(calls).toHaveLength(1);
  });

  it('внутренний таймаут не путается с отменой: без signal он повторим', async () => {
    // Тот же TimeoutError, но пользовательского сигнала нет — повтор есть.
    const withSignal = makeFetchStub([{ error: timeoutError() }, { body: completionBody('ok') }]);
    const withoutSignal = makeFetchStub([
      { error: timeoutError() },
      { body: completionBody('ok') },
    ]);

    const retried = await createOpenRouterProvider({
      ...baseOptions,
      fetchImpl: withoutSignal.fetchImpl,
    }).generate({ prompt: 'текст' });

    await expect(
      createOpenRouterProvider({ ...baseOptions, fetchImpl: withSignal.fetchImpl }).generate({
        prompt: 'текст',
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({ message: 'Запрос к OpenRouter отменён' });

    expect(withoutSignal.calls).toHaveLength(2);
    expect(retried.text).toBe('ok');
    // Отменённый сигнал не даёт второй попытки даже при том же таймауте.
    expect(withSignal.calls).toHaveLength(1);
  });

  // ── Учёт берётся из успешной попытки ────────────────────────────────────

  it('cost и токены берутся из ответа успешной попытки, а не из неудачных', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'slow down' },
      { body: pricedBody('ok', 0.0042) },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(2);
    expect(result.usage).toEqual({
      promptTokens: 2000,
      completionTokens: 800,
      costUsd: 0.0042,
      model: 'openai/gpt-5-mini',
    });
  });

  it('модель в результате — та, что реально отвечала (её id из ответа третьей попытки)', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { error: timeoutError() },
      { status: 502, body: 'bad gateway' },
      { body: pricedBody('ok', 0, 'fallback/actual-model:free') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(calls).toHaveLength(3);
    expect(result.model).toBe('fallback/actual-model:free');
  });

  it('fallback без id модели в ответе: в результат попадает фактически использованная модель и её cost', async () => {
    // Ответ без поля `model`, но с названным usage.cost = 0 (бесплатная модель).
    const body = JSON.stringify({
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }],
      usage: { prompt_tokens: 900, completion_tokens: 100, cost: 0 },
    });
    const { fetchImpl } = makeFetchStub([{ status: 429, body: 'slow down' }, { body }]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
    });

    expect(result.model).toBe('fallback/one:free');
    expect(result.usage).toEqual({
      promptTokens: 900,
      completionTokens: 100,
      costUsd: 0,
      model: 'fallback/one:free',
    });
  });

  // ── Атрибуция модели в самом учёте (`usage.model`) ──────────────────────

  it('usage несёт id модели из ответа роутера, а не запрошенной модели', () => {
    // Роутер подставил свою модель: строка журнала должна остаться под ней.
    const parsed = parseCompletionResponse(
      pricedBody('ok', 0.005464, 'deepseek/deepseek-v4.1-flash-1017'),
      { model: 'baidu/ernie-5.5-flash-preview:free' },
    );

    expect(parsed.model).toBe('deepseek/deepseek-v4.1-flash-1017');
    expect(parsed.usage.model).toBe('deepseek/deepseek-v4.1-flash-1017');
    expect(parsed.usage.costUsd).toBe(0.005464);
  });

  it('fallback: usage.model — модель успешной попытки, её же cost и токены', async () => {
    // Основная модель и первая запасная подвели; ответила вторая, платная.
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'slow down' },
      { body: emptyTextBody('fallback/one:free') },
      { body: pricedBody('ok', 0.005464, 'deepseek/deepseek-v4.1-flash-1017') },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({
      prompt: 'текст',
      model: 'baidu/ernie-5.5-flash-preview:free',
    });

    expect(calls).toHaveLength(3);
    expect(modelOf(calls[2]?.init)).toBe('fallback/two:free');
    expect(result.usage).toEqual({
      promptTokens: 2000,
      completionTokens: 800,
      costUsd: 0.005464,
      model: 'deepseek/deepseek-v4.1-flash-1017',
    });
  });

  it('usage.model попадает и в structured-ответ (шаги пайплайна пишут usage как есть)', async () => {
    const { fetchImpl } = makeFetchStub([
      { status: 429, body: 'slow down' },
      {
        body: JSON.stringify({
          model: 'deepseek/deepseek-v4.1-flash-1017',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '{"ok":true}' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 400, completion_tokens: 90, cost: 0.0009 },
        }),
      },
    ]);

    const result = await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generateStructured(
      { prompt: 'верни json', model: 'baidu/ernie-5.5-flash-preview:free' },
      { parse: (data: unknown) => data as { ok: boolean } },
    );

    expect(result.object).toEqual({ ok: true });
    expect(result.usage.model).toBe('deepseek/deepseek-v4.1-flash-1017');
  });

  // ── Журнал переключения ─────────────────────────────────────────────────

  it('переключение видно в логе: имена моделей и причина, ключа нет', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { fetchImpl } = makeFetchStub([
        { status: 429, body: 'slow down' },
        { body: completionBody('ok') },
      ]);

      await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({ prompt: 'текст' });

      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0] ?? '');
      expect(line).toContain('anthropic/claude-sonnet-4.5');
      expect(line).toContain('fallback/one:free');
      expect(line).toContain('rate_limited');
      expect(line).not.toContain('sk-or-test');
    } finally {
      warn.mockRestore();
    }
  });

  it('формулировка лога нейтральная: пустой ответ — это не «429 от …»', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const { fetchImpl } = makeFetchStub([
        { body: emptyTextBody() },
        { status: 503, body: 'upstream' },
        { body: completionBody('ok') },
      ]);

      await createOpenRouterProvider({ ...baseOptions, fetchImpl }).generate({ prompt: 'текст' });

      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain('external_service_error');
      expect(lines[0]).toContain('без текста');
      expect(lines[1]).toContain('external_service_error');
      for (const line of lines) {
        // Статусы остаются в details ошибки, в нейтральной строке журнала их нет.
        expect(line).not.toMatch(/429/);
        expect(line).not.toContain('slow down');
      }
    } finally {
      warn.mockRestore();
    }
  });

  // ── Structured-вариант идёт той же цепочкой ─────────────────────────────

  it('structured тоже доезжает до fallback: json проходит схему со второй попытки', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { status: 429, body: 'slow down' },
      { body: completionBody('{"title":"Заголовок"}') },
    ]);
    const schema = { parse: (data: unknown) => data as { title: string } };

    const result = await createOpenRouterProvider({
      ...baseOptions,
      fetchImpl,
    }).generateStructured({ prompt: 'заголовок' }, schema);

    expect(result.object).toEqual({ title: 'Заголовок' });
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[1]?.init.body))).toMatchObject({
      model: 'fallback/one:free',
      response_format: { type: 'json_object' },
    });
  });

  it('structured: пустой ответ модели → повтор, объект приходит со второй попытки', async () => {
    const { fetchImpl, calls } = makeFetchStub([
      { body: emptyTextBody() },
      { status: 500, body: 'internal' },
      { body: completionBody('{"title":"После двух отказов"}') },
    ]);
    const schema = { parse: (data: unknown) => data as { title: string } };

    const result = await createOpenRouterProvider({
      ...baseOptions,
      fetchImpl,
    }).generateStructured({ prompt: 'заголовок' }, schema);

    expect(calls).toHaveLength(3);
    expect(result.object).toEqual({ title: 'После двух отказов' });
  });
});
