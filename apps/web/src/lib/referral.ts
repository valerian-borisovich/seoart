/**
 * Реферальная программа на стороне web: ссылка, подсчёт бонусов, список
 * приглашённых и тексты про код. Правила начисления живут в `@seoart/auth`
 * (`registerAccount`), здесь только то, что нужно странице: собрать адрес,
 * посчитать сумму, достать список и объяснить человеку состояние кода.
 *
 * Кроме `loadInvitedAccounts` все функции чистые: их можно проверить без
 * Docker и без `DATABASE_URL` (см. `referral.test.ts`).
 */

import type { Db } from '@seoart/db';
import { REFERRAL_BONUS_CREDITS, type ReferralOutcome } from '@seoart/auth';

import type { Dictionary } from './i18n';

export { REFERRAL_BONUS_CREDITS };

/** Путь страницы регистрации: на него вешается `?ref=<код>`. */
export const REFERRAL_LINK_PATH = '/register';

/** Строки словаря, которые нужны секции рефералов. */
export type ReferralCopy = Dictionary['referral'];

/** Состояние кода — тот же набор, что отдаёт `@seoart/auth`. */
export type ReferralStatus = ReferralOutcome['status'];

/** Один приглашённый аккаунт: ящик владельца и дата регистрации. */
export interface ReferralInvitee {
  readonly email: string;
  readonly createdAt: string;
}

/** Всё, что показывает `/app/referral`. Собирается один раз на странице. */
export interface ReferralOverview {
  readonly code: string;
  readonly link: string;
  readonly invited: readonly ReferralInvitee[];
  readonly invitedCount: number;
  /** Сколько кредитов принесли приглашения: `приглашённые × бонус`. */
  readonly bonusCredits: number;
  /** Текущий баланс аккаунта, чтобы человек видел бонус в контексте. */
  readonly credits: number;
}

/** Минимальный набор строк для формата даты: берём `dictionary.common`. */
export interface DateCopy {
  readonly months: readonly string[];
  readonly dateFormat: string;
  readonly noDate: string;
}

/**
 * Подстановка значений в шаблон словаря: `{{code}}`, `{{bonus}}`.
 *
 * Числа в словарь руками не пишем: сумма бонуса живёт в одной константе
 * `REFERRAL_BONUS_CREDITS`, и когда её меняют, интерфейс не должен начинать
 * врать. Токены выбирали те же, что уже используются в `common.dateFormat`.
 */
export function fillTemplate(
  template: string,
  values: Readonly<Record<string, string | number>>,
): string {
  let filled = template;
  for (const [key, value] of Object.entries(values)) {
    filled = filled.replaceAll(`{{${key}}}`, String(value));
  }
  return filled;
}

/**
 * Пригласительная ссылка: `APP_URL/register?ref=<код>`.
 *
 * Хвостовой слэш у `APP_URL` съедается — иначе получается `//register`,
 * который браузер разрешает, но выглядит он как опечатка. Код идёт через
 * `encodeURIComponent`: алфавит кода (`A–Z0–9`) в экранировании не нуждается,
 * но функция не должна ломаться, если в неё передадут мусор из `?ref=`.
 */
export function referralLink(appUrl: string, code: string): string {
  const base = appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl;
  return `${base}${REFERRAL_LINK_PATH}?ref=${encodeURIComponent(code)}`;
}

/**
 * Сумма реферальных бонусов за N приглашений.
 *
 * Считаем от числа приглашённых, а не суммируем `credit_transactions`:
 * у строки журнала нет колонки «за что именно», и грант за регистрацию по
 * коду в ней неотличим от пробного кредита. INVITED — источник истины
 * (`accounts.referred_by`), а бонус — производная от него.
 */
export function bonusTotal(invitedCount: number): number {
  if (!Number.isFinite(invitedCount) || invitedCount <= 0) {
    return 0;
  }
  return Math.trunc(invitedCount) * REFERRAL_BONUS_CREDITS;
}

/** Готовый обзор для страницы и API: одна сборка на оба случая. */
export function buildReferralOverview(input: {
  readonly appUrl: string;
  readonly code: string;
  readonly credits: number;
  readonly invited: readonly ReferralInvitee[];
}): ReferralOverview {
  return {
    code: input.code,
    link: referralLink(input.appUrl, input.code),
    invited: input.invited,
    invitedCount: input.invited.length,
    bonusCredits: bonusTotal(input.invited.length),
    credits: input.credits,
  };
}

/**
 * Приглашённые аккаунтом: ящик владельца и дата регистрации, свежие сверху.
 *
 * `drizzle-orm` в web не завязан (см. `lib/admin-data.ts`), поэтому запрос
 * идёт через `db.$client` — сырой SQL, но с параметром вместо интерполяции.
 * `DISTINCT ON (a.id)` оставляет от аккаунта одну строку — первого созданного
 * пользователя, то есть владельца: без него аккаунт с двумя пользователями
 * появился бы в списке дважды и удвоил бы счётчик приглашений.
 *
 * Дату отдаём уже строкой ISO-8601 в UTC (`to_char`): формат дата-объекта
 * зависит от драйвера и его настроек, а нам нужен ответ API, который одинаково
 * читается в браузере и в `curl`, и сортировка по которому — обычное
 * сравнение строк.
 */
export async function loadInvitedAccounts(db: Db, accountId: string): Promise<ReferralInvitee[]> {
  const rows: readonly { email: string; created_at: string }[] = await db.$client`
    SELECT DISTINCT ON (a.id)
           u.email,
           to_char(a.created_at, 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
    FROM accounts a
    JOIN users u ON u.account_id = a.id
    WHERE a.referred_by = ${accountId}
    ORDER BY a.id, u.created_at ASC
  `;

  return rows
    .map((row) => ({ email: row.email, createdAt: row.created_at }))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

/**
 * Подпись под полем кода на `/register`: «код верный» / «такого кода нет» /
 * «не похоже на код». `null` — поля в ссылке не было, показывать нечего.
 *
 * Регистрация не блокируется ни в одном из случаев: отказ по коду отбил бы
 * нам клиента из-за опечатки в восьми символах. Нужна только секция `register`,
 * поэтому параметр — она, а не словарь целиком.
 */
export function referralNotice(
  copy: ReferralCopy['register'],
  status: ReferralStatus,
  code: string,
): string | null {
  if (status === 'none') {
    return null;
  }
  if (status === 'invalid') {
    return copy.invalidText;
  }
  if (status === 'unknown') {
    return fillTemplate(copy.unknownText, { code });
  }
  return fillTemplate(copy.appliedText, { code, bonus: REFERRAL_BONUS_CREDITS });
}

/**
 * Дата приглашения для человека: «November 24, 2026» / «24 ноября 2026».
 *
 * Месяцы берём из словаря, а не из `Intl`: вывод не зависит от полноты ICU
 * (International Components for Unicode — библиотека локалей) в образе
 * контейнера. Считаем по UTC, как остальные даты в приложении, — страница не
 * должна гулять на день вместе с таймзоной сервера.
 */
export function formatInviteDate(value: string | Date | null | undefined, copy: DateCopy): string {
  const date = value instanceof Date ? value : new Date(value ?? Number.NaN);
  if (Number.isNaN(date.getTime())) {
    return copy.noDate;
  }

  const month = copy.months[date.getUTCMonth()] ?? '';
  return copy.dateFormat
    .replaceAll('{{day}}', String(date.getUTCDate()))
    .replaceAll('{{month}}', month)
    .replaceAll('{{year}}', String(date.getUTCFullYear()));
}
