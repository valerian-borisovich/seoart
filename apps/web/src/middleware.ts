/**
 * Быстрая защита /app и /admin: нет cookie с сессией — не заходим далеко.
 *
 * Middleware намеренно тупой: он не ходит в базу и не проверяет токен, иначе
 * каждый prefetch бил бы запросом в `sessions`. Пустой или битый токен
 * пропустим дальше, а настоящую проверку сделает `requireActor` страницы.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE_NAME } from '@seoart/auth';

export function middleware(request: NextRequest): NextResponse {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (token !== undefined && token !== '') {
    return NextResponse.next();
  }

  const login = request.nextUrl.clone();
  login.pathname = '/login';
  login.search = '';
  return NextResponse.redirect(login);
}

export const config = {
  // Node.js рантайм: middleware импортирует константу из @seoart/auth, а тот
  // тянет node:crypto. В Edge такое не собирается.
  runtime: 'nodejs',
  matcher: ['/app/:path*', '/admin/:path*'],
};
