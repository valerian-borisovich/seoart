import { describe, expect, it } from 'vitest';
import { AppError } from '@seoart/shared';

import { describeError, ERROR_MESSAGE_MAX_LENGTH, truncate } from './errors';

describe('описание ошибки для журнала', () => {
  it('у AppError показывает код и сообщение', () => {
    const error = new AppError('external_service_error', 'OpenRouter вернул 503');
    expect(describeError(error)).toBe('[external_service_error] OpenRouter вернул 503');
  });

  it('добавляет cause, когда он есть', () => {
    const error = new AppError('external_service_error', 'Шаг write не выполнен', {
      cause: new Error('socket hang up'),
    });
    expect(describeError(error)).toBe('[external_service_error] Шаг write не выполнен: socket hang up');
  });

  it('обычную ошибку и строку отдаёт текстом', () => {
    expect(describeError(new Error('диска нет'))).toBe('диска нет');
    expect(describeError('просто строка')).toBe('просто строка');
    expect(describeError(undefined)).toBe('undefined');
  });

  it('обрезает длинные сообщения: в articles.error не попадёт ответ провайдера на 100 КБ', () => {
    const long = new Error('x'.repeat(ERROR_MESSAGE_MAX_LENGTH * 3));
    const described = describeError(long);
    expect(described.length).toBe(ERROR_MESSAGE_MAX_LENGTH);
    expect(described.endsWith('…')).toBe(true);
  });

  it('truncate не трогает короткие строки и оставляет многоточие у длинных', () => {
    expect(truncate('abc', 5)).toBe('abc');
    expect(truncate('abcdefg', 5)).toBe('abcd…');
    expect(truncate('abcdefg', 1)).toBe('…');
  });
});
