/**
 * Цены на токены и расчёт себестоимости вызова модели.
 *
 * Приоритет у поля `usage.cost` из ответа OpenRouter: это сумма, которую
 * роутер реально списал с баланса, и для бесплатных моделей (id с суффиксом
 * `:free`) она равна 0. Поле приходит не для всех моделей и бывает мусорным
 * (строка, отрицательное, NaN), поэтому оно проходит проверку
 * `reportedCostUsd`, а fallback — самостоятельный расчёт по таблице цен,
 * которую передаёт вызывающий код (конфиг), и в крайнем случае по
 * консервативной цене.
 *
 * Почему считаем сами вообще: провайдер в базу не пишет — он возвращает
 * `usage`, а запись в `llm_calls` делает шаг пайплайна.
 *
 * Функции здесь чистые: никаких сети и env, поэтому на них и написаны тесты.
 */

import { AppError } from '@seoart/shared';

/** Цена в USD за миллион токенов: вход и выход считаются раздельно. */
export interface TokenPrice {
  readonly prompt: number;
  readonly completion: number;
}

/**
 * Таблица цен. Ключ — id модели ровно в том виде, в каком он уходит в
 * OpenRouter (`anthropic/claude-...`, `openai/gpt-5-...`).
 */
export type PricingTable = Readonly<Record<string, TokenPrice>>;

/**
 * Цены по умолчанию — правятся без релиза, источник: openrouter.ai/models.
 * Числа здесь — порядок величин для оценки маржи, а не бухгалтерия:
 * точную сумму даёт биллинг провайдера.
 */
export const DEFAULT_PRICING: PricingTable = {
  'anthropic/claude-sonnet-4.5': { prompt: 3, completion: 15 },
  'openai/gpt-5': { prompt: 1.25, completion: 10 },
  'openai/gpt-5-mini': { prompt: 0.25, completion: 2 },
  'google/gemini-2.5-flash': { prompt: 0.3, completion: 2.5 },
  'meta-llama/llama-3.3-70b-instruct': { prompt: 0.12, completion: 0.3 },
};

/**
 * Цена для моделей вне таблицы: верхняя граница по сильной модели.
 * Занижать себестоимость опаснее, чем завышать — иначе админка показывает
 * прибыль там, где её нет.
 */
export const FALLBACK_PRICE: TokenPrice = { prompt: 15, completion: 75 };

/** Токены одного вызова: ровно те два поля, которые нужны для `llm_calls`. */
export interface TokenUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
}

/**
 * Знаков после запятой у стоимости: столько же, сколько у `numeric(12, 6)`
 * в таблице `llm_calls`. Округляем до этой же сетки, чтобы сумма в базе
 * совпадала с суммой в логе.
 */
const COST_SCALE = 1_000_000;

/**
 * Округление денег до 6 знаков (half-up).
 * Плавающая точка даёт остаток вроде 0.30000000000000004, а база хранит ровно
 * 6 знаков — сравнивать «до» и «после» иначе было бы невозможно.
 *
 * @throws AppError если значение не число или бесконечность.
 */
export function roundUsd(value: number): number {
  if (!Number.isFinite(value)) {
    throw new AppError('internal_error', 'Не удалось посчитать стоимость вызова', {
      cause: `стоимость пришла нечислом: ${String(value)}`,
    });
  }
  const rounded = Math.round(value * COST_SCALE) / COST_SCALE;
  // Отрицательный ноль плавающей точки сериализуется в JSON как «-0» —
  // в отчётах и в выгрузке это выглядит как баг, приводим к обычному нулю.
  return rounded === 0 ? 0 : rounded;
}

/**
 * Стоимость, которую провайдер назвал сам (поле `usage.cost`, USD), либо
 * `null`, если ей нельзя верить: поля нет, это не число (иногда приходит
 * строка), число отрицательное или неконечное (NaN, `1e400` → Infinity).
 *
 * Ноль — настоящий ответ бесплатной модели, его отбрасывать нельзя: поэтому
 * результат именно `number | null`, а не «false как нет стоимости».
 * Готовое значение округляется до той же сетки в 6 знаков, что и `llm_calls`.
 */
export function reportedCostUsd(value: unknown): number | null {
  if (typeof value !== 'number') {
    return null;
  }
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  return roundUsd(value);
}

/**
 * Токены обязаны быть целыми и неотрицательными: их складывают в `integer`
 * колонки, а дробные или отрицательные означают битый ответ провайдера.
 */
function assertTokenCount(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError('external_service_error', 'Провайдер вернул некорректные токены', {
      details: { field: name },
      cause: `${name}=${String(value)}`,
    });
  }
  return value;
}

/** Цена модели: из таблицы, иначе fallback. Чистая функция, бросать не должна. */
export function priceFor(
  model: string,
  table: PricingTable = DEFAULT_PRICING,
  fallback: TokenPrice = FALLBACK_PRICE,
): TokenPrice {
  const price = table[model];
  return price ?? fallback;
}

/**
 * Оценка стоимости вызова в USD по таблице цен, округлённая до 6 знаков.
 * Это fallback: если роутер прислал вменяемый `usage.cost`, берут его, см.
 * `reportedCostUsd`.
 *
 * @param usage токены из ответа провайдера.
 * @param model id модели — по нему ищется цена.
 * @param table таблица цен, по умолчанию `DEFAULT_PRICING`.
 * @param fallback цена для неизвестной модели.
 */
export function estimateCostUsd(input: {
  readonly usage: TokenUsage;
  readonly model: string;
  readonly table?: PricingTable;
  readonly fallback?: TokenPrice;
}): number {
  const promptTokens = assertTokenCount('promptTokens', input.usage.promptTokens);
  const completionTokens = assertTokenCount('completionTokens', input.usage.completionTokens);
  const price = priceFor(input.model, input.table, input.fallback);

  const usd =
    (promptTokens * price.prompt + completionTokens * price.completion) / COST_SCALE;
  return roundUsd(usd);
}
