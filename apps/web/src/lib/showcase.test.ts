import { describe, expect, it } from 'vitest';

import { showcaseAccountId } from './showcase';

const ACCOUNT = '3f1a7f2c-8f0e-4c1b-9d2a-0b7c6d5e4f30';

describe('showcaseAccountId', () => {
  it('возвращает UUID аккаунта витрины из окружения', () => {
    expect(showcaseAccountId({ SHOWCASE_ACCOUNT_ID: ACCOUNT })).toBe(ACCOUNT);
  });

  it('обрезает пробелы: значение в .env иногда пишут с отступом', () => {
    expect(showcaseAccountId({ SHOWCASE_ACCOUNT_ID: `  ${ACCOUNT}  ` })).toBe(ACCOUNT);
  });

  it('пустая строка и пробелы — это «не настроено», то есть null', () => {
    expect(showcaseAccountId({ SHOWCASE_ACCOUNT_ID: '' })).toBeNull();
    expect(showcaseAccountId({ SHOWCASE_ACCOUNT_ID: '   ' })).toBeNull();
  });

  it('незаданная переменная — null: витрина пуста (fail closed)', () => {
    expect(showcaseAccountId({ SHOWCASE_ACCOUNT_ID: undefined })).toBeNull();
    expect(showcaseAccountId({})).toBeNull();
  });
});
