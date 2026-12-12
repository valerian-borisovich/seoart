/**
 * Валидация артефактов пайплайна.
 *
 * `zod` в зависимостях `@seoart/agents` нет, и новой зависимости здесь не
 * появляется. Проверять артефакты при этом нужно: их приносят языковые
 * модели, а «почти JSON» от модели — штатный случай, а не исключение.
 *
 * Контракт намеренно совпадает с `StructuredSchema<T>` из `../llm` — объект
 * с методом `parse(data): T`. Значит одну и ту же схему можно передать и
 * в `generateStructured`, и на вход шага, и на выход из него. Два
 * дополнительных поля (`validate`, `optional`) нужны только внутренним
 * комбинаторам, чтобы в тексте ошибки был путь до проблемного поля;
 * структурную совместимость они не ломают.
 *
 * Правила, общие для всех схем:
 * - строки нормализуются (последовательности пробелов в один), кроме
 *   полей с `normalize: 'none'` — в них живут markdown и HTML;
 * - неизвестные ключи в объектах отбрасываются: наружу из шага уходит
 *   только описанная форма, а не всё, что добавила модель;
 * - отказ — `AppError` с кодом `validation_error` и путём до поля.
 */

import { AppError } from '@seoart/shared';

/** Проверенное значение; структурно совместимо с `StructuredSchema<T>`. */
export interface Schema<T> {
  /** Проверить значение, вернуть приведённый вид. */
  parse(data: unknown): T;
  /** То же, но с известным путём — для вложенных полей и понятных ошибок. */
  validate(data: unknown, path: string): T;
  /** `true` у схем, которым подходит `undefined` (поле необязательное). */
  readonly optional: boolean;
}

/** Выход схемы: `Output<typeof userSchema>` — тип, который она возвращает. */
export type Output<S> = S extends Schema<infer T> ? T : never;

/**
 * Формулировка типа объекта: поля, допускающие `undefined`, становятся
 * необязательными, остальные обязательны. Иначе каждый конструктор артефакта
 * был бы вынужден писать `: undefined` руками.
 */
type OptionalKeys<Shape> = {
  [K in keyof Shape]: undefined extends Output<Shape[K]> ? K : never;
}[keyof Shape];

type RequiredKeys<Shape> = Exclude<keyof Shape, OptionalKeys<Shape>>;

/** Привести пересечение типов к одному читаемому объекту в подсказках IDE. */
type Flatten<T> = { [K in keyof T]: T[K] };

export type ObjectOutput<Shape extends Record<string, Schema<unknown>>> = Flatten<
  { [K in RequiredKeys<Shape>]: Output<Shape[K]> } & {
    [K in OptionalKeys<Shape>]?: Output<Shape[K]>;
  }
>;

function typeName(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

function reject(path: string, expected: string, data: unknown, reason?: string): never {
  throw new AppError('validation_error', `Артефакт не прошёл проверку: ${path}`, {
    details: { path, expected, got: typeName(data), ...(reason === undefined ? {} : { reason }) },
  });
}

function tooShort(path: string, limit: number, actual: number): never {
  throw new AppError('validation_error', `Поле короче допустимого: ${path}`, {
    details: { path, min: limit, length: actual },
  });
}

function tooLong(path: string, limit: number, actual: number): never {
  throw new AppError('validation_error', `Поле длиннее допустимого: ${path}`, {
    details: { path, max: limit, length: actual },
  });
}

function outOfRange(path: string, value: number, min?: number, max?: number): never {
  throw new AppError('validation_error', `Значение вне диапазона: ${path}`, {
    details: { path, value, min: min ?? null, max: max ?? null },
  });
}

/** Создать схему из функции проверки. Точка расширения для своих правил. */
export function defineSchema<T>(
  validate: (data: unknown, path: string) => T,
  options: { readonly optional?: boolean } = {},
): Schema<T> {
  return {
    parse: (data: unknown): T => validate(data, '$'),
    validate,
    optional: options.optional === true,
  };
}

export interface StringRules {
  /** Минимальная длина после нормализации. */
  readonly minLength?: number;
  /** Максимальная длина после нормализации. */
  readonly maxLength?: number;
  /**
   * Как нормализовать пробелы: `'inline'` (по умолчанию) сводит переносы
   * к пробелам — так заголовки и сниппеты не разъезжаются по строкам;
   * `'none'` только обрезает концы — для markdown и HTML.
   */
  readonly normalize?: 'inline' | 'none';
}

export function stringSchema(rules: StringRules = {}): Schema<string> {
  return defineSchema((data, path) => {
    if (typeof data !== 'string') {
      reject(path, 'string', data);
    }
    const normalize = rules.normalize ?? 'inline';
    const value = normalize === 'inline' ? data.replace(/\s+/g, ' ').trim() : data.trim();
    if (rules.minLength !== undefined && value.length < rules.minLength) {
      tooShort(path, rules.minLength, value.length);
    }
    if (rules.maxLength !== undefined && value.length > rules.maxLength) {
      tooLong(path, rules.maxLength, value.length);
    }
    return value;
  });
}

export interface NumberRules {
  readonly integer?: boolean;
  readonly min?: number;
  readonly max?: number;
}

export function numberSchema(rules: NumberRules = {}): Schema<number> {
  return defineSchema((data, path) => {
    if (typeof data !== 'number' || !Number.isFinite(data)) {
      reject(path, 'number', data);
    }
    if (rules.integer === true && !Number.isInteger(data)) {
      reject(path, 'integer', data);
    }
    if (rules.min !== undefined && data < rules.min) {
      outOfRange(path, data, rules.min, rules.max);
    }
    if (rules.max !== undefined && data > rules.max) {
      outOfRange(path, data, rules.min, rules.max);
    }
    return data;
  });
}

export function booleanSchema(): Schema<boolean> {
  return defineSchema((data, path) => {
    if (typeof data !== 'boolean') {
      reject(path, 'boolean', data);
    }
    return data;
  });
}

/** Значение из замкнутого списка. */
export function enumSchema<const Values extends readonly string[]>(
  values: Values,
): Schema<Values[number]> {
  return defineSchema((data, path) => {
    if (typeof data !== 'string' || !values.includes(data)) {
      reject(path, `одно из: ${values.join(', ')}`, data);
    }
    return data as Values[number];
  });
}

export interface ArrayRules {
  readonly minItems?: number;
}

export function arraySchema<T>(item: Schema<T>, rules: ArrayRules = {}): Schema<T[]> {
  return defineSchema((data, path) => {
    if (!Array.isArray(data)) {
      reject(path, 'array', data);
    }
    if (rules.minItems !== undefined && data.length < rules.minItems) {
      tooShort(path, rules.minItems, data.length);
    }
    return data.map((entry, index) => item.validate(entry, `${path}[${String(index)}]`));
  });
}

/**
 * Необязательное поле: `undefined` и `null` приходят как `undefined`.
 * `null` считаем «значения нет» намеренно: языковые модели вставляют `null`
 * в пропущенные поля JSON, и ронять из-за этого шаг нельзя.
 */
export function optionalSchema<T>(inner: Schema<T>): Schema<T | undefined> {
  return defineSchema(
    (data, path) => (data === undefined || data === null ? undefined : inner.validate(data, path)),
    { optional: true },
  );
}

/** Строка, которая является адресом `http(s)`; наружу уходит нормализованная. */
export function httpUrlSchema(): Schema<string> {
  return defineSchema((data, path) => {
    if (typeof data !== 'string') {
      reject(path, 'string', data);
    }
    let url: URL;
    try {
      url = new URL(data.trim());
    } catch {
      reject(path, 'абсолютный http(s) URL', data, 'не разбирается');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      reject(path, 'абсолютный http(s) URL', data, url.protocol);
    }
    return url.toString();
  });
}

export type Shape = Record<string, Schema<unknown>>;

/**
 * Объект с известными полями. Неизвестные ключи отбрасываются, отсутствующие
 * необязательные поля не создаются.
 */
export function objectSchema<S extends Shape>(shape: S): Schema<ObjectOutput<S>> {
  return defineSchema((data, path) => {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      reject(path, 'object', data);
    }
    const source = data as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(shape)) {
      const fieldPath = path === '$' ? key : `${path}.${key}`;
      const value = source[key];
      if (value === undefined && field.optional) {
        continue;
      }
      result[key] = field.validate(value, fieldPath);
    }
    return result as ObjectOutput<S>;
  });
}
