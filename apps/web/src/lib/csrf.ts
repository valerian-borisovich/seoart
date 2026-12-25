/**
 * CSRF-защита изменяющих запросов к `/api` — проверка происхождения запроса.
 *
 * CSRF (cross-site request forgery — «подделка межсайтового запроса»): чужой
 * сайт дёргает наш `/api/...` из браузера человека, у которого уже есть сессия.
 * Cookie браузер подставляет сам — пароль от сессии атакующему не нужен. Что
 * выдаёт такую атаку — происхождение запроса: у запроса с нашей страницы в
 * заголовке `Origin` (а у обычной `<form method=post>`, где `Origin` бывает не
 * всегда, — `Referer`) стоит наш же origin (протокол + хост + порт), у запроса
 * с чужого сайта — чужой. Оба значения ставит браузер, страница их подменить
 * не может: `Origin` и `Referer` — forbidden headers, fetch их не переопределит.
 *
 * Почему проверка Origin, а не CSRF-токен: токен — это отдельное состояние
 * (выдать, положить в форму/заголовок, сверить, пережить несколько вкладок),
 * а правило «изменяющий запрос с cookie сессии обязан прийти с нашего origin»
 * закрывает ту же дыру без состояния. Плата: запросы, у которых браузер не
 * присылает ни Origin, ни Referer (приватные режимы, некоторые прокси), получают
 * 403 — это осознанный выбор в пользу строгого поведения.
 *
 * Что здесь чистая логика, а что нет: все функции принимают обычные строки и
 * объекты, ничего не знают про Next и окружение, поэтому тестируются без
 * сервера. Чтением заголовков, cookie и значений из `.env` занимается
 * `src/middleware.ts`.
 */

/** Методы, которые что-то меняют, — их и проверяем. */
const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Разрешённые происхождения: `PUBLIC_URL` → `APP_URL`. Поля те же, что в
 * `getEnv()`, но тип локальный и необязательный: тестам не нужно валидировать
 * всё окружение, а `PUBLIC_URL` в нём опционален.
 */
export type AppUrls = {
  readonly APP_URL: string;
  readonly PUBLIC_URL?: string | undefined;
};

/** Запрос в том виде, в каком его видит middleware: только суть для правила. */
export type CsrfRequest = {
  readonly method: string;
  /** Путь без хоста и строки запроса, например `/api/projects/42`. */
  readonly pathname: string;
  readonly originHeader: string | null;
  readonly refererHeader: string | null;
  /** Есть ли cookie с сессией: без неё просить Origin не с кого. */
  readonly hasSessionCookie: boolean;
};

export type CsrfVerdict = { readonly ok: true } | { readonly ok: false; readonly reason: 'forbidden_origin' };

const ALLOW: CsrfVerdict = { ok: true };
const DENY: CsrfVerdict = { ok: false, reason: 'forbidden_origin' };

/**
 * Пути-исключения: у них своя защита от подделки, а «нашего» происхождения в
 * таких запросах и не бывает — проверка Origin только заблокировала бы их:
 *
 * - `/api/billing/webhook` — запросы Stripe, подписанные HMAC (см.
 *   `app/api/billing/webhook/route.ts`). Cookie сессии там нет и быть не может,
 *   но и сверять origin бессмысленно: он всегда `https://dash.stripe.com`.
 * - `/api/v1` — публичный API по ключу в заголовке `Authorization`
 *   (`app/api/v1/**`). Клиент — не браузер, cookie не участвует, а origin
 *   там может быть любым (серверный curl, чужой фронт).
 */
export const CSRF_EXEMPT_PREFIXES: readonly string[] = ['/api/billing/webhook', '/api/v1'];

/** Путь лежит внутри префикса по границе сегмента: `/api/v1` ≠ `/api/v1old`. */
function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** Изменяющий метод (регистр заголовка/метода не важен). */
export function isMutatingMethod(method: string): boolean {
  return MUTATING_METHODS.has(method.toUpperCase());
}

/** Это наш `/api` — тот же корень, что у `src/app/api`. */
export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

/** Запрос исключён из проверки происхождения. */
export function isCsrfExempt(pathname: string): boolean {
  return CSRF_EXEMPT_PREFIXES.some((prefix) => under(pathname, prefix));
}

/**
 * Origin из строки заголовка: `https://host:3000` без пути. Значение `null`
 * (его присылают sandbox-iframe и `file://`), пустая строка и мусор дают тот
 * же `null` — «происхождение неизвестно», а не «происхождение своё».
 */
export function originOf(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    return null;
  }
  try {
    // Непрозрачный origin (sandbox, `file://`, `localhost:3000` без схемы)
    // браузер описывает строкой `"null"` — для нас это то же «неизвестно».
    const { origin } = new URL(trimmed);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/**
 * Происхождение запроса: сначала `Origin`, при его отсутствии — `Referer`
 * (у части POST-запросов — редиректы, старые браузеры — `Origin` отсутствует).
 *
 * Если `Origin` пришёл, но разобрать его нельзя, на `Referer` не откатываемся:
 * `Origin: null` — это признак как раз чужого изолированного контекста, а
 * `Referer` в таком запросе может быть нашей же страницей.
 */
export function requestOrigin(
  originHeader: string | null,
  refererHeader: string | null,
): string | null {
  if (originHeader !== null) {
    return originOf(originHeader);
  }
  return originOf(refererHeader);
}

/**
 * Разрешённые origins из настроек: `PUBLIC_URL` и `APP_URL`.
 *
 * Берём оба, а не «первый непустой»: под туннелем человек открывает сайт по
 * `PUBLIC_URL` (ngrok), а сервисы могут быть настроены на локальный `APP_URL`,
 * и тогда законный запрос прилетел бы с «запрещённого» origin. Значения берём
 * только из окружения — заголовкам запроса (`Host`, `X-Forwarded-Host`) тут не
 * верим: их подделывает кто угодно (см. пункт П2 про ссылки сброса пароля).
 *
 * Пустой список — не «разрешить всё», а «запретить всё»: кривое окружение не
 * должно открывать изменяющие запросы.
 */
export function configuredOrigins(urls: AppUrls): readonly string[] {
  const origins: string[] = [];
  for (const raw of [urls.PUBLIC_URL, urls.APP_URL]) {
    const origin = originOf(raw);
    if (origin !== null && !origins.includes(origin)) {
      origins.push(origin);
    }
  }
  return origins;
}

/**
 * Можно ли принять запрос. `false` означает 403 `forbidden_origin`.
 *
 * Правило целиком: изменяющий метод + путь под `/api` + не исключение +
 * есть cookie сессии ⇒ происхождение обязано совпасть с одним из настроенных
 * origins. Всё остальное пропускаем:
 *
 * - `GET`/`HEAD`/`OPTIONS` ничего не меняют — проверять нечего;
 * - страницы (`/app`, `/admin`, публичные) — не наша забота, их охраняет
 *   `requireActor` и редирект в middleware;
 * - запросы без cookie сессии (вход, регистрация, запрос сброса, публичные
 *   POST) — сессии нет, подставлять нечего, а под 403 они бы просто сломались;
 * - `/api/billing/webhook` и `/api/v1/**` — свои исключения (см. выше).
 */
export function csrfVerdict(request: CsrfRequest, allowedOrigins: readonly string[]): CsrfVerdict {
  if (!isMutatingMethod(request.method)) {
    return ALLOW;
  }
  if (!isApiPath(request.pathname)) {
    return ALLOW;
  }
  if (isCsrfExempt(request.pathname)) {
    return ALLOW;
  }
  if (!request.hasSessionCookie) {
    return ALLOW;
  }

  const origin = requestOrigin(request.originHeader, request.refererHeader);
  if (origin !== null && allowedOrigins.includes(origin)) {
    return ALLOW;
  }
  return DENY;
}
