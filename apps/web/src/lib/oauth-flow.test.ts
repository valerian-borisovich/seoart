/**
 * Тесты чистых хелперов OAuth-потока.
 *
 * Сети здесь нет намеренно: Google и GitHub отвечают живым запросом, который
 * невозможно воспроизвести в CI, а разбирать их ответы мы учимся на фиксированных
 * JSON — ровно таких, какие они отдают на самом деле.
 */

import { describe, expect, it } from 'vitest';
import { AppError } from '@seoart/shared';

import {
  authorizeUrl,
  decodeStatePayload,
  DEFAULT_NEXT,
  encodeStatePayload,
  hasGitHubPublicEmail,
  loginErrorUrl,
  makeOAuthState,
  makePkceVerifier,
  oauthClient,
  oauthCookieName,
  oauthError,
  oauthErrorFromError,
  oauthRedirectUri,
  OAUTH_FETCH_TIMEOUT_MS,
  OAUTH_STATE_TTL_SECONDS,
  parseAccessToken,
  parseGitHubProfile,
  parseGoogleProfile,
  pkceChallenge,
  redirect303,
  safeNext,
  stateMatches,
  type OAuthEnv,
} from './oauth-flow';

describe('safeNext — защита от open redirect', () => {
  it('не выпускает на чужой домен', () => {
    expect(safeNext('//evil.com')).toBe(DEFAULT_NEXT);
    expect(safeNext('https://evil.com')).toBe(DEFAULT_NEXT);
    expect(safeNext('http://evil.com/app')).toBe(DEFAULT_NEXT);
    expect(safeNext('/\\evil.com')).toBe(DEFAULT_NEXT);
    expect(safeNext('\\\\evil.com')).toBe(DEFAULT_NEXT);
    expect(safeNext('evil.com/app')).toBe(DEFAULT_NEXT);
    expect(safeNext('javascript:alert(1)')).toBe(DEFAULT_NEXT);
    expect(safeNext(' /app/projects')).toBe(DEFAULT_NEXT);
  });

  it('не пропускает перевод строки в заголовке Location', () => {
    expect(safeNext('/app\r\nSet-Cookie: session=steal')).toBe(DEFAULT_NEXT);
    expect(safeNext('/app\nX-Injected: 1')).toBe(DEFAULT_NEXT);
    expect(safeNext('/app\ttail')).toBe(DEFAULT_NEXT);
  });

  it('ничего нет — на кабинет', () => {
    expect(safeNext(null)).toBe(DEFAULT_NEXT);
    expect(safeNext(undefined)).toBe(DEFAULT_NEXT);
    expect(safeNext('')).toBe(DEFAULT_NEXT);
  });

  it('свои пути оставляет как есть, с запросом и якорем', () => {
    expect(safeNext('/app')).toBe('/app');
    expect(safeNext('/app/projects?id=12&tab=posts')).toBe('/app/projects?id=12&tab=posts');
    expect(safeNext('/login?next=/app')).toBe('/login?next=/app');
    expect(safeNext('/app#result')).toBe('/app#result');
    expect(safeNext('/')).toBe('/');
  });
});

describe('oauthError — whitelist причин', () => {
  it('пропускает только шесть своих', () => {
    const own = [
      'email_not_verified',
      'provider_email_unverified',
      'invalid_state',
      'provider_declined',
      'not_configured',
      'generic',
    ];
    for (const reason of own) {
      expect(oauthError(reason)).toBe(reason);
    }
  });

  it('чужое и пустое сводит к generic', () => {
    expect(oauthError('delete_account')).toBe('generic');
    expect(oauthError('')).toBe('generic');
    expect(oauthError(null)).toBe('generic');
    expect(oauthError(undefined)).toBe('generic');
  });

  it('читает причину из details доменной ошибки', () => {
    const error = new AppError('forbidden', 'нужно подтвердить email', {
      details: { provider: 'google', reason: 'email_not_verified' },
    });
    expect(oauthErrorFromError(error)).toBe('email_not_verified');
  });

  it('без причины и для чужих исключений — generic', () => {
    expect(oauthErrorFromError(new AppError('conflict', 'email занят'))).toBe('generic');
    expect(oauthErrorFromError(new AppError('forbidden', 'чужая причина', {
      details: { reason: 'do_not_panic' },
    }))).toBe('generic');
    expect(oauthErrorFromError(new Error('boom'))).toBe('generic');
    expect(oauthErrorFromError('string')).toBe('generic');
  });
});

describe('state и PKCE', () => {
  it('state и verifier — по 32 байта в base64url и каждый раз новые', () => {
    const state = makeOAuthState();
    const verifier = makePkceVerifier();

    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(makeOAuthState()).not.toBe(state);
    expect(makePkceVerifier()).not.toBe(verifier);
  });

  it('challenge — S256 от верификатора и он стабилен', () => {
    const verifier = makePkceVerifier();
    expect(pkceChallenge(verifier)).toBe(pkceChallenge(verifier));
    expect(pkceChallenge(verifier)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkceChallenge(verifier)).not.toBe(verifier);
  });

  // Вектор из RFC 7636, приложение B: так проверяют себя все реализации PKCE.
  it('challenge совпадает с эталоном RFC 7636', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('state сверяется целиком и не падает на чужой длине', () => {
    const state = makeOAuthState();
    expect(stateMatches(state, state)).toBe(true);
    expect(stateMatches(state, `${state}x`)).toBe(false);
    expect(stateMatches(state, state.slice(0, -1))).toBe(false);
    expect(stateMatches(state, null)).toBe(false);
    expect(stateMatches(state, '')).toBe(false);
  });
});

describe('cookie потока', () => {
  const now = new Date('2026-12-13T10:00:00.000Z');

  it('имя cookie — по провайдеру', () => {
    expect(oauthCookieName('google')).toBe('seoart_oauth_google');
    expect(oauthCookieName('github')).toBe('seoart_oauth_github');
  });

  it('значение переживает поездку туда и обратно', () => {
    const payload = {
      state: makeOAuthState(),
      verifier: makePkceVerifier(),
      next: '/app/projects?id=1',
      expiresAt: new Date(now.getTime() + 600_000).toISOString(),
    };
    expect(decodeStatePayload(encodeStatePayload(payload), now)).toEqual(payload);
  });

  it('verifier отсутствует — его нет и после чтения', () => {
    const encoded = encodeStatePayload({
      state: 'state-1',
      verifier: null,
      next: '/app',
      expiresAt: new Date(now.getTime() + 600_000).toISOString(),
    });
    expect(decodeStatePayload(encoded, now)?.verifier).toBeNull();
  });

  it('просроченное, пустое и битое — null', () => {
    const encoded = encodeStatePayload({
      state: 'state-1',
      verifier: null,
      next: '/app',
      expiresAt: new Date(now.getTime() + 600_000).toISOString(),
    });

    expect(decodeStatePayload(encoded, new Date(now.getTime() + 601_000))).toBeNull();
    expect(decodeStatePayload(null, now)).toBeNull();
    expect(decodeStatePayload(undefined, now)).toBeNull();
    expect(decodeStatePayload('', now)).toBeNull();
    expect(decodeStatePayload('не-base64-и-не-json', now)).toBeNull();
    expect(decodeStatePayload(Buffer.from('{"state":""}', 'utf8').toString('base64url'), now)).toBeNull();
    expect(decodeStatePayload(Buffer.from('{"state":"a","expiresAt":"вчера"}', 'utf8').toString('base64url'), now)).toBeNull();
  });
});

describe('ключи провайдера и адреса', () => {
  const env: OAuthEnv = {
    GOOGLE_CLIENT_ID: 'example-apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'not-a-secret',
    GITHUB_CLIENT_ID: 'example-oauth-app',
    GITHUB_CLIENT_SECRET: 'not-a-secret-either',
  };

  it('полная пара есть — возвращаем её', () => {
    expect(oauthClient(env, 'google')).toEqual({
      id: 'example-apps.googleusercontent.com',
      secret: 'not-a-secret',
    });
    expect(oauthClient(env, 'github')).toEqual({
      id: 'example-oauth-app',
      secret: 'not-a-secret-either',
    });
  });

  it('не хватает любой половины — провайдер не настроен', () => {
    expect(oauthClient({ ...env, GOOGLE_CLIENT_SECRET: undefined }, 'google')).toBeNull();
    expect(oauthClient({ ...env, GITHUB_CLIENT_ID: undefined }, 'github')).toBeNull();
    expect(oauthClient({}, 'google')).toBeNull();
  });

  it('redirect_uri строим из APP_URL, хвостовой слэш не удваивается', () => {
    expect(oauthRedirectUri('http://localhost:3000', 'google')).toBe(
      'http://localhost:3000/api/auth/oauth/google/callback',
    );
    expect(oauthRedirectUri('https://seoart.com/', 'github')).toBe(
      'https://seoart.com/api/auth/oauth/github/callback',
    );
  });
});

describe('authorizeUrl', () => {
  const base = {
    clientId: 'client-id',
    redirectUri: 'http://localhost:3000/api/auth/oauth/google/callback',
    state: 'state-1',
    verifier: 'verifier-1',
    next: '/app/projects?id=1',
  };

  it('Google: OIDC-консенс с PKCE по S256', () => {
    const url = new URL(authorizeUrl('google', base));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('client_id')).toBe('client-id');
    expect(url.searchParams.get('redirect_uri')).toBe(base.redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(pkceChallenge('verifier-1'));
  });

  it('GitHub: scope, state и PKCE по S256 — как у Google', () => {
    const url = new URL(authorizeUrl('github', { ...base, redirectUri: 'x' }));
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('scope')).toBe('user:email');
    expect(url.searchParams.get('state')).toBe('state-1');
    expect(url.searchParams.get('client_id')).toBe('client-id');
    expect(url.searchParams.get('code_challenge')).toBe(pkceChallenge('verifier-1'));
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.has('response_type')).toBe(false);
  });

  it('GitHub без verifier — PKCE-параметров в адресе нет', () => {
    const url = new URL(authorizeUrl('github', { ...base, verifier: null }));
    expect(url.searchParams.has('code_challenge')).toBe(false);
    expect(url.searchParams.has('code_challenge_method')).toBe(false);
    // Остальное не поехало: отказ по верификатору не должен ломать сам переход.
    expect(url.searchParams.get('scope')).toBe('user:email');
    expect(url.searchParams.get('state')).toBe('state-1');
  });

  it('Google без verifier — тоже без PKCE, консенс на месте', () => {
    const url = new URL(authorizeUrl('google', { ...base, verifier: null }));
    expect(url.searchParams.has('code_challenge')).toBe(false);
    expect(url.searchParams.get('prompt')).toBe('select_account');
    expect(url.searchParams.get('response_type')).toBe('code');
  });

  it('PKCE у обоих провайдеров — один и тот же challenge на один verifier', () => {
    const challenges = (['google', 'github'] as const).map(
      (provider) => new URL(authorizeUrl(provider, base)).searchParams.get('code_challenge'),
    );
    expect(challenges).toEqual([pkceChallenge('verifier-1'), pkceChallenge('verifier-1')]);
  });

  it('внутренний next не уезжает к провайдеру', () => {
    for (const provider of ['google', 'github'] as const) {
      const url = authorizeUrl(provider, base);
      expect(url).not.toContain('projects');
      expect(url).not.toContain('next=');
    }
  });
});

describe('разбор ответов провайдеров', () => {
  it('access_token только строковый', () => {
    expect(parseAccessToken({ access_token: 'ya29.abc' })).toBe('ya29.abc');
    expect(parseAccessToken({ error: 'invalid_grant' })).toBeNull();
    expect(parseAccessToken({ access_token: 42 })).toBeNull();
    expect(parseAccessToken(null)).toBeNull();
  });

  it('Google: sub обязателен, email в нижний регистр', () => {
    const profile = parseGoogleProfile({
      sub: '107439',
      email: ' Ivan@Example.com ',
      email_verified: true,
      name: 'Ivan Petrov',
    });
    expect(profile).toEqual({
      providerUserId: '107439',
      email: 'ivan@example.com',
      emailVerified: true,
      accountName: 'Ivan Petrov',
    });

    expect(parseGoogleProfile({ email: 'ivan@example.com', email_verified: true })).toBeNull();
    expect(parseGoogleProfile({ sub: '107439', email_verified: 'true' })?.emailVerified).toBe(false);
    expect(parseGoogleProfile({ sub: '107439' })?.email).toBe('');
    expect(parseGoogleProfile({ sub: '107439' })?.accountName).toBeNull();
  });

  it('GitHub: id из числа, name с запасным login', () => {
    const profile = parseGitHubProfile({ id: 7331, login: 'ivan', name: 'Ivan Petrov', email: 'Ivan@GitHub.com' }, null);
    expect(profile).toEqual({
      providerUserId: '7331',
      email: 'ivan@github.com',
      emailVerified: true,
      accountName: 'Ivan Petrov',
    });

    expect(parseGitHubProfile({ id: 7332, login: 'ivan', email: 'ivan@github.com' }, null)?.accountName).toBe('ivan');
    expect(parseGitHubProfile({ login: 'ivan' }, null)).toBeNull();
  });

  it('GitHub со скрытым адресом берёт primary и verified', () => {
    const emails = [
      { email: 'old@example.com', primary: false, verified: true },
      { email: 'work@example.com', primary: true, verified: false },
      { email: 'Main@Example.com', primary: true, verified: true },
    ];
    const profile = parseGitHubProfile({ id: 7331, login: 'ivan', email: null }, emails);

    expect(profile?.email).toBe('main@example.com');
    expect(profile?.emailVerified).toBe(true);
  });

  it('GitHub без единого адреса — пустой email, провайдер не поручился', () => {
    const profile = parseGitHubProfile(
      { id: 7331, login: 'ivan', email: null },
      [{ email: 'nope@example.com', primary: true, verified: false }],
    );
    expect(profile?.email).toBe('');
    expect(profile?.emailVerified).toBe(false);
  });

  it('публичный адрес GitHub ищет честно — от него зависит второй запрос', () => {
    expect(hasGitHubPublicEmail({ email: 'ivan@github.com' })).toBe(true);
    expect(hasGitHubPublicEmail({ email: null })).toBe(false);
    expect(hasGitHubPublicEmail({ email: '   ' })).toBe(false);
    expect(hasGitHubPublicEmail({})).toBe(false);
  });
});

describe('ответы ручек', () => {
  it('redirect 303 с относительным адресом', () => {
    const response = redirect303('/login?oauth_error=generic');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login?oauth_error=generic');
  });

  it('адрес отказа всегда берёт причину из whitelist', () => {
    expect(loginErrorUrl('invalid_state')).toBe('/login?oauth_error=invalid_state');
    expect(loginErrorUrl('provider_declined')).toBe('/login?oauth_error=provider_declined');
    expect(loginErrorUrl('https://evil.com')).toBe('/login?oauth_error=generic');
  });

  it('state живёт десять минут', () => {
    expect(OAUTH_STATE_TTL_SECONDS).toBe(600);
  });

  it('наружный вызов провайдера живёт 15 секунд', () => {
    // 8 с оказались впритык: живой обмен кода Google один раз уложился ровно в
    // 8,0 с и сорвался по таймауту.
    expect(OAUTH_FETCH_TIMEOUT_MS).toBe(15_000);
  });
});
