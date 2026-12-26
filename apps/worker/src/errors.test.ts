import { describe, expect, it } from 'vitest';
import { AppError } from '@seoart/shared';

import { describeError, ERROR_MESSAGE_MAX_LENGTH, redactSecrets, truncate } from './errors';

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

describe('маскирование секретов (redactSecrets)', () => {
  it('маскирует ключи вида sk-… (sk-, sk-or-, sk-proj-)', () => {
    expect(redactSecrets('ключ sk-abc12345xyz был отклонён')).toBe('ключ *** был отклонён');
    expect(redactSecrets('проверка sk-proj-AbC123_-456')).toBe('проверка ***');
  });

  it('маскирует Bearer <token>', () => {
    expect(redactSecrets('Запрос с Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig упал')).toBe(
      'Запрос с *** упал',
    );
  });

  it('маскирует значение после Authorization: целиком, включая схему и креды', () => {
    expect(redactSecrets('заголовок Authorization: Bearer abc123 отклонён')).toBe(
      'заголовок Authorization: ***',
    );
    expect(redactSecrets('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: ***');
    expect(redactSecrets('Authorization: "Token xyz-123"')).toBe('Authorization: ***');
  });

  it('маскирует длинные hex-строки (32+ символов)', () => {
    const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    expect(redactSecrets(`подпись ${hex} не совпала`)).toBe('подпись *** не совпала');
  });

  it('маскирует длинные base64-подобные токены (32+ символа, padding необязателен)', () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-+/=';
    expect(redactSecrets(`токен ${token} просрочен`)).toBe('токен *** просрочен');
    // Без padding и ровно 32 символа — тоже секрет.
    const bare = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    expect(redactSecrets(`токен ${bare} просрочен`)).toBe('токен *** просрочен');
    // Только строчные буквы и цифры — тоже токен, ограничений на регистр нет.
    expect(redactSecrets('токен abcdefghijklmnopqrstuvwxyz012345 просрочен')).toBe(
      'токен *** просрочен',
    );
  });

  it('маскирует параметры api_key=, key=, token=, password=, secret=', () => {
    expect(redactSecrets('запрос ?api_key=verysecretvalue123 упал')).toBe('запрос ?api_key=*** упал');
    expect(redactSecrets('key=abcd1234 в конфиге')).toBe('key=*** в конфиге');
    expect(redactSecrets('token=xyz9876 невалиден')).toBe('token=*** невалиден');
    expect(redactSecrets('password=hunter2 в логе')).toBe('password=*** в логе');
    expect(redactSecrets('secret=shh-secret-42 в тексте')).toBe('secret=*** в тексте');
  });

  it('не трогает обычный текст: пути, коды, числа, русский', () => {
    const text = 'ошибка в /app/packages/agents/step.js: код invalid_url, строка 42, диск заполнен на 87%';
    expect(redactSecrets(text)).toBe(text);
    // Длинный путь из сегментов — не токен, хотя и длиннее 32 символов.
    const longPath = '/app/packages/agents/errors/index.ts';
    expect(redactSecrets(longPath)).toBe(longPath);
  });

  it('применяется к message и cause в describeError', () => {
    const error = new AppError('external_service_error', 'запрос с ключом sk-abc12345xyzxyz не прошёл', {
      cause: new Error('провайдер ответил: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def'),
    });
    expect(describeError(error)).toBe(
      '[external_service_error] запрос с ключом *** не прошёл: провайдер ответил: ***',
    );
  });
});
