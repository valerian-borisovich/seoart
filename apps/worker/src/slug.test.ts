import { describe, expect, it } from 'vitest';

import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '@seoart/shared';

import { articlePath, SLUG_FALLBACK, slugifyTitle, uniqueSlug } from './slug';

describe('slug статьи', () => {
  it('транслитерирует русский заголовок', () => {
    expect(slugifyTitle('Как выбрать кофемолку для дома')).toBe('kak-vybrat-kofemolku-dlya-doma');
  });

  it('латиницу приводит к строчным и склеивает через дефис', () => {
    expect(slugifyTitle('  The Best  VPN — 2026 Review! ')).toBe('the-best-vpn-2026-review');
  });

  it('заголовок без букв и цифр даёт запасной slug, а не пустую строку', () => {
    expect(slugifyTitle('?! … -')).toBe(SLUG_FALLBACK);
    expect(slugifyTitle('')).toBe(SLUG_FALLBACK);
  });

  it('режет по maxLength без висячего дефиса и остаётся валидным slug’ом', () => {
    const long = 'o'.repeat(40);
    const slug = slugifyTitle(`${long} ${long}`);
    expect(slug.length).toBeLessThanOrEqual(SLUG_MAX_LENGTH);
    expect(slug.endsWith('-')).toBe(false);
    expect(SLUG_PATTERN.test(slug)).toBe(true);
  });

  it('уникальный slug добавляет счётчик, только когда основание занято', () => {
    expect(uniqueSlug('kofemolka', [])).toBe('kofemolka');
    expect(uniqueSlug('kofemolka', ['kofemolka'])).toBe('kofemolka-2');
    expect(uniqueSlug('kofemolka', ['kofemolka', 'kofemolka-2'])).toBe('kofemolka-3');
  });

  it('счётчик не вылезает за maxLength и остаётся валидным', () => {
    const base = slugifyTitle(`${'a'.repeat(60)} ${'b'.repeat(60)}`);
    const slug = uniqueSlug(base, [base]);
    expect(slug.length).toBeLessThanOrEqual(SLUG_MAX_LENGTH);
    expect(SLUG_PATTERN.test(slug)).toBe(true);
    expect(slug.endsWith('-2')).toBe(true);
  });

  it('путь статьи собирается из каталога блога и slug’а без двойных слэшей', () => {
    expect(articlePath('kofemolka', '/blog')).toBe('/blog/kofemolka');
    expect(articlePath('/kofemolka', 'blog/')).toBe('/blog/kofemolka');
    expect(articlePath('kofemolka', '')).toBe('/kofemolka');
  });
});
