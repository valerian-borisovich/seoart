/**
 * Типизированные ошибки приложения.
 *
 * Правило: доменная ошибка — это не строка, а `AppError` с кодом из замкнутого
 * списка. Код определяет HTTP-статус ответа и то, что делать вызывающему коду
 * (показать форму, перелогинить, уйти в очередь повторных попыток).
 */

/** Коды ошибок приложения — замкнутый список, наружу отдаём только их. */
export const APP_ERROR_CODES = [
  'validation_error',
  'unauthorized',
  'email_not_verified',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'insufficient_credits',
  'plan_limit_reached',
  'external_service_error',
  'internal_error',
] as const;

export type AppErrorCode = (typeof APP_ERROR_CODES)[number];

/** HTTP-статусы, которые соответствуют кодам ошибок. */
export type AppHttpStatus = 400 | 401 | 402 | 403 | 404 | 409 | 429 | 500 | 502;

/** Соответствие «код ошибки → HTTP-статус». */
export const APP_ERROR_HTTP_STATUS: Readonly<Record<AppErrorCode, AppHttpStatus>> = {
  validation_error: 400,
  unauthorized: 401,
  email_not_verified: 403,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  insufficient_credits: 402,
  plan_limit_reached: 403,
  external_service_error: 502,
  internal_error: 500,
};

export interface AppErrorOptions {
  /** Дополнительно про контекст ошибки: id сущности, лимит, имя поля. */
  readonly details?: unknown;
  /** Первопричина — исходная ошибка или текст, который не отдаём клиенту. */
  readonly cause?: unknown;
}

/** Форма ошибки для ответа по HTTP и для логов в JSON. */
export interface AppErrorJson {
  readonly error: {
    readonly code: AppErrorCode;
    readonly message: string;
    readonly details?: unknown;
  };
}

/**
 * Ошибка приложения. `instanceof` работает и после сборки в ES-модули:
 * prototype chain выставляем явно, иначе на части таргетов `Error` «съедает»
 * наследника и `instanceof AppError` даёт false.
 */
export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly httpStatus: AppHttpStatus;
  readonly details?: unknown;

  constructor(code: AppErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = APP_ERROR_HTTP_STATUS[code];
    this.details = options.details;
  }

  /** Сериализация для ответа клиенту: `details` только если он задан. */
  toJSON(): AppErrorJson {
    const { code, message, details } = this;
    if (details === undefined) {
      return { error: { code, message } };
    }
    return { error: { code, message, details } };
  }
}

/** Узкий тип-стражок: ловит именно наши ошибки, чужие — нет. */
export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/**
 * Привести что угодно из `catch` к `AppError`.
 * Свою ошибку возвращаем как есть, чужую прячем за `internal_error`,
 * чтобы наружу не утекли детали стека и строки драйверов.
 */
export function toAppError(value: unknown): AppError {
  if (isAppError(value)) {
    return value;
  }
  if (value instanceof Error) {
    return new AppError('internal_error', 'Внутренняя ошибка', {
      cause: `${value.name}: ${value.message}`,
    });
  }
  return new AppError('internal_error', 'Внутренняя ошибка', { cause: String(value) });
}
