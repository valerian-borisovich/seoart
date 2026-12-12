import { describe, expect, it } from 'vitest';

import { AppError } from '@seoart/shared';
import {
  arraySchema,
  booleanSchema,
  enumSchema,
  httpUrlSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
} from './schema';

/**
 * Схема — общий инструмент всех шагов: ею проверяется и ответ модели, и то,
 * что шаг отдаёт наружу. Проверяем нормализацию, вложенные пути ошибок и
 * поведение на «почти правильных» данных модели.
 */

function expectValidationError(call: () => unknown, path: string): void {
  try {
    call();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe('validation_error');
    expect((appError.details as { readonly path: string }).path).toBe(path);
    return;
  }
  throw new Error('Ожидали ошибку валидации, но вызов прошёл');
}

describe('stringSchema', () => {
  it('сворачивает пробелы и обрезает концы', () => {
    expect(stringSchema().parse('  Кофемолка\n  для  дома ')).toBe('Кофемолка для дома');
  });

  it('не трогает переносы в markdown-поле', () => {
    const markdown = stringSchema({ normalize: 'none' });
    expect(markdown.parse('\n## Раздел\n\nТекст\n')).toBe('## Раздел\n\nТекст');
  });

  it('отклоняет короткое и слишком длинное значение с путём до поля', () => {
    expectValidationError(() => stringSchema({ minLength: 5 }).parse('аб'), '$');
    expectValidationError(() => stringSchema({ maxLength: 2 }).parse('abc'), '$');
  });
});

describe('objectSchema', () => {
  const userSchema = objectSchema({
    name: stringSchema({ minLength: 1 }),
    age: optionalSchema(numberSchema({ integer: true, min: 0, max: 120 })),
  });

  it('отбрасывает неизвестные ключи и не создаёт отсутствующие необязательные', () => {
    expect(userSchema.parse({ name: 'Аня', age: null, extra: 1 })).toEqual({ name: 'Аня' });
  });

  it('валидирует вложенные поля и сообщает путь до проблемы', () => {
    const pageSchema = objectSchema({
      sections: arraySchema(objectSchema({ heading: stringSchema({ minLength: 2 }) })),
    });

    expectValidationError(() => pageSchema.parse({ sections: [{ heading: 'Раздел' }, {}] }), 'sections[1].heading');
  });

  it('число, boolean и enum проверяются строго', () => {
    expect(numberSchema({ integer: true }).parse(12)).toBe(12);
    expectValidationError(() => numberSchema({ integer: true }).parse(1.5), '$');
    expect(booleanSchema().parse(false)).toBe(false);
    expect(enumSchema(['a', 'b'] as const).parse('a')).toBe('a');
    expectValidationError(() => enumSchema(['a', 'b'] as const).parse('c'), '$');
  });
});

describe('httpUrlSchema', () => {
  it('нормализует адрес и отклоняет чужие схемы', () => {
    expect(httpUrlSchema().parse('https://example.com/blog')).toBe('https://example.com/blog');
    expect(httpUrlSchema().parse(' http://example.com ')).toBe('http://example.com/');
    expectValidationError(() => httpUrlSchema().parse('javascript:alert(1)'), '$');
    expectValidationError(() => httpUrlSchema().parse('не-url'), '$');
  });

  it('null в необязательном поле означает «значения нет»', () => {
    const schema = optionalSchema(stringSchema());
    expect(schema.parse(null)).toBeUndefined();
    expect(schema.parse(undefined)).toBeUndefined();
    expect(schema.parse('  текст ')).toBe('текст');
  });
});
