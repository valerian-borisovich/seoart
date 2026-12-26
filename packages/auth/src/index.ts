/**
 * Аутентификация: регистрация, подтверждение email, сессии, сброс пароля.
 *
 * HTTP-а тут нет (ADR 0006): функции получают подключённую базу и обычные
 * аргументы, наружу отдают `AppError`. Route handler в web остаётся тонким —
 * разобрать запрос, вызвать сервис, поставить cookie.
 */

/** Тип подключения: ради него вызывающему не нужно импортировать весь пакет db. */
export type { Db } from '@seoart/db';

export * from './login';
export * from './notifications';
export * from './oauth';
export * from './password';
export * from './referral';
export * from './register';
export * from './reset';
export * from './sessions';
export * from './tokens';
export * from './verify';
