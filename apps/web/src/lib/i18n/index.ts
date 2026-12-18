/**
 * Язык интерфейса: два словаря, cookie и переопределение через `?lang=`.
 *
 * Всё это работает только под флагом `LOCALE_SWITCHER_ENABLED` (см. ниже):
 * по умолчанию он выключен, и тогда ответ всегда на `DEFAULT_LOCALE`.
 *
 * Префиксов `/en` и `/ru` в URL нет — маршрут остаётся одним, а локаль живёт
 * в cookie `seoart_locale` со сроком в год. Query-параметр `?lang=ru` перебивает
 * cookie на один ответ: им удобно ссылаться из писем и из рассылки, где cookie
 * браузера нет.
 *
 * Любое значение, которого нет в `LOCALES` (мусор, опечатка, пустая строка),
 * молча превращается в `DEFAULT_LOCALE`: падать из-за чужой cookie незачем.
 */

import { cookies } from 'next/headers';
import { APP_ERROR_CODES, type AppErrorCode } from '@seoart/shared';
import { en, type Dictionary } from './en';
import { ru } from './ru';

/** Коды локалей, которые мы умеем показывать. */
export const LOCALES = ['en', 'ru'] as const;

export type Locale = (typeof LOCALES)[number];

/** Язык по умолчанию: продукт выходит на англоязычный рынок. */
export const DEFAULT_LOCALE: Locale = 'en';

/**
 * Флаг переключателя языка (`LOCALE_SWITCHER_ENABLED`, см. `.env.example`).
 * Включён строго при значении `'true'`; всё остальное — выключен.
 *
 * Читаем `process.env` при каждом вызове, а не через `getEnv()`: тот кэширует
 * результат на первом обращении, и тогда тесты не смогли бы переключать флаг,
 * не перезагружая модуль. Строгое сравнение с `'true'` — та же логика, что у
 * `boolFromEnv` в схеме окружения (там же и валидация значений при старте).
 */
export function localeSwitcherEnabled(): boolean {
  return process.env.LOCALE_SWITCHER_ENABLED === 'true';
}

/** Имя cookie с выбранной локалью; его же пишет route handler `/api/locale`. */
export const LOCALE_COOKIE = 'seoart_locale';

/**
 * Параметры cookie. `httpOnly: false`: форма в шапке отправляется без JS и без
 * доступа к cookie, а значению языка нечего прятать от браузера — оно и так
 * видно в HTML как `lang`.
 */
export const LOCALE_COOKIE_OPTIONS = {
  httpOnly: false,
  sameSite: 'lax',
  path: '/',
  maxAge: 365 * 24 * 60 * 60,
} as const;

export type { Dictionary };

/** Юридическая страница: заголовок, подводка и абзацы (terms и privacy). */
export type LegalCopy = Dictionary['terms'];
/** Одна карточка тарифа на странице /pricing. */
export type PlanCopy = Dictionary['pricing']['plans'][number];
/** Один шаг блока «как это работает» на лендинге. */
export type StepCopy = Dictionary['home']['steps'][number];

/** Словари по локали. Набор ключей у обоих общий — он задан типом `Dictionary`. */
export const dictionaries: Record<Locale, Dictionary> = { en, ru };

/** В наш ли список значение? Всё остальное — `null`, а не ошибка. */
export function parseLocale(raw: string | null | undefined): Locale | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!(LOCALES as readonly string[]).includes(raw)) {
    return null;
  }
  return raw as Locale;
}

/** Переопределение локали страницей: значение `lang` из строки запроса. */
export type LocaleOverride = {
  readonly lang?: string | string[] | undefined;
};

/**
 * Локаль ответа: `?lang=` важнее cookie, cookie важнее умолчания.
 *
 * Выключенный `LOCALE_SWITCHER_ENABLED` отменяет весь выбор: сразу
 * `DEFAULT_LOCALE`, без override и без cookie. `cookies()` в этой ветке не
 * зовём вовсе.
 *
 * `cookies()` — API времени запроса, поэтому при включённом флаге ни одна
 * страница не отдаётся из заготовки: `instant = false` стоит в корневом layout
 * и снимает пререндер со всего приложения.
 */
export async function getLocale(override?: LocaleOverride): Promise<Locale> {
  if (!localeSwitcherEnabled()) {
    return DEFAULT_LOCALE;
  }

  const fromQuery = parseLocale(overrideLang(override));
  if (fromQuery !== null) {
    return fromQuery;
  }

  const fromCookie = parseLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  if (fromCookie !== null) {
    return fromCookie;
  }
  return DEFAULT_LOCALE;
}

/** Словарь ответа — тот же выбор локали, только строки на выходе. */
export async function getDictionary(override?: LocaleOverride): Promise<Dictionary> {
  return dictionaries[await getLocale(override)];
}

/** Первое значение параметра, если их несколько (`?lang=ru&lang=en`). */
function overrideLang(override: LocaleOverride | undefined): string | undefined {
  const lang = override?.lang;
  return Array.isArray(lang) ? lang[0] : lang;
}

/**
 * Подпись ошибки под кодом из `?error=`. Список замкнутый (APP_ERROR_CODES):
 * в URL мы никогда не пишем человеческий текст, поэтому и показать умеем
 * только то, что могли отправить.
 */
export function authErrorText(dictionary: Dictionary, raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  if (!(APP_ERROR_CODES as readonly string[]).includes(raw)) {
    return null;
  }
  return dictionary.auth.errors[raw as AppErrorCode] ?? null;
}
