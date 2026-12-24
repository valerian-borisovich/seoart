/**
 * GET /api/auth/oauth/[provider] — старт входа через Google или GitHub.
 *
 * Ручка делает только то, что должен делать HTTP-слой (ADR 0006): разбирает
 * запрос, заводит одноразовые секреты, прячет их в короткоживущую cookie и
 * уводит браузер на страницу провайдера. Правил здесь нет — «кем является
 * ответ провайдера» решает `@seoart/auth` на обратном пути.
 *
 * Ответы — всегда redirect 303 (тот же статус, что у всех редиректов входа в
 * `auth-request.ts`; 302 браузеры кэшируют охотнее, а редирект с уже сожжённым
 * state потом объяснять человеку):
 *   на authorize URL провайдера          — ключи заданы;
 *   /login?oauth_error=not_configured    — ключей нет (штатный dev-режим);
 *   /login?oauth_error=generic           — провайдера нет в списке.
 *
 * JSON здесь не отвечает ни на что: это переход браузера, а не вызов API.
 */

import { parseOAuthProvider, type OAuthProvider } from '@seoart/auth';
import { getEnv } from '@seoart/shared';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import {
  authorizeUrl,
  encodeStatePayload,
  loginErrorUrl,
  makeOAuthState,
  makePkceVerifier,
  oauthClient,
  oauthCookieName,
  oauthRedirectUri,
  OAUTH_STATE_TTL_SECONDS,
  redirect303,
  safeNext,
} from '@/lib/oauth-flow';
import { secureCookies } from '@/lib/cookie-security';

/** Провайдер из URL; неизвестный (`/api/auth/oauth/apple`) не роняет ручку. */
function providerFrom(raw: string): OAuthProvider | null {
  try {
    return parseOAuthProvider(raw);
  } catch {
    return null;
  }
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

  const env = getEnv();
  const client = oauthClient(env, oauthProvider);
  if (client === null) {
    return redirect303(loginErrorUrl('not_configured'));
  }

  const state = makeOAuthState();
  const verifier = makePkceVerifier();

  (await cookies()).set(
    oauthCookieName(oauthProvider),
    encodeStatePayload({
      state,
      verifier,
      // Адрес возврата проверяем сейчас: в callback придёт уже наша строка.
      next: safeNext(request.nextUrl.searchParams.get('next')),
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_SECONDS * 1000).toISOString(),
    }),
    {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: secureCookies(env.APP_URL),
      maxAge: OAUTH_STATE_TTL_SECONDS,
    },
  );

  return redirect303(
    authorizeUrl(oauthProvider, {
      clientId: client.id,
      redirectUri: oauthRedirectUri(env.APP_URL, oauthProvider),
      state,
      verifier,
    }),
  );
}
