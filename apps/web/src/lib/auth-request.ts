/**
 * Разбор запроса и ответы route handler'ов аутентификации.
 *
 * Один обработчик служит и браузеру, и API: браузер шлёт form-data и ждёт
 * redirect 303 на страницу с результатом, curl или будущий мобильный клиент
 * шлют JSON и хотят JSON. Отличаем по заголовкам, а не по адресу — иначе
 * пришлось бы держать два набора ручек.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { toAppError } from '@seoart/shared';

/** Плоские поля формы или JSON: доменные функции сами говорят, чего не хватило. */
export type Fields = Readonly<Record<string, string>>;

/**
 * Нужен ли клиенту JSON.
 *
 * `Accept` с `*` (так просит curl по умолчанию) — клиент согласен на любой
 * ответ, тогда смотрим на Content-Type запроса: прислан JSON, отвечаем JSON.
 */
export function wantsJson(request: NextRequest): boolean {
  const accept = request.headers.get('accept') ?? '';
  if (accept.includes('application/json')) {
    return true;
  }
  if (accept !== '' && !accept.includes('*/*')) {
    return false;
  }
  return (request.headers.get('content-type') ?? '').includes('application/json');
}

/** Поля form-data или urlencoded. Файлы и повторяющиеся имена пропускаем. */
async function fieldsFromForm(form: FormData): Promise<Fields> {
  const out: Record<string, string> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

/** Поля JSON: берём только скаляры, объекты формам не нужны. */
function fieldsFromJson(payload: unknown): Fields {
  if (typeof payload !== 'object' || payload === null) {
    return {};
  }

  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (typeof value === 'string') {
      out[key] = value;
      continue;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = String(value);
    }
  }
  return out;
}

/**
 * Тело запроса независимо от Content-Type.
 *
 * Пустое или кривое тело — пустой набор полей: дальше zod в доменной функции
 * скажет `validation_error`, и обработчикам не нужен свой валидатор тела.
 */
export async function readFields(request: NextRequest): Promise<Fields> {
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('form')) {
    return fieldsFromForm(await request.formData());
  }

  try {
    return fieldsFromJson(await request.json());
  } catch {
    return {};
  }
}

/** Тело успешного JSON-ответа: значения должны пережить JSON.stringify. */
export type OkPayload = Readonly<Record<string, string | number | boolean | null>>;

/**
 * Redirect 303 с относительным адресом.
 *
 * Относительный — чтобы не собирать адрес из `request.url`: dev-сервер слушает
 * 0.0.0.0 и подставляет в URL именно этот хост, а в бою за прокси он был бы
 * внутренним адресом контейнера. Browser и curl разрешают такой Location сами
 * (RFC 9110, 10.2).
 */
function redirect303(location: string): Response {
  return new NextResponse(null, { status: 303, headers: { location } });
}

/** Успех: JSON `{ "ok": true, ... }` либо redirect 303 на страницу-результат. */
export function ok(request: NextRequest, path: string, payload: OkPayload = {}): Response {
  if (wantsJson(request)) {
    return Response.json({ ok: true, ...payload });
  }
  return redirect303(path);
}

/**
 * Отказ: JSON с кодом и статусом из `AppError`, либо redirect 303 на страницу
 * формы с `?error=<code>`. Текст ошибки в URL не попадает — он есть у страницы.
 */
export function fail(request: NextRequest, error: unknown, path: string): Response {
  const appError = toAppError(error);
  if (wantsJson(request)) {
    return Response.json(appError.toJSON(), { status: appError.httpStatus });
  }

  const url = new URL(path, 'http://placeholder');
  url.searchParams.set('error', appError.code);
  return redirect303(`${url.pathname}${url.search}`);
}
