/**
 * Тексты формы расписания публикаций (en/ru).
 *
 * Отдельный словарь, как `profile-copy.ts`: страница настроек не тянет за
 * собой общий i18n, и параллельная работа над общим словарём не конфликтует.
 *
 * Валидацию полей здесь нет — она в `@seoart/shared` (`parseScheduleSettings`),
 * там же юнит-тесты на расчёт слотов. Здесь только человеческие подписи и
 * ошибки, которые показывает форма.
 */

import { MAX_POSTS_PER_WEEK, MIN_POSTS_PER_WEEK } from '@seoart/shared';

/** Машинные коды ошибок расписания: их возвращает роут. */
export type ScheduleErrorCode =
  | 'body'
  | 'unauthorized'
  | 'notFound'
  | 'postsPerWeek'
  | 'preferredWeekday'
  | 'preferredHour'
  | 'timezone';

export interface ScheduleCopy {
  readonly heading: string;
  readonly lead: string;
  readonly postsPerWeekLabel: string;
  readonly postsPerWeekHint: string;
  readonly weekdayLabel: string;
  readonly weekdayAny: string;
  readonly hoursLabel: string;
  readonly hoursAny: string;
  readonly timezoneLabel: string;
  readonly saveCta: string;
  readonly savingCta: string;
  readonly savedBanner: string;
  readonly nextSlotLabel: string;
  readonly errorBanner: string;
  /** Чекбокс автопланирования на странице проекта. */
  readonly autoScheduleLabel: string;
  readonly autoScheduleHint: string;
  readonly errors: { readonly [K in ScheduleErrorCode]: string };
}

const en: ScheduleCopy = {
  heading: 'Publication schedule',
  lead: 'How often and when the agent publishes articles. Leave day and hour empty to spread posts evenly.',
  postsPerWeekLabel: 'Posts per week',
  postsPerWeekHint: `${MIN_POSTS_PER_WEEK}–${MAX_POSTS_PER_WEEK} per week.`,
  weekdayLabel: 'Preferred weekday',
  weekdayAny: 'Any day',
  hoursLabel: 'Preferred hour (local time)',
  hoursAny: 'Any hour',
  timezoneLabel: 'Time zone',
  saveCta: 'Save schedule',
  savingCta: 'Saving…',
  savedBanner: 'Saved.',
  nextSlotLabel: 'Next slot',
  errorBanner: 'Could not save the schedule.',
  autoScheduleLabel: 'Auto schedule',
  autoScheduleHint: 'When off, the agent waits for “Generate now”.',
  errors: {
    body: 'The request could not be read. Reload the page and try again.',
    unauthorized: 'Sign in again.',
    notFound: 'This site is not in your account.',
    postsPerWeek: `Posts per week must be a whole number from ${MIN_POSTS_PER_WEEK} to ${MAX_POSTS_PER_WEEK}.`,
    preferredWeekday: 'Preferred weekday must be 0 (Sunday) to 6 (Saturday) or empty.',
    preferredHour: 'Preferred hour must be 0 to 23 or empty.',
    timezone: 'Time zone must be an IANA name, e.g. Europe/Moscow.',
  },
};

const ru: ScheduleCopy = {
  heading: 'Расписание публикаций',
  lead: 'Как часто и когда агент публикует статьи. Оставьте день и час пустыми, чтобы посты выходили равномерно.',
  postsPerWeekLabel: 'Постов в неделю',
  postsPerWeekHint: `${MIN_POSTS_PER_WEEK}–${MAX_POSTS_PER_WEEK} в неделю.`,
  weekdayLabel: 'Предпочтительный день недели',
  weekdayAny: 'Любой день',
  hoursLabel: 'Предпочтительный час (по местному времени)',
  hoursAny: 'Любой час',
  timezoneLabel: 'Часовой пояс',
  saveCta: 'Сохранить расписание',
  savingCta: 'Сохраняем…',
  savedBanner: 'Сохранено.',
  nextSlotLabel: 'Следующий слот',
  errorBanner: 'Сохранить расписание не получилось.',
  autoScheduleLabel: 'Автопланирование',
  autoScheduleHint: 'Когда выключено, агент ждёт «Сгенерировать сейчас».',
  errors: {
    body: 'Запрос не прочитан. Обновите страницу и попробуйте снова.',
    unauthorized: 'Войдите снова.',
    notFound: 'Такого сайта нет в вашем аккаунте.',
    postsPerWeek: `Постов в неделю — целое число от ${MIN_POSTS_PER_WEEK} до ${MAX_POSTS_PER_WEEK}.`,
    preferredWeekday: 'День недели — от 0 (воскресенье) до 6 (суббота) или пусто.',
    preferredHour: 'Час — от 0 до 23 или пусто.',
    timezone: 'Часовой пояс — IANA-имя, например Europe/Moscow.',
  },
};

export function getScheduleCopy(locale: 'en' | 'ru'): ScheduleCopy {
  return locale === 'ru' ? ru : en;
}
