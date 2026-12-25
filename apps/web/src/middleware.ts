/**
 * Три быстрые проверки на входе: страница без сессии не заходит в кабинет,
 * изменяющий запрос к `/api` из чужой вкладки не меняет данные, а перебор
 * паролей упирается в лимит по IP (пункт 6.3).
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
import { checkRateLimit, type RateLimitRule } from './lib/rate-limit';

/**
 * Лимиты на POST ручек, где есть что перебирать (пункт 6.3). Считаны
 * «по-человечески»: обычный человек за окно столько не набросает (неудачный
 * пароль — это 2–3 попытки), а брутфорсер упирается и видит 429.
 * Регистрация — самая жёсткая: заводить аккаунты дешевле, чем угадывать пароли.
 * `reset-confirm` мягче (`limit` 10 при окне 15 минут): там человек идёт по
 * ссылке из письма и может несколько раз ошибиться в новом пароле.
 */
const AUTH_RATE_LIMITS: Record<string, RateLimitRule> = {
  '/api/auth/login': { limit: 10, windowMs: 5 * 60_000 },
  '/api/auth/register': { limit: 5, windowMs: 10 * 60_000 },
  '/api/auth/reset-request': { limit: 5, windowMs: 15 * 60_000 },
  '/api/auth/reset-confirm': { limit: 10, windowMs: 15 * 60_000 },
};

/**
 * IP клиента для ключа лимитера.
 *
 * Порядок: первый адрес `x-forwarded-for`, потом `x-real-ip`, потом `'unknown'`.
 * Первый адрес — адрес клиента: наш Caddy в `reverse_proxy` по умолчанию не
 * доверяет входящему `x-forwarded-for` (список `trusted_proxies` пуст) и
 * перезаписывает заголовок настоящим адресом пира, так что подделать его
 * слева переборщик не может. Если когда-нибудь перед Caddy встанет ещё один
 * прокси (CDN), первый адрес станет адресом этого прокси — тогда число
 * доверенных хопов придётся вынести в переменную, иначе лимит будет считать
 * всех клиентов за одним адресом.
 *
 * `request.ip` у `NextRequest` в Node-рантайме не заполняется, поэтому как
 * источник адреса он бесполезен. Без заголовков (запрос напрямую в контейнер,
 * то есть только из docker-сети или из dev-теста) все такие клиенты делят один
 * бакет `'unknown'`: отсутствие адреса не должно становиться обходом лимита.
 */
function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .at(0);
    if (first) {
      return first;
    }
  }

  const real = request.headers.get('x-real-ip')?.trim();
  return real ? real : 'unknown';
}

/**
 * 429 для POST-ручек под перебором; `null` — лимита нет или слот есть, идём
 * дальше. Считаем до CSRF-проверки: отказ дешевле, и незачем тратить работу
 * на запрос, который всё равно встал в очередь.
 */
function rateLimitResponse(request: NextRequest, pathname: string): NextResponse | null {
  if (request.method !== 'POST') {
    return null;
  }

  const rule = AUTH_RATE_LIMITS[pathname];
  if (!rule) {
    return null;
  }

  const verdict = checkRateLimit(`auth|${pathname}|ip:${clientIp(request)}`, rule);
  if (verdict.allowed) {
    return null;
  }

  return NextResponse.json(
    { error: 'too_many_requests' },
    { status: 429, headers: { 'Retry-After': String(verdict.retryAfterSeconds) } },
  );
}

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
    return rateLimitResponse(request, pathname) ?? guardApi(request, pathname);
  }
  return guardPages(request);
}

export const config = {
  // Node.js рантайм: middleware импортирует константу из @seoart/auth, а тот
  // тянет node:crypto. В Edge такое не собирается.
  runtime: 'nodejs',
  matcher: ['/app/:path*', '/admin/:path*', '/api/:path*'],
};
