import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));

import { cookies } from 'next/headers';

import { DEFAULT_LOCALE, LOCALE_COOKIE, getLocale, parseLocale } from './index';

const cookiesMock = vi.mocked(cookies);

/** Задаём cookie `seoart_locale` со значением `value` (или не ставим). */
function withCookie(value: string | undefined): void {
  cookiesMock.mockResolvedValue({
    get: (name: string) =>
      name === LOCALE_COOKIE && value !== undefined ? { value } : undefined,
  } as never);
}

describe('parseLocale', () => {
  it('известные локали приходят как есть', () => {
    expect(parseLocale('ru')).toBe('ru');
    expect(parseLocale('en')).toBe('en');
  });

  it('отсутствие значения — null', () => {
    expect(parseLocale(null)).toBeNull();
    expect(parseLocale(undefined)).toBeNull();
  });

  it('пустая строка и мусор — null', () => {
    expect(parseLocale('')).toBeNull();
    expect(parseLocale('fr')).toBeNull();
    expect(parseLocale('hello world')).toBeNull();
  });

  it('регистр и пробелы не приводятся: «RU» и « ru» — не наши локали', () => {
    expect(parseLocale('RU')).toBeNull();
    expect(parseLocale(' ru')).toBeNull();
    expect(parseLocale('ru ')).toBeNull();
  });
});

describe('getLocale', () => {
  it('cookie без override определяет язык', async () => {
    withCookie('ru');
    await expect(getLocale()).resolves.toBe('ru');
  });

  it('валидный ?lang= перебивает cookie', async () => {
    withCookie('ru');
    await expect(getLocale({ lang: 'en' })).resolves.toBe('en');
  });

  it('мусорный ?lang= игнорируется: остаётся cookie', async () => {
    withCookie('ru');
    await expect(getLocale({ lang: 'xx' })).resolves.toBe('ru');
  });

  it('нет cookie и нет override — язык по умолчанию', async () => {
    withCookie(undefined);
    await expect(getLocale()).resolves.toBe(DEFAULT_LOCALE);
  });

  it('нет cookie, но есть ?lang= — язык из запроса', async () => {
    withCookie(undefined);
    await expect(getLocale({ lang: 'ru' })).resolves.toBe('ru');
  });

  it('из массива значений ?lang= берём первое', async () => {
    withCookie('en');
    await expect(getLocale({ lang: ['ru', 'en'] })).resolves.toBe('ru');
  });

  it('мусорная cookie игнорируется: остаётся язык по умолчанию', async () => {
    withCookie('xx');
    await expect(getLocale()).resolves.toBe(DEFAULT_LOCALE);
  });
});
