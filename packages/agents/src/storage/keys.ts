/**
 * Ключи хранилища: алфавит, длина и уникальность имён.
 *
 * Ключ — это путь внутри хранилища (`covers/kofemolka-dlya-doma-9f2c1a.png`),
 * и он же часть публичного URL. Значит, ключ приходит из данных, которым мы
 * не верим полностью (заголовок статьи, имя загруженного файла), а по нему
 * файловая система потом ищет файл. Отсюда три правила:
 *
 * 1. Ограниченный алфавит: строчные латинские буквы, цифры, `-`, `_`, `.`, `/`.
 * 2. Сегмент не может начинаться с точки — поэтому `..`, `.` и dotfiles
 *    (`..%2f` после декодирования тоже) в ключ не проходят.
 * 3. Имя содержит случайную приписку: две генерации обложки для одной статьи
 *    не затирают файл друг друга.
 */

import { randomBytes } from 'node:crypto';
import { AppError } from '@seoart/shared';

/** Максимальная длина ключа: с запасом покрывает `covers/<slug>-<entropy>.png`. */
export const STORAGE_KEY_MAX_LENGTH = 200;

/** Один сегмент пути (каталог или файл) не длиннее имени файла в большинстве ФС. */
export const STORAGE_SEGMENT_MAX_LENGTH = 64;

/**
 * Сегмент ключа: первый символ — буква или цифра, дальше те же плюс `-`, `_`, `.`.
 * Именно запрет точки в начале отрезает `.` и `..`, а отсутствие заглавных и
 * юникода делает ключ предсказуемым для URL.
 */
const SEGMENT_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/** Причина отказа в ключе. */
export type StorageKeyReason =
  | 'empty'
  | 'too_long'
  | 'absolute'
  | 'backslash'
  | 'traversal'
  | 'empty_segment'
  | 'alphabet';

export interface StorageKeyRejection {
  readonly ok: false;
  readonly reason: StorageKeyReason;
  readonly hint: string;
}

export type StorageKeyResult = { readonly ok: true; readonly key: string } | StorageKeyRejection;

/**
 * Проверить ключ. Чистая функция: ничего не трогает на диске, отказ —
 * значение, а не исключение.
 */
export function checkStorageKey(key: string): StorageKeyResult {
  const trimmed = key.trim();
  if (trimmed === '') {
    return { ok: false, reason: 'empty', hint: 'ключ пустой' };
  }
  if (trimmed.length > STORAGE_KEY_MAX_LENGTH) {
    return {
      ok: false,
      reason: 'too_long',
      hint: `ключ длиннее ${STORAGE_KEY_MAX_LENGTH} символов`,
    };
  }
  if (trimmed.includes('\\')) {
    return { ok: false, reason: 'backslash', hint: 'обратный слэш запрещён' };
  }
  if (trimmed.startsWith('/')) {
    return { ok: false, reason: 'absolute', hint: 'ключ не может быть абсолютным путём' };
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      return { ok: false, reason: 'traversal', hint: 'выход за пределы каталога запрещён' };
    }
    if (segment === '') {
      return { ok: false, reason: 'empty_segment', hint: 'пустой сегмент пути запрещён' };
    }
    if (segment.includes('..')) {
      return { ok: false, reason: 'traversal', hint: 'две подряд идущие точки запрещены' };
    }
    if (segment.length > STORAGE_SEGMENT_MAX_LENGTH) {
      return {
        ok: false,
        reason: 'too_long',
        hint: `сегмент длиннее ${STORAGE_SEGMENT_MAX_LENGTH} символов`,
      };
    }
    if (!SEGMENT_PATTERN.test(segment)) {
      return {
        ok: false,
        reason: 'alphabet',
        hint: 'сегмент содержит недопустимые символы',
      };
    }
  }

  return { ok: true, key: trimmed };
}

/**
 * То же, но отказ — `AppError` с кодом `validation_error`: у вызывающего кода
 * ключ уже пришёл из данных, и продолжать нельзя.
 */
export function assertStorageKey(key: string): string {
  const result = checkStorageKey(key);
  if (result.ok) {
    return result.key;
  }
  throw new AppError('validation_error', 'Недопустимый ключ хранилища', {
    details: { reason: result.reason },
  });
}

/**
 * MIME, которые хранилище готово отдавать наружу.
 *
 * Отдаём с того же домена, что и приложение, поэтому запрещён любой контент,
 * который браузер исполнит: `image/svg+xml` и `text/html` — это XSS (межсайтовый
 * скрипттинг) с нашего адреса. Расширяем список явно, а не «всё, кроме».
 */
export const STORAGE_MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
  'text/markdown': 'md',
  'application/json': 'json',
  'text/csv': 'csv',
  'text/plain': 'txt',
};

export type StorageMimeReason = 'empty' | 'unsupported';

export type StorageMimeResult =
  | { readonly ok: true; readonly mime: string }
  | { readonly ok: false; readonly reason: StorageMimeReason; readonly hint: string };

/** Проверить MIME (без параметров вида `; charset=…`). */
export function checkStorageMime(rawMime: string): StorageMimeResult {
  const mime = rawMime.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (mime === '') {
    return { ok: false, reason: 'empty', hint: 'MIME-тип не указан' };
  }
  const extension = STORAGE_MIME_EXTENSIONS[mime];
  if (extension === undefined) {
    return { ok: false, reason: 'unsupported', hint: `тип ${mime} в хранилище запрещён` };
  }
  return { ok: true, mime };
}

export function assertStorageMime(rawMime: string): string {
  const result = checkStorageMime(rawMime);
  if (result.ok) {
    return result.mime;
  }
  throw new AppError('validation_error', 'Недопустимый MIME-тип файла', {
    details: { reason: result.reason },
  });
}

/** Расширение файла по MIME; неизвестный тип — `bin` (до проверки MIME не доходит). */
export function extensionForMime(mime: string): string {
  const normalized = mime.trim().toLowerCase().split(';')[0] ?? '';
  return STORAGE_MIME_EXTENSIONS[normalized] ?? 'bin';
}

/** Транслитерация кириллицы: заголовок статьи у нас часто русский. */
const TRANSLITERATION: Readonly<Record<string, string>> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

/**
 * Сделать из произвольной строки безопасный сегмент: транслит, строчные,
 * дефисы вместо всего остального, без ведущих и замыкающих дефисов.
 * Пустая строка на выходе — нормальный случай: вызывающий код подставит своё.
 */
export function slugify(value: string, maxLength = STORAGE_SEGMENT_MAX_LENGTH): string {
  const transliterated = value
    .trim()
    .toLowerCase()
    .replace(/[а-яё]/g, (char: string) => TRANSLITERATION[char] ?? char);
  const collapsed = transliterated
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return collapsed;
}

/** Случайная приписка к имени: 8 hex-символов, совпадение имён практически исключено. */
export function randomEntropy(): string {
  return randomBytes(4).toString('hex');
}

/** Приписка только из безопасных символов: её могут передать извне. */
function sanitizeEntropy(value: string): string {
  const cleaned = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return cleaned === '' ? randomEntropy() : cleaned.slice(0, 16);
}

/**
 * Собрать ключ: `<prefix>/<slug>-<entropy>.<extension>`.
 *
 * Пример: `covers/kofemolka-dlya-doma-4b71c0de.png`. Имя и префикс приходят из
 * данных (заголовок статьи, id проекта), поэтому оба проходят санитайз, а
 * готовый ключ проверяется тем же `assertStorageKey`.
 *
 * @throws AppError `validation_error` — если MIME запрещён или ключ не собрался.
 */
export function buildStorageKey(input: {
  readonly name: string;
  readonly mime: string;
  readonly prefix?: string;
  /** Приписка для уникальности; в тестах передаётся явно, в проде — случайная. */
  readonly entropy?: string;
}): string {
  const mime = assertStorageMime(input.mime);
  const extension = extensionForMime(mime);
  const entropy = sanitizeEntropy(input.entropy ?? randomEntropy());

  const slugBudget = Math.max(
    4,
    STORAGE_SEGMENT_MAX_LENGTH - entropy.length - extension.length - 2,
  );
  const slug = slugify(input.name, slugBudget);
  const fileSegment = slug === '' ? `file-${entropy}.${extension}` : `${slug}-${entropy}.${extension}`;

  const prefix = (input.prefix ?? '').trim();
  const prefixSegments = prefix
    .split('/')
    .map((segment) => slugify(segment, STORAGE_SEGMENT_MAX_LENGTH))
    .filter((segment) => segment !== '');
  return assertStorageKey([...prefixSegments, fileSegment].join('/'));
}
