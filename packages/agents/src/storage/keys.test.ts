import { AppError, isAppError } from '@seoart/shared';
import { describe, expect, it } from 'vitest';

import {
  assertStorageKey,
  assertStorageMime,
  buildStorageKey,
  checkStorageKey,
  checkStorageMime,
  extensionForMime,
  slugify,
  STORAGE_KEY_MAX_LENGTH,
  STORAGE_SEGMENT_MAX_LENGTH,
} from './keys';

/** Причина отказа по ключу — чтобы проверять её, а не объект целиком. */
function keyReason(key: string): string {
  const result = checkStorageKey(key);
  return result.ok ? 'ok' : result.reason;
}

function mimeReason(mime: string): string {
  const result = checkStorageMime(mime);
  return result.ok ? 'ok' : result.reason;
}

describe('checkStorageKey', () => {
  it('принимает ключи из ограниченного алфавита', () => {
    for (const key of [
      'a',
      'cover.png',
      'covers/kofemolka-dlya-doma-4b71c0de.png',
      'articles/2026/obzor_v1-2.final.md',
    ]) {
      expect(keyReason(key)).toBe('ok');
    }
  });

  it('запрещает выход за пределы каталога в любом виде', () => {
    expect(keyReason('../etc/passwd')).toBe('traversal');
    expect(keyReason('covers/../../etc/passwd')).toBe('traversal');
    expect(keyReason('covers/../secret.png')).toBe('traversal');
    expect(keyReason('..')).toBe('traversal');
    expect(keyReason('.')).toBe('traversal');
    expect(keyReason('a/..')).toBe('traversal');
    // Кодированный traversal тоже: `%` нет в алфавите.
    expect(keyReason('covers/%2e%2e/etc/passwd')).toBe('alphabet');
    expect(keyReason('covers\\..\\windows')).toBe('backslash');
  });

  it('запрещает абсолютный путь, пустой ключ и пустые сегменты', () => {
    expect(keyReason('')).toBe('empty');
    expect(keyReason('   ')).toBe('empty');
    expect(keyReason('/etc/passwd')).toBe('absolute');
    expect(keyReason('covers//x.png')).toBe('empty_segment');
    expect(keyReason('covers/')).toBe('empty_segment');
  });

  it('запрещает заглавные, юникод, точки в начале сегмента и пробелы', () => {
    expect(keyReason('Covers/x.png')).toBe('alphabet');
    expect(keyReason('covers/кофемолка.png')).toBe('alphabet');
    expect(keyReason('.hidden')).toBe('alphabet');
    expect(keyReason('covers/.env')).toBe('alphabet');
    expect(keyReason('covers/my file.png')).toBe('alphabet');
    expect(keyReason('covers/a?b.png')).toBe('alphabet');
  });

  it('следит за длиной ключа и сегмента', () => {
    expect(keyReason(`covers/${'a'.repeat(STORAGE_SEGMENT_MAX_LENGTH + 1)}.png`)).toBe('too_long');
    const longKey = [
      'a',
      'b'.repeat(STORAGE_SEGMENT_MAX_LENGTH),
      'c'.repeat(STORAGE_SEGMENT_MAX_LENGTH),
      'd'.repeat(STORAGE_SEGMENT_MAX_LENGTH),
      'e'.repeat(STORAGE_SEGMENT_MAX_LENGTH),
    ].join('/');
    expect(longKey.length).toBeGreaterThan(STORAGE_KEY_MAX_LENGTH);
    expect(keyReason(longKey)).toBe('too_long');
  });

  it('assertStorageKey отдаёт строку и бросает validation_error', () => {
    expect(assertStorageKey('covers/x.png')).toBe('covers/x.png');
    expect(assertStorageKey('  covers/x.png  ')).toBe('covers/x.png');

    try {
      assertStorageKey('../x');
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      expect((error as AppError).code).toBe('validation_error');
      expect((error as AppError).details).toEqual({ reason: 'traversal' });
      return;
    }
    throw new Error('ожидалась ошибка');
  });
});

describe('checkStorageMime и extensionForMime', () => {
  it('разрешает картинки и текстовые артефакты, нормализует регистр и параметры', () => {
    expect(mimeReason('image/png')).toBe('ok');
    expect(mimeReason('IMAGE/JPEG;charset=binary')).toBe('ok');
    expect(assertStorageMime(' Image/WebP ')).toBe('image/webp');
    expect(mimeReason('text/markdown')).toBe('ok');
  });

  it('запрещает исполняемый браузером контент', () => {
    expect(mimeReason('image/svg+xml')).toBe('unsupported');
    expect(mimeReason('text/html')).toBe('unsupported');
    expect(mimeReason('application/xhtml+xml')).toBe('unsupported');
    expect(mimeReason('application/octet-stream')).toBe('unsupported');
    expect(mimeReason('')).toBe('empty');
  });

  it('подбирает расширение', () => {
    expect(extensionForMime('image/png')).toBe('png');
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('IMAGE/PNG; charset=x')).toBe('png');
    expect(extensionForMime('изображение/неизвестно')).toBe('bin');
  });
});

describe('slugify', () => {
  it('транслитерирует кириллицу и схлопывает разделители', () => {
    expect(slugify('Как выбрать кофемолку?')).toBe('kak-vybrat-kofemolku');
    expect(slugify('  Обзор   2026 — жерновые/лезвийные  ')).toBe('obzor-2026-zhernovye-lezviynye');
    expect(slugify('Съедобное-и-не очень')).toBe('sedobnoe-i-ne-ochen');
  });

  it('обрезает по maxLength без висячего дефиса и возвращает пустую строку для мусора', () => {
    expect(slugify('кофемолка для дома', 9)).toBe('kofemolka');
    expect(slugify('кофемолка для дома', 12)).toBe('kofemolka-dl');
    expect(slugify('!!! ???')).toBe('');
  });
});

describe('buildStorageKey', () => {
  it('собирает `<prefix>/<slug>-<entropy>.<extension>`', () => {
    expect(
      buildStorageKey({
        name: 'Как выбрать кофемолку',
        mime: 'image/png',
        prefix: 'covers',
        entropy: '4b71c0de',
      }),
    ).toBe('covers/kak-vybrat-kofemolku-4b71c0de.png');
  });

  it('без префикса кладёт файл в корень хранилища', () => {
    expect(buildStorageKey({ name: 'Обзор', mime: 'text/markdown', entropy: 'AA11' })).toBe(
      'obzor-aa11.md',
    );
  });

  it('чистит префикс и имя, а случайную приписку делает короткой и строчной', () => {
    const key = buildStorageKey({
      name: '../../etc/passwd',
      mime: 'image/png',
      prefix: '../Covers/2026',
      entropy: 'DE AD BE EF!!',
    });

    expect(key).toBe('covers/2026/etc-passwd-deadbeef.png');
    expect(checkStorageKey(key).ok).toBe(true);
  });

  it('без явной приписки имена различаются', () => {
    const first = buildStorageKey({ name: 'Обложка', mime: 'image/png' });
    const second = buildStorageKey({ name: 'Обложка', mime: 'image/png' });

    expect(first).not.toBe(second);
    expect(first).toMatch(/^oblozhka-[0-9a-f]{8}\.png$/);
  });

  it('длинное имя обрезает так, чтобы ключ остался валидным', () => {
    const key = buildStorageKey({
      name: 'очень'.repeat(30),
      mime: 'image/png',
      prefix: 'covers',
      entropy: '0000ffff',
    });

    expect(key.length).toBeLessThanOrEqual(STORAGE_KEY_MAX_LENGTH);
    expect(checkStorageKey(key).ok).toBe(true);
  });

  it('запрещённый MIME — validation_error', () => {
    expect(() =>
      buildStorageKey({ name: 'обложка', mime: 'image/svg+xml', entropy: '01' }),
    ).toThrowError(/MIME/);
  });
});
