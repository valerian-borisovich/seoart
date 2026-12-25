/**
 * Две быстрые проверки на входе: страница без сессии не заходит в кабинет, а
 * изменяющий запрос к `/api` из чужой вкладки не меняет данные.
 *
 * Middleware намеренно тупой: он не ходит в базу и не проверяет токен, иначе
 * каждый prefetch бил бы запросом в `sessions`. Пустой или битый токен
 * пропустим дальше, а настоящую проверку сделает `requireActor` страницы.
 *
 * Развилка по пути обязательна: `/app` и `/admin` — страницы, гостю там
 * редирект на `/login`; `/api` — ручки, которым редирект вредит (клиент ждёт
 * JSON, а получает 307 на HTML). Само правило «откуда запрос» держит
 * `lib/csrf.ts`, здесь только разбор запроса и ответ.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME } from '@seoart/auth';
import { getEnv } from '@seoart/shared';

import { configuredOrigins, csrfVerdict, isApiPath, type CsrfRequest } from './lib/csrf';

/** Есть ли cookie с сессией (живая ли — решает `requireActor`, не здесь). */
function hasSessionCookie(request: NextRequest): boolean {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  return token !== undefined && token !== '';
}

/**
 * `/api/*`: проверяем только изменяющие запросы с cookie сессии. Отказ —
 * JSON 403, ручка не вызывается: middleware отвечает сам.
 */
function guardApi(request: NextRequest, pathname: string): NextResponse {
  const input: CsrfRequest = {
    method: request.method,
    pathname,
    originHeader: request.headers.get('origin'),
    refererHeader: request.headers.get('referer'),
    hasSessionCookie: hasSessionCookie(request),
  };
  const verdict = csrfVerdict(input, configuredOrigins(getEnv()));
  if (verdict.ok) {
    return NextResponse.next();
  }
  return NextResponse.json({ error: verdict.reason }, { status: 403 });
}

/** `/app/*` и `/admin/*`: нет cookie — сразу на `/login`, как было раньше. */
function guardPages(request: NextRequest): NextResponse {
  if (hasSessionCookie(request)) {
    return NextResponse.next();
  }

  const login = request.nextUrl.clone();
  login.pathname = '/login';
  login.search = '';
  return NextResponse.redirect(login);
}

export function middleware(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  if (isApiPath(pathname)) {
    return guardApi(request, pathname);
  }
  return guardPages(request);
}

export const config = {
  // Node.js рантайм: middleware импортирует константу из @seoart/auth, а тот
  // тянет node:crypto. В Edge такое не собирается.
  runtime: 'nodejs',
  matcher: ['/app/:path*', '/admin/:path*', '/api/:path*'],
};
