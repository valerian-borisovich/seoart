/**
 * Смена языка интерфейса: пишет cookie `seoart_locale` и отдаёт клиента обратно.
 *
 * Один обработчик служит и браузеру, и API — как и ручки аутентификации:
 * форма в шапке шлёт form-data и получает redirect 303 на ту же страницу,
 * curl или будущий фронт шлют JSON и получают `{ "ok": true, "locale": "ru" }`.
 * Язык живёт только в cookie, поэтому после ответа страница сама перерисует
 * тексты из нужного словаря.
 *
 * Всё это — под флагом `LOCALE_SWITCHER_ENABLED`: выключен (по умолчанию) и
 * эта ручка ничего не пишет, а отвечает так, будто менять язык не с чего
 * (`switcherDisabled`).
 */

import { NextResponse, type NextRequest } from 'next/server';
import { AppError } from '@seoart/shared';

import { readFields, wantsJson } from '@/lib/auth-request';
import {
  LOCALES,
  LOCALE_COOKIE,
  LOCALE_COOKIE_OPTIONS,
  localeSwitcherEnabled,
  parseLocale,
} from '@/lib/i18n';

/**
 * Адрес возврата: тот же путь и строка запроса, что у пришедшей страницы.
 *
 * Берём только path с search — хост из `Referer` не используем, иначе ручка
 * стала бы открытым редиректом. `lang` выбрасываем: он перебивает cookie, и без
 * этого переключатель «не смог бы» вернуть английский на ссылке `?lang=ru`.
 */
function backTo(request: NextRequest): string {
  const referer = request.headers.get('referer');
  if (referer === null) {
    return '/';
  }

  try {
    const url = new URL(referer);
    url.searchParams.delete('lang');
    return `${url.pathname}${url.search}`;
  } catch {
    return '/';
  }
}

export async function POST(request: NextRequest): Promise<Response> {
  // Флаг LOCALE_SWITCHER_ENABLED выключен: локаль не выбирается, cookie
  // seoart_locale не выставляется. Тело запроса не читаем — разбирать его
  // не ради чего.
  if (!localeSwitcherEnabled()) {
    return switcherDisabled(request);
  }

  const locale = parseLocale((await readFields(request)).locale);
  if (locale === null) {
    return rejected(request);
  }

  if (wantsJson(request)) {
    const response = NextResponse.json({ ok: true, locale });
    response.cookies.set(LOCALE_COOKIE, locale, LOCALE_COOKIE_OPTIONS);
    return response;
  }

  const response = new NextResponse(null, {
    status: 303,
    headers: { location: backTo(request) },
  });
  response.cookies.set(LOCALE_COOKIE, locale, LOCALE_COOKIE_OPTIONS);
  return response;
}

/**
 * Локали нет в списке: JSON-клиент получает 400 с кодом ошибки, браузер —
 * молчаливый возврат назад, ведь менять в интерфейсе нечего.
 */
function rejected(request: NextRequest): Response {
  if (!wantsJson(request)) {
    return new NextResponse(null, { status: 303, headers: { location: backTo(request) } });
  }
  const error = new AppError('validation_error', `locale must be one of: ${LOCALES.join(', ')}`);
  return Response.json(error.toJSON(), { status: error.httpStatus });
}

/**
 * Ручка недоступна: переключатель языка выключен флагом
 * `LOCALE_SWITCHER_ENABLED`. Браузер — молчаливый возврат назад, как при
 * неизвестной локали (в интерфейсе менять нечего); JSON-клиент — 403: запрос
 * корректный, но функция в этом окружении отключена, поэтому `forbidden`,
 * а не 400.
 */
function switcherDisabled(request: NextRequest): Response {
  if (!wantsJson(request)) {
    return new NextResponse(null, { status: 303, headers: { location: backTo(request) } });
  }
  const error = new AppError('forbidden', 'locale switcher is disabled');
  return Response.json(error.toJSON(), { status: error.httpStatus });
}
