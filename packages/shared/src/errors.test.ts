import { describe, expect, it } from 'vitest';

import {
  APP_ERROR_CODES,
  APP_ERROR_HTTP_STATUS,
  AppError,
  isAppError,
  toAppError,
} from './errors';

describe('AppError', () => {
  it('у каждого кода есть HTTP-статус', () => {
    for (const code of APP_ERROR_CODES) {
      expect(APP_ERROR_HTTP_STATUS[code]).toBeTypeOf('number');
    }
  });

  it('берёт httpStatus из таблицы кодов', () => {
    expect(new AppError('validation_error', 'криво').httpStatus).toBe(400);
    expect(new AppError('unauthorized', 'нет доступа').httpStatus).toBe(401);
    expect(new AppError('rate_limited', 'часто').httpStatus).toBe(429);
    expect(new AppError('external_service_error', 'почта молчит').httpStatus).toBe(502);
  });

  it('email_not_verified — код из списка и 403: вход есть, но доступ закрыт', () => {
    expect(APP_ERROR_CODES).toContain('email_not_verified');
    expect(APP_ERROR_HTTP_STATUS.email_not_verified).toBe(403);

    const error = new AppError('email_not_verified', 'Подтвердите email, чтобы войти', {
      details: { reason: 'email_not_verified' },
    });

    expect(error.code).toBe('email_not_verified');
    expect(error.httpStatus).toBe(403);
    expect(error.toJSON()).toEqual({
      error: {
        code: 'email_not_verified',
        message: 'Подтвердите email, чтобы войти',
        details: { reason: 'email_not_verified' },
      },
    });
  });

  it('остаётся Error и узнаётся через instanceof после наследования', () => {
    const error = new AppError('not_found', 'статьи нет');

    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
    expect(error.name).toBe('AppError');
    expect(error.message).toBe('статьи нет');
    expect(isAppError(error)).toBe(true);
    expect(isAppError(new Error('обычная'))).toBe(false);
  });

  it('в JSON не отдаёт details, когда его нет', () => {
    const json = new AppError('conflict', 'email занят').toJSON();

    expect(json).toEqual({ error: { code: 'conflict', message: 'email занят' } });
    expect('details' in json.error).toBe(false);
  });

  it('в JSON отдаёт details, когда он задан', () => {
    const json = new AppError('validation_error', 'поля кривые', {
      details: { fields: [{ path: 'email', message: 'нужен корректный email' }] },
    }).toJSON();

    expect(json.error.details).toEqual({
      fields: [{ path: 'email', message: 'нужен корректный email' }],
    });
  });

  it('сохраняет первочину, не показывая её наружу', () => {
    const cause = new TypeError('внутренности');
    const error = new AppError('internal_error', 'Внутренняя ошибка', { cause });

    expect(error.cause).toBe(cause);
    expect(JSON.stringify(error.toJSON())).not.toContain('внутренности');
  });
});

describe('toAppError', () => {
  it('свою ошибку возвращает тем же объектом', () => {
    const error = new AppError('forbidden', 'нельзя');

    expect(toAppError(error)).toBe(error);
  });

  it('чужую ошибку прячет за internal_error, детали оставляет в cause', () => {
    const error = toAppError(new TypeError('reading x'));

    expect(error.code).toBe('internal_error');
    expect(error.httpStatus).toBe(500);
    expect(error.message).toBe('Внутренняя ошибка');
    expect(error.cause).toBe('TypeError: reading x');
  });

  it('не-ошибку приводит к строке в cause', () => {
    expect(toAppError('redis down').cause).toBe('redis down');
    expect(toAppError(null).code).toBe('internal_error');
  });
});
