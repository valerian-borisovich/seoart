/**
 * GET /api/auth/oauth/[provider]/callback — возврат провайдера с кодом.
 *
 * Порядок проверок здесь и есть вся безопасность ручки, поэтому он зафиксирован
 * комментариями: сначала отказ провайдера, затем одноразовость `state`, и только
 * потом наружные вызовы. Кто такой этот человек — решает `linkOAuthIdentity`
 * из `@seoart/auth` (reuse / link / create и два отказа), сессия выпускается тем
 * же `createSession`, что и после входа по паролю.
 *
 * Отказ = redirect 303 на `/login?oauth_error=<причина>` из whitelist'а:
 *   provider_declined       — человек нажал «отказать» у провайдера;
 *   invalid_state           — cookie нет, она просрочена или `state` не совпал;
 *   not_configured          — ключей провайдера нет (штатный dev-режим);
 *   email_not_verified / provider_email_unverified — так решил домен;
 *   generic                 — сеть, таймаут, чужой формат ответа.
 *
 * Ни токенов, ни кодов в логи и в сообщения не попадает: `code` и `access_token`
 * — материалы для одной попытки, по ним нельзя восстановить, кто входил.
 */

import {
  createSession,
  linkOAuthIdentity,
  parseOAuthProvider,
  type OAuthProvider,
} from '@seoart/auth';
import { getDb } from '@seoart/db';
import { AppError, getEnv } from '@seoart/shared';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import {
  decodeStatePayload,
  hasGitHubPublicEmail,
  loginErrorUrl,
  oauthClient,
  oauthCookieName,
  oauthErrorFromError,
  oauthRedirectUri,
  OAUTH_FETCH_TIMEOUT_MS,
  parseAccessToken,
  parseGitHubProfile,
  parseGoogleProfile,
  redirect303,
  safeNext,
  stateMatches,
  type OAuthClient,
  type OAuthProfile,
} from '@/lib/oauth-flow';
import { secureCookies } from '@/lib/cookie-security';
import { setSessionCookie } from '@/lib/session';

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';
const GITHUB_EMAILS_URL = 'https://api.github.com/user/emails';

/**
 * Заголовки GitHub: `Accept` обязывает ответить JSON (по умолчанию он отдаёт
 * form-urlencoded), а `User-Agent` требует api.github.com — без него 403.
 */
const GITHUB_HEADERS = { accept: 'application/json', 'user-agent': 'SEOArt' };

/** Провайдер из URL: неизвестный не должен дойти до запроса в базу. */
function providerFrom(raw: string): OAuthProvider | null {
  try {
    return parseOAuthProvider(raw);
  } catch {
    return null;
  }
}

/**
 * Отказ внешнего сервиса. Текст — только про нас: ответ провайдера сюда не
 * копируется, там чужие формулировки и иногда токены.
 */
function externalError(provider: OAuthProvider, message: string, cause?: unknown): AppError {
  return new AppError('external_service_error', message, {
    details: { provider },
    cause: cause === undefined ? undefined : String(cause),
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const { provider } = await context.params;
  const oauthProvider = providerFrom(provider);
  if (oauthProvider === null) {
    return redirect303(loginErrorUrl('generic'));
  }

  const query = request.nextUrl.searchParams;
  const env = getEnv();
  const cookieName = oauthCookieName(oauthProvider);
  const store = await cookies();
  const stored = store.get(cookieName)?.value;

  // Cookie одноразовая: снимаем её до всех проверок, чтобы отказ не оставил в
  // браузере состояние, которое можно переиграть.
  store.set(cookieName, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: secureCookies(env.APP_URL),
    maxAge: 0,
  });

  if (query.has('error')) {
    return redirect303(loginErrorUrl('provider_declined'));
  }

  const flow = decodeStatePayload(stored, new Date());
  if (flow === null || !stateMatches(flow.state, query.get('state'))) {
    return redirect303(loginErrorUrl('invalid_state'));
  }

  const code = query.get('code');
  if (code === null || code === '') {
    // Ни кода, ни отказа — провайдер ответил не по протоколу.
    return redirect303(loginErrorUrl('generic'));
  }

  const client = oauthClient(env, oauthProvider);
  if (client === null) {
    return redirect303(loginErrorUrl('not_configured'));
  }
  const redirectUri = oauthRedirectUri(env.APP_URL, oauthProvider);

  try {
    const profile =
      oauthProvider === 'google'
        ? await exchangeGoogle(oauthProvider, client, code, redirectUri, flow.verifier)
        : await exchangeGithub(oauthProvider, client, code, redirectUri, flow.verifier);

    if (profile.email === '') {
      // Привязываться не к чему: адреса, за который провайдер не поручился,
      // у нас нет и заводить по нему нечего.
      throw new AppError('forbidden', 'Провайдер не сообщил email', {
        details: { provider: oauthProvider, reason: 'provider_email_unverified' },
      });
    }

    const db = getDb();
    const linked = await linkOAuthIdentity(db, {
      provider: oauthProvider,
      providerUserId: profile.providerUserId,
      email: profile.email,
      emailVerified: profile.emailVerified,
      accountName: profile.accountName ?? undefined,
    });

    const session = await createSession(db, linked.userId);
    await setSessionCookie(session.token);

    return redirect303(safeNext(flow.next));
  } catch (error) {
    return redirect303(loginErrorUrl(oauthErrorFromError(error)));
  }
}

/**
 * Google: меняем код на токен (с `code_verifier` — той половиной PKCE, которую
 * не знает перехвативший код), затем читаем профиль с `sub`, `email` и
 * `email_verified`.
 */
async function exchangeGoogle(
  provider: OAuthProvider,
  client: OAuthClient,
  code: string,
  redirectUri: string,
  verifier: string | null,
): Promise<OAuthProfile> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: client.id,
    client_secret: client.secret,
    code,
    redirect_uri: redirectUri,
  });
  if (verifier !== null) {
    form.set('code_verifier', verifier);
  }

  const tokens = await fetchJson(provider, GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form,
  });

  const accessToken = parseAccessToken(tokens);
  if (accessToken === null) {
    throw externalError(provider, 'Google не выдал токен');
  }

  const profile = parseGoogleProfile(
    await fetchJson(provider, GOOGLE_USERINFO_URL, {
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
    }),
  );
  if (profile === null) {
    throw externalError(provider, 'Google не вернул профиль');
  }
  return profile;
}

/**
 * GitHub: обмен кода (с `code_verifier`, если он есть в cookie) и два чтения
 * профиля. PKCE GitHub Docs с 15.12.2026 рекомендует и для OAuth Apps, поэтому
 * отправляем его так же, как Google. Публичный адрес может быть скрыт
 * настройками — тогда берём подтверждённый основной из `/user/emails`.
 */
async function exchangeGithub(
  provider: OAuthProvider,
  client: OAuthClient,
  code: string,
  redirectUri: string,
  verifier: string | null,
): Promise<OAuthProfile> {
  const form = new URLSearchParams({
    client_id: client.id,
    client_secret: client.secret,
    code,
    redirect_uri: redirectUri,
  });
  if (verifier !== null) {
    form.set('code_verifier', verifier);
  }

  const tokens = await fetchJson(provider, GITHUB_TOKEN_URL, {
    method: 'POST',
    headers: { ...GITHUB_HEADERS, 'content-type': 'application/x-www-form-urlencoded' },
    body: form,
  });

  const accessToken = parseAccessToken(tokens);
  if (accessToken === null) {
    throw externalError(provider, 'GitHub не выдал токен');
  }

  const authorization = { authorization: `Bearer ${accessToken}` };
  const user = await fetchJson(provider, GITHUB_USER_URL, {
    headers: { ...GITHUB_HEADERS, ...authorization },
  });

  const emails = hasGitHubPublicEmail(user)
    ? null
    : await fetchJson(provider, GITHUB_EMAILS_URL, {
        headers: { ...GITHUB_HEADERS, ...authorization },
      });

  const profile = parseGitHubProfile(user, emails);
  if (profile === null) {
    throw externalError(provider, 'GitHub не вернул профиль');
  }
  return profile;
}

/**
 * Один запрос к провайдеру: таймаут обязателен, иначе висящее соединение
 * держит наш запрос, а человек стоит на «подождите».
 */
async function fetchJson(provider: OAuthProvider, url: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS) });
  } catch (error) {
    throw externalError(provider, 'Провайдер не ответил', error);
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw externalError(provider, `Провайдер ответил ${response.status}`);
  }
  return payload;
}
