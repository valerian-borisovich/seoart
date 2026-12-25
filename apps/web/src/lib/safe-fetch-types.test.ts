import { describe, expect, it } from 'vitest';

import { DEFAULT_TIMEOUT_MS, SafeFetchError, type SafeFetchErrorCode } from './safe-fetch-types';

/** Шаблонные сообщения: ровно те, что заданы в модуле, никаких внешних строк. */
const TEMPLATES: ReadonlyArray<readonly [SafeFetchErrorCode, string]> = [
  ['invalid_url', 'invalid or unsupported URL'],
  ['blocked', 'blocked: non-public address'],
  ['timeout', 'request timed out'],
  ['network', 'network error'],
];

describe('SafeFetchError', () => {
  for (const [code, message] of TEMPLATES) {
    it(`${code}: Error с фиксированным кодом и шаблонным сообщением`, () => {
      const err = new SafeFetchError(code);

      expect(err).toBeInstanceOf(Error);
      expect(err).toBeInstanceOf(SafeFetchError);
      expect(err.name).toBe('SafeFetchError');
      expect(err.code).toBe(code);
      expect(err.message).toBe(message);
      expect(String(err)).toBe(`SafeFetchError: ${message}`);
    });
  }

  it('конструктор принимает только код: посторонний текст в сообщение не попадает', () => {
    expect(SafeFetchError.length).toBe(1);

    const secret = 'http://user:pass@10.0.0.1/internal?token=abc';
    for (const [code, message] of TEMPLATES) {
      const err = new SafeFetchError(code);

      expect(err.message).toBe(message);
      expect(err.message).not.toContain(secret);
    }
  });

  it('все четыре кода различимы по сообщениям', () => {
    const messages = TEMPLATES.map(([code]) => new SafeFetchError(code).message);

    expect(new Set(messages).size).toBe(TEMPLATES.length);
  });
});

describe('DEFAULT_TIMEOUT_MS', () => {
  it('равен 10 секундам', () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(10_000);
  });
});
