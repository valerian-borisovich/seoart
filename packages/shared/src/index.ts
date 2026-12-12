/**
 * Общий пакет @seoart/shared: окружение, ошибки, константы домена и чистые
 * правила, которые считают одинаково web и worker (расписание публикаций,
 * деньги). Логика одного приложения сюда не переезжает: только то, чем
 * пользуются оба, — иначе два расчёта одного правила расходятся.
 */

export * from './billing';
export * from './client-pricing';
export * from './constants';
export * from './env';
export * from './errors';
export * from './schedule';
