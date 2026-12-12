/**
 * Календарь публикаций: реэкспорт из `@seoart/shared`.
 *
 * Реальная логика живёт в `packages/shared/src/schedule.ts` — туда она
 * переехала, потому что тот же расчёт нужен веб-настройкам проекта
 * (частота, день, час, таймзона). Этот файл оставлен как точка импорта для
 * существующего кода и тестов воркера: `import { nextRunAt } from './schedule'`
 * продолжает работать, а второй копии календаря в репозитории нет.
 */

export {
  clampPostsPerWeek,
  DEFAULT_PREFERRED_HOUR,
  DEFAULT_PREFERRED_WEEKDAY,
  DEFAULT_TIMEZONE,
  firstRunAt,
  isIdeaDue,
  isValidHour,
  isValidPostsPerWeek,
  isValidTimeZone,
  isValidWeekday,
  MAX_POSTS_PER_WEEK,
  MAX_PREFERRED_HOUR,
  MAX_PREFERRED_WEEKDAY,
  MIN_POSTS_PER_WEEK,
  MIN_PREFERRED_HOUR,
  MIN_PREFERRED_WEEKDAY,
  nextRunAt,
  nextWallClockSlot,
  parseScheduleSettings,
  periodMs,
  resolveTimeZone,
  scheduleSettingsSchema,
  slotOrigin,
  slotPlanFrom,
  utcMsOfWallClock,
  wallClockOf,
  WEEK_MS,
} from '@seoart/shared';

export type { ScheduleSettings, SlotPlan } from '@seoart/shared';
