import { describe, expect, it } from 'vitest';

import { AppError } from '@seoart/shared';

import { emailSchema, parseInput, passwordSchema, tokenSchema } from './validation';

/** Первая ссылка parseInput — любая zod-схема; тип выводим из самой функции. */
type AnySchema = Parameters<typeof parseInput>[0];

/**
 * Вытащить список полей из AppError, которую бросает parseInput.
 * Именно `details.fields` показывает форма регистрации, поэтому проверяем
 * и текст, и имя поля.
 */
function fieldsOfError(schema: AnySchema, value: unknown): Array<{ path: string; message: string }> {
  try {
    parseInput(schema, value);
  } catch (error) {
    if (error instanceof AppError) {
      return (error.details as { fields: Array<{ path: string; message: string }> }).fields;
    }
    throw error;
  }
  throw new Error('ожидалась ошибка валидации');
}

describe('emailSchema', () => {
  it('нормализует регистр и пробелы до валидации', () => {
    expect(parseInput(emailSchema, '  Ivan@Example.COM ')).toBe('ivan@example.com');
  });

  it('отклоняет мусор с человеческим сообщением', () => {
    expect(() => parseInput(emailSchema, 'ivan@')).toThrow(AppError);
    expect(fieldsOfError(emailSchema, 'ivan@')).toEqual([
      { path: 'value', message: 'нужен корректный email' },
    ]);
  });

  it('не принимает не-строку', () => {
    expect(fieldsOfError(emailSchema, 42).length).toBeGreaterThan(0);
  });
});

describe('tokenSchema и passwordSchema', () => {
  it('пустое значение — ошибка с указанием поля и текста', () => {
    expect(fieldsOfError(tokenSchema, '')).toEqual([{ path: 'value', message: 'требуется токен' }]);
    expect(fieldsOfError(passwordSchema, '')).toEqual([
      { path: 'value', message: 'нужен пароль' },
    ]);
  });

  it('непустое значение проходит как есть', () => {
    expect(parseInput(tokenSchema, 'abc123')).toBe('abc123');
    expect(parseInput(passwordSchema, '  пробелы  ')).toBe('  пробелы  ');
  });
});
