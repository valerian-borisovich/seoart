/**
 * HTTP-обвязка входа через провайдера: `?next=`, state и PKCE, значение cookie,
 * адреса authorize-запросов и разбор JSON-ответов Google и GitHub.
 *
 * Домен (чем ответ провайдера является для нас — `linkOAuthIdentity`) живёт в
 * `@seoart/auth`. Здесь только то, что в домен перенести нельзя: URL-строки,
 * одноразовые секреты и чужие ответы. Функции чистые — ни базы, ни cookie, ни
 * fetch; время, как и всё остальное, приходит аргументом, поэтому просроченную
 * cookie видно тестом, не дожидаясь десяти минут.
 *
 * Что именно здесь защищено:
 *   open redirect — возврат браузера на чужой сайт через `?next=`;
 *   CSRF (подсовывание чужого `code`) — сверкой `state` из cookie;
 *   перехват кода — PKCE (proof key for code exchange: провайдеру уходит
 *                    SHA-256 от случайной строки, а при обмене — сама строка,
 *                    так украденный код бесполезен без неё).
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import type { OAuthProvider } from '@seoart/auth';
import { toAppError, type Env } from '@seoart/shared';

/** Куда уходим, когда `?next=` отсутствует или не выдержал проверку. */
export const DEFAULT_NEXT = '/app';

/**
 * Срок cookie с `state`: один переход «мы → провайдер → мы» плюс время, пока
 * человек выбирает аккаунт на странице провайдера.
 */
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

/**
 * Таймаут наружных вызовов: без него висящий коннект держит запрос целиком.
 *
 * 15 с, а не плотные 8: живой обмен кода Google 15.12.2026 один раз уложился
 * ровно в 8,0 с и сорвался по таймауту, второй заход прошёл — то есть нормальная
 * латентность провайдера иногда упирается в прошлый порог. 15 с оставляют запас
 * и всё ещё заметно короче, чем «страница висит».
 */
export const OAUTH_FETCH_TIMEOUT_MS = 15_000;

/**
 * Причины отказа, которые понимает `?oauth_error=` на `/login`. Список замкнутый:
 * он же — набор ключей `auth.login.oauthErrors` в обоих словарях.
 */
export const OAUTH_ERROR_REASONS = [
  'email_not_verified',
  'provider_email_unverified',
  'invalid_state',
  'provider_declined',
  'not_configured',
  'generic',
] as const;

export type OAuthErrorReason = (typeof OAUTH_ERROR_REASONS)[number];

/**
 * Локальный путь нашего сайта: один ведущий слэш, и внутри ни обратного слэша.
 *
 * Почему так строго: `//evil.com` браузер читает как протокол чужого сайта, а
 * `/\evil.com` — то же самое после нормализации; `https://evil` и `javascript:`
 * отсекает требование ведущего `/`.
 */
const LOCAL_PATH = /^\/(?!\/|\\)[^\\]*$/;

/**
 * Управляющие символы, CRLF в том числе: значение пойдёт в заголовок `Location`,
 * а перевод строки там — это инъекция ещё одного заголовка ответа.
 *
 * Проверка циклом, а не регуляркой: `no-control-regex` права — диапазоном
 * `\x00-\x1f` в шаблоне легко зацепить то, что должно было остаться.
 */
function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Проверенный адрес возврата. Всё, что не началось с одного `/`, — `DEFAULT_NEXT`:
 * мы не уводим человека на чужой домен, даже если он пришёл по такой ссылке.
 */
export function safeNext(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) {
    return DEFAULT_NEXT;
  }
  if (!LOCAL_PATH.test(raw) || hasControlChars(raw)) {
    return DEFAULT_NEXT;
  }
  return raw;
}

/**
 * Причина отказа из строки запроса: наружу уходит только своя, whitelist'овая.
 * Иначе чужой текст попал бы в URL и в интерфейс, а набор фраз на `/login`
 * перестал бы соответствовать словарям.
 */
export function oauthError(raw: string | null | undefined): OAuthErrorReason {
  if (raw === null || raw === undefined) {
    return 'generic';
  }
  return (OAUTH_ERROR_REASONS as readonly string[]).includes(raw)
    ? (raw as OAuthErrorReason)
    : 'generic';
}

/**
 * Причина из исключения: `linkOAuthIdentity` кладёт её в `details.reason`.
 * Остальные отказы (`conflict`, таймаут сети, чужой стек) — `generic`, чтобы
 * человек не читал текст, который для него не писался.
 */
export function oauthErrorFromError(error: unknown): OAuthErrorReason {
  const details: unknown = toAppError(error).details;
  if (typeof details !== 'object' || details === null) {
    return 'generic';
  }
  const reason: unknown = (details as { reason?: unknown }).reason;
  return typeof reason === 'string' ? oauthError(reason) : 'generic';
}

/**
 * Redirect 303 с относительным адресом — тот же ответ, что ставят ручки входа
 * (`auth-request.ts`). 303 выбран вместо 302: метод перехода всегда становится
 * GET, и ответ не оседает в кэше браузера, где позже превратился бы в «ссылка
 * устарела» с уже сожжённым `state`.
 */
export function redirect303(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

/**
 * `/login?oauth_error=<причина>` — отказ OAuth всегда ведёт на форму входа.
 *
 * Причина проходит через `oauthError`, поэтому в URL физически не может
 * оказаться текст, которого нет в словарях.
 */
export function loginErrorUrl(reason: string): string {
  const url = new URL('/login', 'http://placeholder');
  url.searchParams.set('oauth_error', oauthError(reason));
  return `${url.pathname}${url.search}`;
}

/** 32 крипто-байта: и `state`, и PKCE-verifier. */
const SECRET_BYTES = 32;

/** Одноразовый `state`: отличает наш переход от подставленного чужого. */
export function makeOAuthState(): string {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

/** Случайная строка PKCE: её хеш уходит провайдеру, она сама — только в обмене. */
export function makePkceVerifier(): string {
  return randomBytes(SECRET_BYTES).toString('base64url');
}

/** PKCE challenge по S256: base64url от SHA-256 верификатора. */
export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

/**
 * Сравнение `state` из cookie и из возврата провайдера.
 *
 * `timingSafeEqual` вместо `===`: длина у значения всегда наша (base64url от
 * 32 байт), а обычное сравнение останавливается на первом несовпадении и по
 * времени выдаёт, сколько символов угадано.
 */
export function stateMatches(cookieState: string, returnedState: string | null): boolean {
  if (returnedState === null || returnedState.length !== cookieState.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(cookieState, 'utf8'), Buffer.from(returnedState, 'utf8'));
}

/** Что лежит в cookie между `start` и `callback`. */
export interface OAuthStatePayload {
  readonly state: string;
  /** PKCE-verifier для обоих провайдеров; `null` — в cookie его нет (битая или старая). */
  readonly verifier: string | null;
  /** Уже проверенный `safeNext` — при возврате перепроверяем ещё раз. */
  readonly next: string;
  /** ISO-строка: Date в cookie не положить, а проверять срок надо честно. */
  readonly expiresAt: string;
}

/**
 * Значение cookie: JSON в base64url.
 *
 * Base64url — потому что в значении cookie нельзя `{}"` и `,` (RFC 6265), а
 * `state` с верификатором и так только для нас.
 */
export function encodeStatePayload(payload: OAuthStatePayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Читать cookie: форму проверяем вручную (zod в `apps/web` не подключён), срок —
 * против переданного `now`. `null` — cookie нет, она битая или она просрочена;
 * для вызывающего это одно и то же: `invalid_state`.
 */
export function decodeStatePayload(
  raw: string | null | undefined,
  now: Date,
): OAuthStatePayload | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }

  const parsed: unknown = parseJson(Buffer.from(raw, 'base64url').toString('utf8'));
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }

  const value = parsed as Partial<OAuthStatePayload>;
  if (typeof value.state !== 'string' || value.state === '') {
    return null;
  }
  if (typeof value.expiresAt !== 'string') {
    return null;
  }

  const expiresAt = Date.parse(value.expiresAt);
  if (Number.isNaN(expiresAt) || expiresAt <= now.getTime()) {
    return null;
  }

  return {
    state: value.state,
    verifier: typeof value.verifier === 'string' && value.verifier !== '' ? value.verifier : null,
    next: typeof value.next === 'string' ? value.next : DEFAULT_NEXT,
    expiresAt: value.expiresAt,
  };
}

/** JSON без броска: битое значение cookie — это отказ, а не 500. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Имя cookie потока: на каждый провайдер своё, параллельные входы не мешают. */
export function oauthCookieName(provider: OAuthProvider): string {
  return `seoart_oauth_${provider}`;
}

/** Часть окружения, которую читают OAuth-ручки. */
export type OAuthEnv = Pick<
  Env,
  'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET' | 'GITHUB_CLIENT_ID' | 'GITHUB_CLIENT_SECRET'
>;

export interface OAuthClient {
  readonly id: string;
  readonly secret: string;
}

/**
 * Ключи провайдера из окружения; `null` — настроено не всё.
 *
 * Ручки отвечают по этому ответу `not_configured`: приложение заводит четыре
 * optional-переменные и без них живёт, поэтому «ключей нет» — штатный режим,
 * а не авария.
 */
export function oauthClient(env: OAuthEnv, provider: OAuthProvider): OAuthClient | null {
  const pair = provider === 'google'
    ? { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET }
    : { id: env.GITHUB_CLIENT_ID, secret: env.GITHUB_CLIENT_SECRET };

  if (pair.id === undefined || pair.secret === undefined) {
    return null;
  }
  return { id: pair.id, secret: pair.secret };
}

/**
 * `redirect_uri` провайдера: адрес строим из `APP_URL`, а не из заголовка
 * `Host` — иначе подделанный `Host` уехал бы в Google как наш адрес и вернул
 * код на чужую страницу.
 */
export function oauthRedirectUri(appUrl: string, provider: OAuthProvider): string {
  const url = new URL(`/api/auth/oauth/${provider}/callback`, appUrl);
  return url.toString().replace(/\/$/, '');
}

export interface AuthorizeUrlArgs {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  /** PKCE-verifier: обоим провайдерам шлём его SHA-256 (S256), сам он — только в обмене. */
  readonly verifier: string | null;
  /**
   * Адрес возврата. В URL провайдера он НЕ попадает: внутренний путь не должен
   * утекать к третьей стороне, а чужой `?next=` не должен возвращаться оттуда
   * уже «проверенным» — его держит наша cookie.
   */
  readonly next?: string;
}

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';

/**
 * Ссылка, на которую уходим от `GET /api/auth/oauth/[provider]`.
 *
 * Google: обычный OIDC-консенс (`prompt=select_account` — не подставлять молча
 * аккаунт, под которым человек уже сидит в браузере).
 * GitHub: OAuth App (не GitHub App), `scope=user:email` — читаем подтверждённый
 * адрес. `response_type` GitHub не требует: у него это единственно возможный
 * режим, и параметр в URL считается лишним.
 *
 * PKCE по S256 уходит обоим провайдерам. GitHub раньше считался тем, кто его
 * не принимает, — GitHub Docs от 15.12.2026 помечает `code_challenge` и
 * `code_challenge_method=S256` как «Strongly recommended» именно для OAuth Apps
 * (а `code_verifier` — на ответном обмене кода), так что прежний отказ устарел.
 */
export function authorizeUrl(provider: OAuthProvider, args: AuthorizeUrlArgs): string {
  const url = new URL(provider === 'google' ? GOOGLE_AUTHORIZE_URL : GITHUB_AUTHORIZE_URL);
  url.searchParams.set('client_id', args.clientId);
  url.searchParams.set('redirect_uri', args.redirectUri);
  url.searchParams.set('state', args.state);

  if (provider === 'github') {
    url.searchParams.set('scope', 'user:email');
  } else {
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('prompt', 'select_account');
  }

  if (args.verifier !== null) {
    url.searchParams.set('code_challenge', pkceChallenge(args.verifier));
    url.searchParams.set('code_challenge_method', 'S256');
  }
  return url.toString();
}

/**
 * Ответ провайдера, приведённый к четырём полям, которых хватает домену.
 * Разбор чужого JSON вынесен из route handler'а, чтобы его было видно тестом:
 * живых запросов к Google и GitHub в тестах нет и быть не должно.
 */
export interface OAuthProfile {
  /** `sub` у Google, `id` у GitHub — стабильный id человека у провайдера. */
  readonly providerUserId: string;
  /** Пустая строка — провайдер не дал адреса: входить не по чему. */
  readonly email: string;
  /** Поручился ли провайдер, что адрес его. */
  readonly emailVerified: boolean;
  readonly accountName: string | null;
}

/** Строковое поле ответа; всё остальное (число, объект, отсутствие) — `null`. */
function readString(source: unknown, key: string): string | null {
  if (typeof source !== 'object' || source === null) {
    return null;
  }
  const value: unknown = (source as Record<string, unknown>)[key];
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Логическое поле ответа: отсутствие или строка «true» — это не `true`. */
function readBoolean(source: unknown, key: string): boolean {
  if (typeof source !== 'object' || source === null) {
    return false;
  }
  return (source as Record<string, unknown>)[key] === true;
}

/** `access_token` из ответа обмена кода. `null` — провайдер отказал или ответил не JSON. */
export function parseAccessToken(json: unknown): string | null {
  return readString(json, 'access_token');
}

/**
 * Профиль Google (`oauth2/v3/userinfo`). `null` — ответа нет вовсе: нет `sub`,
 * по которому мы привязываем человека.
 *
 * `email_verified` Google отдаёт булем; адреса он подтверждает сам, поэтому
 * значение из ответа и идёт в домен без наших домыслов.
 */
export function parseGoogleProfile(json: unknown): OAuthProfile | null {
  const subject = readString(json, 'sub');
  if (subject === null) {
    return null;
  }
  return {
    providerUserId: subject,
    email: (readString(json, 'email') ?? '').toLowerCase(),
    emailVerified: readBoolean(json, 'email_verified'),
    accountName: readString(json, 'name'),
  };
}

/**
 * Профиль GitHub: `/user` плюс `/user/emails`, когда публичного адреса нет.
 * `null` — ответа нет вовсе: нет числового `id`.
 *
 * Публичный `email` в `/user` GitHub берёт из подтверждённых адресов, поэтому
 * он считается подтверждённым. Если поля нет (адрес скрыт в настройках), берём
 * основной подтверждённый из `/user/emails`; нет и его — оставляем пустой email,
 * и ручка отвечает `provider_email_unverified`.
 */
export function parseGitHubProfile(user: unknown, emails: unknown): OAuthProfile | null {
  const providerUserId = readGitHubId(user);
  if (providerUserId === null) {
    return null;
  }

  const publicEmail = readString(user, 'email');
  const hiddenEmail = publicEmail === null ? readPrimaryGitHubEmail(emails) : null;
  const email = publicEmail ?? hiddenEmail ?? '';

  return {
    providerUserId,
    email: email.toLowerCase(),
    emailVerified: email !== '',
    accountName: readString(user, 'name') ?? readString(user, 'login'),
  };
}

/** `id` у GitHub число, но ответ приходит как JSON — приводим к строке. */
function readGitHubId(user: unknown): string | null {
  if (typeof user !== 'object' || user === null) {
    return null;
  }
  const id: unknown = (user as Record<string, unknown>).id;
  if (typeof id === 'number' && Number.isFinite(id)) {
    return String(id);
  }
  return readString(user, 'id');
}

/** Основной подтверждённый адрес из `/user/emails`; `null` — такого нет. */
function readPrimaryGitHubEmail(emails: unknown): string | null {
  if (!Array.isArray(emails)) {
    return null;
  }
  for (const entry of emails) {
    const verified = readBoolean(entry, 'verified');
    const primary = readBoolean(entry, 'primary');
    const email = readString(entry, 'email');
    if (verified && primary && email !== null) {
      return email;
    }
  }
  return null;
}

/**
 * Есть ли у пользователя публичный адрес: если нет, ручке придётся сходить за
 * `/user/emails` — лишний запрос там, где он не нужен, нам не нужен.
 */
export function hasGitHubPublicEmail(user: unknown): boolean {
  return readString(user, 'email') !== null;
}

