/**
 * Флаг `Secure` для cookie входа.
 *
 * Браузер не сохраняет cookie с `Secure`, если страница открыта по http, —
 * поэтому `secure: NODE_ENV === 'production'` на проде без домена
 * (`APP_URL=http://<ip>`) ломал вход: cookie просто не появлялась. Ключ к
 * флагу — протокол настроенного адреса: https ⇒ `Secure`, всё остальное
 * (http, кривое значение) ⇒ без флага.
 */

/** `true` только если `appUrl` — валидный URL с протоколом `https:`. */
export function secureCookies(appUrl: string): boolean {
  try {
    return new URL(appUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * SameSite для сессионной cookie — `lax`, и это осознанный выбор, а не хвост.
 *
 * `strict` выглядел бы строже, но ломает вход по ссылке: письмо со ссылкой на
 * подтверждение email, на сброс пароля или на статью в кабинете открывается как
 * переход с чужого сайта (mail.google.com, поиск), и `strict` не отдал бы cookie
 * — человек попал бы на `/login` вместо своего кабинета.
 *
 * `lax` оставляет ровно ту щедрость, которая безопасна: cookie уходит только с
 * переходами по ссылке (`GET`) и запросами с нашего же сайта. Опасную часть —
 * изменяющие запросы (`POST`/`PUT`/`PATCH`/`DELETE`) с чужих страниц — `lax` не
 * закрывает, поэтому она закрыта проверкой происхождения: см. `src/lib/csrf.ts`
 * и пункт П13. Тот же расчёт у cookie состояния OAuth (`sameSite: 'lax'` в
 * `app/api/auth/oauth/[provider]/route.ts`): её браузер обязан передать на
 * callback после сквозного редиректа от провайдера, `strict` сломал бы вход.
 */
export const SESSION_COOKIE_SAME_SITE = 'lax' as const;
