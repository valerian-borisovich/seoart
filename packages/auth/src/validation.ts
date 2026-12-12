/**
 * Проверка входа доменных функций.
 *
 * Вход описываем zod-схемой, а ошибки схемы наружу не выпускаем: превращаем
 * в `AppError('validation_error')` со списком полей — ровно то, что может
 * показать форма регистрации.
 */

import { z } from 'zod';
import { AppError } from '@seoart/shared';

/**
 * Email: нормализуем до валидации — « Ivan@Example.com » и ivan@example.com
 * один и тот же почтовый ящик. В базу уходит только нижний регистр без пробелов.
 */
export const emailSchema = z.preprocess(
  (value: unknown): unknown =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  z.email({ error: 'нужен корректный email' }),
);

/** Токен из письма или из cookie: непустая строка. */
export const tokenSchema = z.string().min(1, { error: 'требуется токен' });

/** Пароль: схема проверяет форму, длину — см. `assertPasswordPolicy`. */
export const passwordSchema = z.string().min(1, { error: 'нужен пароль' });

/** Прогнать значение через схему, ошибки zod перевести в AppError. */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (result.success) {
    return result.data;
  }
  const fields = result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.') || 'value',
    message: issue.message,
  }));
  throw new AppError('validation_error', 'Некорректные данные', { details: { fields } });
}
