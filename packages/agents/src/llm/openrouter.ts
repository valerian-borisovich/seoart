/**
 * Клиент OpenRouter — шлюза к языковым моделям (chat completions).
 *
 * Три принципа:
 * 1. Провайдер не пишет в базу. Он отдаёт `text`/`object` и `usage`
 *    (токены + посчитанную стоимость), а запись в `llm_calls` делает шаг
 *    пайплайна — ему известны account, project, article и step.
 * 2. Любая обвязка сети превращается в `AppError`: вызывающий код ловит один
 *    тип и по `code` решает, повторять ли задачу.
 * 3. Секретов наружу нет: ключ уходит только в заголовок запроса, в текст
 *    ошибки он не попадает, тело ответа провайдера — только в `cause`,
 *    который не сериализуется клиенту.
 *
 * Сеть целиком за узким типом `LlmFetch`: в тестах туда подставляется заглушка,
 * поэтому ответы и ошибки проверяются без интернета и без ключа.
 */

import { AppError, getEnv, isAppError, type AppErrorCode, type Env } from '@seoart/shared';
import {
  DEFAULT_PRICING,
  estimateCostUsd,
  FALLBACK_PRICE,
  reportedCostUsd,
  type PricingTable,
  type TokenPrice,
} from './pricing';

/** Сколько ждать ответ генерации: сильная модель на 2500 слов пишет минуты. */
export const DEFAULT_LLM_TIMEOUT_MS = 120_000;

/**
 * Максимум вызовов на один запрос: основная модель + 2 бесплатные запасные +
 * 1 платная (`OPENROUTER_PAID_FALLBACK`), то есть 4. Больше — прогон тратит
 * время очереди на заведомо занятый пул, а статья всё равно упадёт с той же
 * ошибкой. Меньше — цепочка не успеет доехать до платного запасного, который
 * и нужен, когда бесплатный пул закрыт 429-м целиком.
 */
const MAX_MODEL_ATTEMPTS = 4;

/**
 * Коды ошибок, при которых повтор на другой модели имеет смысл: проблема в
 * этой модели или её пуле, а не в запросе.
 *
 * - `rate_limited` — HTTP 429, общий лимит бесплатного пула;
 * - `external_service_error` — модель промолчала (пустой текст, пустой
 *   `choices`, битый JSON), сеть оборвалась или сработал таймаут, провайдер
 *   ответил 5xx.
 *
 * Остальные коды — `unauthorized` (401/403: ключ), `validation_error` (кривой
 * запрос), `internal_error` (наш собственный сбой, включая недоукомплектованный
 * провайдер) — с другой моделью дадут ровно то же самое.
 */
const RETRYABLE_LLM_CODES: ReadonlySet<AppErrorCode> = new Set<AppErrorCode>([
  'rate_limited',
  'external_service_error',
]);

/** Алиасы моделей: шаг пайплайна просит «сильную» или «дешёвую», а не id. */
export const MODEL_ALIASES = ['strong', 'fast'] as const;
export type ModelAlias = (typeof MODEL_ALIASES)[number];

/** Пары «алиас → id модели» из окружения. */
export interface ModelChoices {
  readonly strong?: string;
  readonly fast?: string;
}

/** Токены и деньги одного вызова — ровно то, что кладут в `llm_calls`. */
export interface LlmUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  /**
   * USD: сумма, которую роутер назвал в `usage.cost` (для бесплатных моделей
   * это 0), а если поля нет или оно мусорное — оценка по таблице цен.
   */
  readonly costUsd: number;
  /**
   * Id модели, которая реально отвечала на этой попытке: id из ответа роутера,
   * а если роутер его не вернул — модель текущего звена цепочки.
   *
   * Поле опциональное, потому что `LlmUsage` собирают не только этот провайдер:
   * заглушки тестов и другие источники могут отдавать учёт без модели. Тогда
   * вызывающий код сам решает, чем её подписать (`llm_calls.model` в воркере
   * подставляет подпись шага).
   *
   * Без него стоимость fallback-прогона записывалась под запрошенной моделью:
   * цепочка `strong → :free` давала строку с `:free`-id и ненулевым `cost_usd`,
   * и биллинг обнулял клиентскую цену за реально платный ответ.
   */
  readonly model?: string;
}

/** Сообщение в диалоге с моделью. `assistant` пока не нужен, но тип полный. */
export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** Что просит у модели шаг пайплайна. */
export interface LlmRequest {
  /** Текст промпта (user-сообщение). Обязателен. */
  readonly prompt: string;
  /** Полный id модели или алиас `strong` / `fast`. По умолчанию — `strong`. */
  readonly model?: string;
  /** Системная инструкция: роль модели и правила формата ответа. */
  readonly system?: string;
  /** Доля температуры: 0 — детерминированно, выше — креативнее. */
  readonly temperature?: number;
  /** Потолок длины ответа в токенах. */
  readonly maxTokens?: number;
  /** Отмена запроса: снятая задача очереди не должна держать соединение. */
  readonly signal?: AbortSignal;
}

/** Ответ модели: текст и учёт. */
export interface LlmTextResult {
  readonly model: string;
  readonly text: string;
  readonly usage: LlmUsage;
}

/** Ответ structured-варианта: плюс проверенный схемой объект. */
export interface LlmStructuredResult<T> extends LlmTextResult {
  readonly object: T;
}

/**
 * Минимальный контракт zod-схемы (`z.ZodType<T>` ему удовлетворяет).
 *
 * `zod` нет в зависимостях `@seoart/agents`, и импортировать его отсюда
 * нельзя: pnpm не кладёт чужие транзитивные пакеты в наш `node_modules`.
 * Структурный тип даёт то же самое — вызывающий код передаёт свою схему,
 * а вывод `T` выводится из неё.
 */
export interface StructuredSchema<T> {
  parse(data: unknown): T;
}

/** То, что умеет любой провайдер генерации. */
export interface LlmProvider {
  readonly name: string;
  generate(request: LlmRequest): Promise<LlmTextResult>;
  generateStructured<T>(
    request: LlmRequest,
    schema: StructuredSchema<T>,
  ): Promise<LlmStructuredResult<T>>;
}

/** Узкий seam (точка подмены) вместо полного типа `fetch`: нужен только код ответа и текст. */
export type LlmFetch = (url: string, init: LlmFetchInit) => Promise<LlmFetchResponse>;

export interface LlmFetchInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal?: AbortSignal;
}

export interface LlmFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export interface OpenRouterOptions {
  /** По умолчанию — OPENROUTER_API_KEY. */
  readonly apiKey?: string;
  /** По умолчанию — OPENROUTER_BASE_URL (https://openrouter.ai/api/v1). */
  readonly baseUrl?: string;
  /** По умолчанию — OPENROUTER_MODEL_STRONG / OPENROUTER_MODEL_FAST. */
  readonly strongModel?: string;
  readonly fastModel?: string;
  /**
   * Запасные модели на случай отказа основной — по умолчанию
   * OPENROUTER_MODEL_FALLBACKS. Повтор идёт при 429, пустом ответе модели,
   * таймауте/сетевом сбое и 5xx (см. `RETRYABLE_LLM_CODES`).
   * Цепочка попыток: [запрошенная модель, ...запасные], но не больше
   * `MAX_MODEL_ATTEMPTS` вызовов всего.
   */
  readonly fallbackModels?: readonly string[];
  /** Таблица цен для fallback-оценки, когда роутер не назвал свою стоимость. */
  readonly pricing?: PricingTable;
  /** Цена для моделей вне таблицы. */
  readonly fallbackPrice?: TokenPrice;
  readonly fetchImpl?: LlmFetch;
  readonly timeoutMs?: number;
}

/** Тело запроса к chat/completions. `usage.include` — расширение OpenRouter: без него `usage` может не прийти. */
export interface OpenRouterRequestBody {
  readonly model: string;
  readonly messages: ChatMessage[];
  readonly temperature?: number;
  readonly max_tokens?: number;
  readonly response_format?: { readonly type: 'json_object' };
  readonly usage: { readonly include: true };
}

/** Разобранный ответ: модель (её мог выбрать роутер), текст и учёт. */
export interface ParsedCompletion {
  readonly model: string;
  readonly text: string;
  readonly usage: LlmUsage;
}

/** Фрагмент чужого ответа для `cause`: наружу он не уходит, но длинный не нужен и в логе. */
function excerpt(value: string, max = 200): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max)}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Привести запрос к телу API. Чистая функция: её проверяем тестом, а не
 * реальным вызовом. Валидация входных чисел — здесь, чтобы к сети не уходил
 * заведомо кривой запрос.
 *
 * @throws AppError с кодом `validation_error`.
 */
export function buildRequestBody(
  request: LlmRequest,
  model: string,
  options: { readonly jsonMode?: boolean } = {},
): OpenRouterRequestBody {
  if (request.prompt.trim() === '') {
    throw new AppError('validation_error', 'Промпт не может быть пустым');
  }
  const temperature = request.temperature;
  if (temperature !== undefined && !(temperature >= 0 && temperature <= 2)) {
    throw new AppError('validation_error', 'temperature должна быть от 0 до 2', {
      details: { temperature },
    });
  }
  const maxTokens = request.maxTokens;
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    throw new AppError('validation_error', 'maxTokens должно быть целым и больше нуля', {
      details: { maxTokens },
    });
  }

  const messages: ChatMessage[] = [];
  if (request.system !== undefined && request.system.trim() !== '') {
    messages.push({ role: 'system', content: request.system });
  }
  messages.push({ role: 'user', content: request.prompt });

  return {
    model,
    messages,
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
    ...(options.jsonMode === true ? { response_format: { type: 'json_object' as const } } : {}),
    usage: { include: true as const },
  };
}

/**
 * Выбрать модель: явный id как есть, алиас — по окружению, ничего — `strong`.
 *
 * @throws AppError `validation_error`, если под алиасом в окружении пусто.
 */
export function resolveModelName(requested: string | undefined, choices: ModelChoices): string {
  if (requested !== undefined && requested !== 'strong' && requested !== 'fast') {
    return requested.trim();
  }
  const alias: ModelAlias = requested === 'fast' ? 'fast' : 'strong';
  const resolved = alias === 'fast' ? choices.fast : choices.strong;
  if (resolved === undefined || resolved.trim() === '') {
    throw new AppError('validation_error', 'Модель не задана', {
      details: {
        requested: requested ?? null,
        needEnv: alias === 'fast' ? 'OPENROUTER_MODEL_FAST' : 'OPENROUTER_MODEL_STRONG',
      },
    });
  }
  return resolved.trim();
}

/**
 * Стоимость вызова для `llm_calls`.
 *
 * Сначала то, что роутер списал по-настоящему (`usage.cost`) — только он знает
 * и тариф аккаунта, и то, что модель бесплатная. Расчёт по таблице — fallback
 * для ответов без этого поля и для мусорных значений.
 *
 * Поле читается ровно из верхнего `usage`: `cost` внутри `choices[0]`
 * относится к отдельному провайдеру варианта и к балансу аккаунта отношения
 * не имеет.
 */
function resolveCostUsd(input: {
  readonly usage: Record<string, unknown>;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly model: string;
  readonly table?: PricingTable;
  readonly fallback?: TokenPrice;
}): number {
  const reported = reportedCostUsd(input.usage.cost);
  if (reported !== null) {
    return reported;
  }
  return estimateCostUsd({
    usage: { promptTokens: input.promptTokens, completionTokens: input.completionTokens },
    model: input.model,
    table: input.table ?? DEFAULT_PRICING,
    fallback: input.fallback ?? FALLBACK_PRICE,
  });
}

/**
 * Разобрать JSON ответа и посчитать стоимость.
 *
 * Токены всегда берутся из ответа как есть: на стоимость они влияют только
 * когда роутер не назвал `usage.cost`.
 *
 * @throws AppError `external_service_error` — битый JSON, `error` в ответе,
 * пустой `choices`, отсутствие текста или невозможные токены.
 */
export function parseCompletionResponse(
  raw: string,
  input: { readonly model: string; readonly table?: PricingTable; readonly fallback?: TokenPrice },
): ParsedCompletion {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new AppError('external_service_error', 'OpenRouter вернул не JSON', {
      cause: excerpt(raw),
    });
  }

  if (!isRecord(payload)) {
    throw new AppError('external_service_error', 'OpenRouter вернул неожиданную структуру ответа');
  }
  if (payload.error !== undefined) {
    throw new AppError('external_service_error', 'OpenRouter отклонил запрос', {
      cause: excerpt(JSON.stringify(payload.error)),
    });
  }

  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new AppError('external_service_error', 'OpenRouter вернул пустой список вариантов');
  }
  const first = choices[0];
  const message = isRecord(first) ? first.message : undefined;
  const content = isRecord(message) ? message.content : undefined;
  if (typeof content !== 'string') {
    throw new AppError('external_service_error', 'OpenRouter вернул ответ без текста');
  }

  const usage = isRecord(payload.usage) ? payload.usage : {};
  const promptTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0;
  const completionTokens =
    typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0;
  // Роутер может подставить другую модель — фиксируем ту, что реально отвечала.
  const model = typeof payload.model === 'string' && payload.model !== '' ? payload.model : input.model;

  return {
    model,
    text: content,
    usage: {
      promptTokens,
      completionTokens,
      // Модель едет вместе с учётом: шаги пайплайна передают `answer.usage` в
      // журнал как есть, и без этого поля строка `llm_calls` подписывалась
      // запрошенной моделью, а не той, что реально отвечала после fallback.
      model,
      costUsd: resolveCostUsd({
        // Только верхний `usage`: вложенные `cost` (в `choices`) игнорируем.
        usage,
        promptTokens,
        completionTokens,
        model,
        table: input.table,
        fallback: input.fallback,
      }),
    },
  };
}

/**
 * Достать JSON из текста модели. Модель иногда оборачивает его в ```json ...```
 * или пишет пояснение до и после — режем обрамление, содержимое не правим.
 *
 * @throws AppError `external_service_error`, если JSON нет или он битый.
 */
export function extractJsonObject(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced?.[1] ?? text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new AppError('external_service_error', 'Модель вернула не JSON', {
      cause: excerpt(candidate),
    });
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new AppError('external_service_error', 'Модель вернула не JSON', {
      cause: excerpt(candidate),
    });
  }
}

/** Статусы, на которые у вызывающего кода своё поведение. */
function mapHttpError(status: number, body: string): AppError {
  if (status === 401 || status === 403) {
    return new AppError('unauthorized', 'OpenRouter отклонил ключ API', {
      details: { status },
      cause: excerpt(body),
    });
  }
  if (status === 429) {
    return new AppError('rate_limited', 'OpenRouter ограничил частоту запросов', {
      details: { status },
      cause: excerpt(body),
    });
  }
  return new AppError('external_service_error', 'OpenRouter ответил ошибкой', {
    details: { status },
    cause: excerpt(body),
  });
}

/**
 * Сетевой сбой запроса: таймаут, DNS, обрыв соединения — и при отправке, и при
 * чтении тела ответа. Отменённый вызывающим кодом `signal` помечаем отдельно:
 * по коду это то же семейство, но повторять снятую задачу нельзя (см.
 * `isRetryable`), а в журнале строка читается как отмена, а не как отказ
 * провайдера.
 */
function unavailable(cause: unknown, signal: AbortSignal | undefined): AppError {
  const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
  if (signal?.aborted === true) {
    return new AppError('external_service_error', 'Запрос к OpenRouter отменён', {
      details: { aborted: true },
      cause: reason,
    });
  }
  return new AppError('external_service_error', 'OpenRouter недоступен', { cause: reason });
}

/**
 * Повторять запрос на запасной модели нужно не только на 429: за живым прогоном
 * пустой ответ модели, таймаут и 5xx шлюза — тоже отказ конкретной модели, а не
 * запроса. Отмену задачей очереди (снятый `signal` вызывающего кода) не
 * повторяем: её причина не в модели, а в том, что результат больше не нужен.
 *
 * Наш внутренний таймаут (`AbortSignal.timeout`) приходит как `TimeoutError`
 * без пользовательского `signal` — он различим и остаётся повторимым.
 */
function isRetryable(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted === true) {
    return false;
  }
  if (!isAppError(error)) {
    return false;
  }
  return RETRYABLE_LLM_CODES.has(error.code);
}

/**
 * Переключение модели видно в журнале прогона: какая модель подвела, по какой
 * причине и на какую ушли. Формулировка нейтральная — отказ бывает 429, пустым
 * ответом, таймаутом и 5xx. Ключа здесь нет и быть не может: текст берётся из
 * `AppError.code`/`message`, тело чужого ответа живёт только в `cause`.
 */
function logModelFallback(from: string, to: string, attempt: number, error: unknown): void {
  const reason = isAppError(error) ? `${error.code}: ${error.message}` : String(error);
  console.warn(
    `[openrouter] ${from} → ${to} (вызов ${attempt + 1} из ${MAX_MODEL_ATTEMPTS}): ${excerpt(reason)}`,
  );
}

/** Значение из явной опции, иначе из окружения. Env не читаем вовсе, если опция задана. */
function resolveOption<T>(explicit: T | undefined, fromEnv: (env: Env) => T | undefined): T | undefined {
  if (explicit !== undefined) {
    return explicit;
  }
  return fromEnv(getEnv());
}

/**
 * Создать провайдер OpenRouter.
 *
 * Окружение читается лениво и только для тех параметров, которые не передали
 * явно: тесты и локальный прогон не обязаны иметь полный `.env`.
 * Ключ проверяется при вызове (а не при создании) — провайдер без ключа
 * допустим, пока его никто не зовёт.
 */
export function createOpenRouterProvider(options: OpenRouterOptions = {}): LlmProvider {
  const fetchImpl: LlmFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  const pricing = options.pricing ?? DEFAULT_PRICING;
  const fallbackPrice = options.fallbackPrice ?? FALLBACK_PRICE;

  function settings(): {
    apiKey: string;
    chatUrl: string;
    choices: ModelChoices;
    fallbackModels: readonly string[];
  } {
    const apiKey = resolveOption(options.apiKey, (env) => env.OPENROUTER_API_KEY);
    if (apiKey === undefined || apiKey.trim() === '') {
      throw new AppError('internal_error', 'Провайдер OpenRouter не настроен: задан пустой ключ', {
        details: { needEnv: 'OPENROUTER_API_KEY' },
      });
    }
    const baseUrl =
      resolveOption(options.baseUrl, (env) => env.OPENROUTER_BASE_URL) ??
      'https://openrouter.ai/api/v1';
    const choices: ModelChoices = {
      strong: resolveOption(options.strongModel, (env) => env.OPENROUTER_MODEL_STRONG),
      fast: resolveOption(options.fastModel, (env) => env.OPENROUTER_MODEL_FAST),
    };
    // Схема окружения выдаёт default всегда, когда переменную не задали.
    const fallbackModels =
      resolveOption(options.fallbackModels, (env) => env.OPENROUTER_MODEL_FALLBACKS) ?? [];
    // Хвостовой слэш: иначе склеится `//chat/completions`.
    return {
      apiKey,
      chatUrl: `${baseUrl.replace(/\/+$/, '')}/chat/completions`,
      choices,
      fallbackModels,
    };
  }

  async function complete(
    body: OpenRouterRequestBody,
    signal: AbortSignal | undefined,
  ): Promise<string> {
    const { apiKey, chatUrl } = settings();
    const requestSignal = signal ?? AbortSignal.timeout(timeoutMs);

    let response: LlmFetchResponse;
    try {
      response = await fetchImpl(chatUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: requestSignal,
      });
    } catch (cause) {
      // Здесь живёт и таймаут, и DNS, и обрыв соединения. Текст причины — в cause.
      throw unavailable(cause, signal);
    }

    let raw: string;
    try {
      raw = await response.text();
    } catch (cause) {
      // Заголовки пришли, а тело доехать не успело (таймаут на длинной генерации,
      // разорванное соединение). Это тот же сбой сети: без обёртки наружу уходил
      // голый `TimeoutError`, его превращал в `internal_error` уже вызывающий код,
      // и цепочка моделей не срабатывала.
      throw unavailable(cause, signal);
    }

    if (!response.ok) {
      throw mapHttpError(response.status, raw);
    }
    return raw;
  }

  async function run(request: LlmRequest, jsonMode: boolean): Promise<ParsedCompletion> {
    const { choices, fallbackModels } = settings();
    const primary = resolveModelName(request.model, choices);
    // Цепочка: [запрошенная модель, ...запасные], не больше MAX_MODEL_ATTEMPTS вызовов.
    const chain = [primary, ...fallbackModels].slice(0, MAX_MODEL_ATTEMPTS);

    for (const [index, model] of chain.entries()) {
      const next = chain[index + 1];
      try {
        const raw = await complete(buildRequestBody(request, model, { jsonMode }), request.signal);
        // id модели из ответа важнее (роутер мог подставить свою); если его нет —
        // та модель, которой реально отвечали на этой попытке, а не первая в цепочке.
        return parseCompletionResponse(raw, { model, table: pricing, fallback: fallbackPrice });
      } catch (error) {
        if (!isRetryable(error, request.signal) || next === undefined) {
          throw error;
        }
        logModelFallback(model, next, index, error);
      }
    }
    // Недостижимо: в цепочке минимум основная модель, а последняя попытка
    // всегда возвращает ответ или бросает ошибку. Перестраховка для исчерпываемости.
    throw new AppError('internal_error', 'Цепочка моделей пуста');
  }

  return {
    name: 'openrouter',
    async generate(request: LlmRequest): Promise<LlmTextResult> {
      const completion = await run(request, false);
      return { model: completion.model, text: completion.text, usage: completion.usage };
    },
    async generateStructured<T>(
      request: LlmRequest,
      schema: StructuredSchema<T>,
    ): Promise<LlmStructuredResult<T>> {
      const completion = await run(request, true);
      const data = extractJsonObject(completion.text);
      try {
        return { ...completion, object: schema.parse(data) };
      } catch (cause) {
        // Схема вызывающего кода (zod): её текст оставляем в cause, наружу — свой код.
        const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
        throw new AppError('external_service_error', 'Ответ модели не прошёл проверку схемы', {
          details: { model: completion.model },
          cause: excerpt(reason),
        });
      }
    },
  };
}
