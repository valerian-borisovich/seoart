/**
 * Общие типы, коды ошибок и класс `SafeFetchError` для SSRF-безопасного
 * HTTP-клиента (`safe-fetch`).
 *
 * Здесь нет логики запросов: только контракты (параметры запроса, форма
 * ответа, DNS-резолвер, зависимости транспорта) и единственная ошибка
 * клиента с фиксированным `code` и шаблонным сообщением.
 */

import type { LookupAddress } from 'node:dns';

/** Таймаут по умолчанию для всех вызовов, мс. */
export const DEFAULT_TIMEOUT_MS = 10_000;

/** Параметры одного запроса (без `redirect`/`signal` — они управляются здесь). */
export interface SafeFetchInit {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  /** Таймаут всей цепочки (включая редиректы), мс. По умолчанию 10_000. */
  readonly timeoutMs?: number;
  /** Сколько редиректов выполнить. По умолчанию 0 — 3xx возвращаем как есть. */
  readonly maxRedirects?: number;
  /** Лимит тела ответа в байтах. По умолчанию 1 МБ. */
  readonly maxBytes?: number;
}

/**
 * Минимальный `Response` на стороне потребителя: совместим с глобальным
 * `Response` (у него есть `status`/`ok`/`headers.get`/`text()`/`json()`),
 * поэтому моки `new Response(...)` продолжают подходить туда, где раньше
 * был `fetchImpl`.
 */
export interface SafeResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type SafeFetch = (rawUrl: string, init?: SafeFetchInit) => Promise<SafeResponse>;

/** Закреплённый адрес: что транспорт обязан использовать как IP. */
export interface DnsAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/** DNS-резолвер (по умолчанию — `node:dns/promises` `lookup` с `all: true`). */
export type DnsResolve = (hostname: string) => Promise<readonly LookupAddress[]>;

export type SafeFetchErrorCode = 'invalid_url' | 'blocked' | 'timeout' | 'network';

const SAFE_FETCH_MESSAGES: Record<SafeFetchErrorCode, string> = {
  invalid_url: 'invalid or unsupported URL',
  blocked: 'blocked: non-public address',
  timeout: 'request timed out',
  network: 'network error',
};

/** Единственная ошибка `safeFetch`: `code` фиксирован, текст — шаблонный. */
export class SafeFetchError extends Error {
  readonly code: SafeFetchErrorCode;

  constructor(code: SafeFetchErrorCode) {
    super(SAFE_FETCH_MESSAGES[code]);
    this.name = 'SafeFetchError';
    this.code = code;
  }
}

/** Сырой ответ транспорта: тело уже прочитано (с лимитом) как строка. */
export interface RawResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Тело превысило лимит: `body` — только прочитанный префикс. */
  readonly truncated: boolean;
  /** Уничтожить оставшееся соединение (вызывать, если тело не понадобится). */
  destroy(): void;
}

export interface SafeFetchDeps {
  readonly resolve?: DnsResolve;
  readonly request?: (url: URL, opts: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
    /** Закреплённый IP: DNS-резолв транспорта обязан его вернуть. */
    readonly pin: DnsAddress;
    readonly signal: AbortSignal;
    readonly maxBytes: number;
  }) => Promise<RawResponse>;
}
