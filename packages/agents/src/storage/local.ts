/**
 * Локальное файловое хранилище: каталог внутри контейнера.
 *
 * Это первая реализация интерфейса `Storage`; в проде к ней добавится S3 или
 * CDN-совместимое хранилище — вызывающий код этого не заметит, потому что
 * наружу торчат только `put` и `getUrl`.
 *
 * Окружение читается лениво (только когда значение не передали явно): тесты и
 * локальный прогон создают хранилище в временном каталоге и не зависят от
 * полного `.env`.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { AppError, getEnv } from '@seoart/shared';
import { assertStorageKey, assertStorageMime } from './keys';

/** Что хранилище сообщает о записанном объекте. */
export interface StorageObject {
  readonly key: string;
  readonly mime: string;
  /** Публичный адрес, по которому объект отдаётся наружу. */
  readonly url: string;
  readonly size: number;
}

/** Хранилище файлов: положили байты по ключу, получили адрес. */
export interface Storage {
  /**
   * Записать байты по ключу. Ключ обязателен уникальным: перезапись чужого
   * файла — ошибка `conflict`, а не тихое затирание.
   *
   * @throws AppError `validation_error` (кривой ключ или MIME),
   * `conflict` (файл уже есть), `internal_error` (сбой диска).
   */
  put(key: string, bytes: Uint8Array, mime: string): Promise<StorageObject>;
  /** Публичный адрес объекта; существует ли файл — не проверяется. */
  getUrl(key: string): string;
}

export interface LocalStorageOptions {
  /** По умолчанию `STORAGE_DIR` из окружения. */
  readonly rootDir?: string;
  /** По умолчанию `${APP_URL}/media`. */
  readonly publicBaseUrl?: string;
}

/** Префикс публичных адресов: его раздаёт web-приложение (route `/media/...`). */
const PUBLIC_URL_PATH = '/media';

/** Код ошибки Node из исключения файловой системы (`EEXIST`, `EACCES`, …). */
function errorCode(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) {
    return undefined;
  }
  const code = (cause as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function rootDirOf(options: LocalStorageOptions): string {
  // Относительный STORAGE_DIR трактуем от cwd процесса — так работает и
  // `/app/.storage` в контейнере, и временный каталог в тестах.
  return resolve(options.rootDir ?? getEnv().STORAGE_DIR);
}

function publicBaseUrlOf(options: LocalStorageOptions): string {
  const base = options.publicBaseUrl ?? `${getEnv().APP_URL}${PUBLIC_URL_PATH}`;
  return base.replace(/\/+$/, '');
}

/**
 * Превратить ключ в путь внутри корня хранилища.
 *
 * Вторая линия обороны: `assertStorageKey` уже запретил `..`, абсолютные пути
 * и обратные слэши, но мы дополнительно убеждаемся, что нормализованный путь
 * не вышел за корень. Так ошибка сборки пути не превращается в запись в
 * `/etc` или в чужой проект.
 */
function pathInsideRoot(rootDir: string, key: string): string {
  const target = resolve(rootDir, ...key.split('/'));
  const relativePath = relative(rootDir, target);
  if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new AppError('validation_error', 'Ключ выходит за пределы хранилища', {
      details: { reason: 'path_escape' },
    });
  }
  return target;
}

/**
 * Создать локальное хранилище. Каталог создаётся при первой записи (`mkdir`
 * рекурсивно), предсоздавать его при старте процесса не нужно.
 */
export function createLocalStorage(options: LocalStorageOptions = {}): Storage {
  function urlOf(key: string): string {
    // Ключ уже прошёл проверку алфавита ([a-z0-9._-] и '/'), поэтому его можно
    // вставлять в URL без экранирования: там нечему кодироваться.
    return `${publicBaseUrlOf(options)}/${key}`;
  }

  return {
    async put(key: string, bytes: Uint8Array, mime: string): Promise<StorageObject> {
      const storageKey = assertStorageKey(key);
      const normalizedMime = assertStorageMime(mime);
      const target = pathInsideRoot(rootDirOf(options), storageKey);

      try {
        await mkdir(dirname(target), { recursive: true });
        // `wx`: файл не должен существовать — иначе два артефакта сошлются на
        // один адрес, и страница клиента покажет чужую картинку.
        await writeFile(target, bytes, { flag: 'wx' });
      } catch (cause) {
        if (errorCode(cause) === 'EEXIST') {
          throw new AppError('conflict', 'Файл с таким ключом уже существует', {
            details: { reason: 'exists' },
          });
        }
        const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
        throw new AppError('internal_error', 'Не удалось записать файл в хранилище', {
          cause: reason,
        });
      }

      return {
        key: storageKey,
        mime: normalizedMime,
        url: urlOf(storageKey),
        size: bytes.byteLength,
      };
    },

    getUrl(key: string): string {
      return urlOf(assertStorageKey(key));
    },
  };
}
