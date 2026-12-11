/**
 * Переключатель языка в шапке: две кнопки-формы, работают и без JavaScript.
 *
 * Форма уходит POST'ом на `/api/locale`, тот пишет cookie `seobot_locale` и
 * возвращает 303 на ту же страницу — HTML перерисовывается из другого словаря.
 * Подписей в компоненте нет: их приносит словарь, коды языков одинаковы в обоих.
 *
 * Оформление — `meta-xs` mono с вложенным радиусом `rounded-marker` (§5.1):
 * кнопки стоят внутри общей рамки, поэтому радиус меньше карточного.
 */

import { LOCALES, type Dictionary, type Locale } from '@/lib/i18n';

export function LocaleSwitcher({
  dictionary,
  active,
}: {
  readonly dictionary: Dictionary;
  readonly active: Locale;
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={dictionary.nav.localeLabel}>
      {LOCALES.map((code) => (
        <form key={code} method="post" action="/api/locale" className="contents">
          <input type="hidden" name="locale" value={code} />
          <button
            type="submit"
            aria-pressed={code === active}
            className={
              code === active
                ? 'rounded-marker bg-primary px-2 py-1 font-mono text-meta-xs text-surface'
                : 'rounded-marker px-2 py-1 font-mono text-meta-xs text-secondary hover:text-primary'
            }
          >
            {dictionary.nav.localeNames[code]}
          </button>
        </form>
      ))}
    </div>
  );
}
