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
