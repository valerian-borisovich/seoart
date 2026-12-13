/**
 * GET /media/<ключ> — раздача файлов из локального хранилища (`STORAGE_DIR`).
 *
 * Обложки пишет `packages/agents/src/storage/local.ts`, а публичный адрес
 * собирает как `${APP_URL}/media/<ключ>`. Без этого route файл лежит на диске,
 * но по адресу из ответа API не открывается (шаг 2.4 todo.md). На VPS тот же
 * каталог может раздавать обратный прокси — тогда route остаётся запасным.
 *
 * Ключ приходит из URL, то есть из данных, которым мы не верим: по нему файловая
 * система ищет файл. Поэтому две независимые проверки — алфавит segments'ов и
 * контроль, что нормализованный путь остался внутри корня.
 *
 * `@seoart/web` намеренно не зависит от `@seoart/agents` (web — слой
 * оркестрации), поэтому правила продублированы здесь короткой копией — тот же
 * приём, что и в `src/lib/public-url.ts`. Они совпадают с
 * `packages/agents/src/storage/keys.ts` (`checkStorageKey`,
 * `STORAGE_MIME_EXTENSIONS`) и меняются только вместе.
 *
 * Отказ всегда один и тот же — 404 «нет файла»: по коду ответа нельзя узнать,
 * существовал ли файл и почему запрос отклонён.
 */

import { readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { getEnv, toAppError } from '@seoart/shared';

/** Максимальная длина ключа — как `STORAGE_KEY_MAX_LENGTH` в keys.ts. */
const KEY_MAX_LENGTH = 200;

/** Один сегмент пути — как `STORAGE_SEGMENT_MAX_LENGTH` в keys.ts. */
const SEGMENT_MAX_LENGTH = 64;

/**
 * Сегмент: первая буква или цифра, дальше те же плюс `-`, `_`, `.`.
 * Запрет точки в начале отрезает `.` и `..` (в том числе `%2e%2e` после
 * декодирования), отсутствие заглавных и юникода делает ключ предсказуемым.
 */
const SEGMENT_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * Что отдаём наружу, по расширению файла — зеркало `STORAGE_MIME_EXTENSIONS`
 * из keys.ts. Список белый: `image/svg+xml` и `text/html` запрещены, потому что
 * файлы отдаются с того же домена, что и приложение, и браузер исполнил бы их
 * как наш код (XSS — межсайтовый скрипттинг с нашего адреса).
 */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  txt: 'text/plain',
};

/** Ошибки файловой системы, которые для клиента означают просто «нет файла». */
const MISSING_FILE_CODES: ReadonlySet<string> = new Set([
  'ENOENT',
  'ENOTDIR',
  'EISDIR',
  'EACCES',
  'EPERM',
]);

/** Причина отказа. Внутренняя: наружу уходит только 404 без деталей. */
type PathRejectReason =
  | 'empty'
  | 'too_long'
  | 'absolute'
  | 'backslash'
  | 'empty_segment'
  | 'traversal'
  | 'alphabet'
  | 'path_escape';

type MediaPathRejection = { readonly ok: false; readonly reason: PathRejectReason };

export type MediaPathResult = { readonly ok: true; readonly path: string } | MediaPathRejection;

function rejectPath(reason: PathRejectReason): MediaPathRejection {
  return { ok: false, reason };
}

function notFound(): Response {
  return Response.json({ error: 'not_found' }, { status: 404 });
}

/** Ответ по внутренней ошибке: код и общее сообщение, без стека и путей. */
function internalError(cause: unknown): Response {
  return Response.json(toAppError(cause).toJSON(), { status: 500 });
}

function fsErrorCode(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) {
    return undefined;
  }
  const code = (cause as { readonly code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Превратить ключ в путь внутри корня хранилища.
 *
 * Чистая функция: на диск не смотрит, отказ возвращает значением. Алфавитная
 * проверка (`SEGMENT_PATTERN`) закрывает `..`, абсолютные пути, обратные слэши
 * и dotfiles; `relative` — вторая линия, на случай если нормализация пути всё
 * же вывела бы за корень.
 */
export function resolveMediaPath(rootDir: string, key: string): MediaPathResult {
  const trimmed = key.trim();
  if (trimmed === '') {
    return rejectPath('empty');
  }
  if (trimmed.length > KEY_MAX_LENGTH) {
    return rejectPath('too_long');
  }
  if (trimmed.includes('\\')) {
    return rejectPath('backslash');
  }
  if (trimmed.startsWith('/')) {
    return rejectPath('absolute');
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '') {
      return rejectPath('empty_segment');
    }
    if (segment === '.' || segment === '..' || segment.includes('..')) {
      return rejectPath('traversal');
    }
    if (segment.length > SEGMENT_MAX_LENGTH) {
      return rejectPath('too_long');
    }
    if (!SEGMENT_PATTERN.test(segment)) {
      return rejectPath('alphabet');
    }
  }

  const root = resolve(rootDir);
  const target = resolve(root, ...segments);
  const inside = relative(root, target);
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    return rejectPath('path_escape');
  }
  return { ok: true, path: target };
}

/** MIME по расширению; неизвестное расширение (в т.ч. `.exe`) — `null`. */
function mimeOf(filePath: string): string | null {
  const extension = extname(filePath).slice(1).toLowerCase();
  return MIME_BY_EXTENSION[extension] ?? null;
}

/**
 * Собрать ответ по сегментам ключа относительно корня `rootDir`.
 *
 * Корень — параметр, а не `getEnv()`: так функция тестируется на временном
 * каталоге, без живого сервера и без полного `.env`.
 */
export async function mediaResponse(
  rootDir: string,
  segments: readonly string[],
): Promise<Response> {
  const resolved = resolveMediaPath(rootDir, segments.join('/'));
  if (!resolved.ok) {
    return notFound();
  }

  const mime = mimeOf(resolved.path);
  if (mime === null) {
    return notFound();
  }

  // `readFile` отдаёт `Buffer<ArrayBufferLike>` (в типе возможен и
  // SharedArrayBuffer), а `Response` принимает только `ArrayBuffer`-буфер,
  // поэтому байты копируются: обложка — сотни килобайт, а не гигабайты.
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    // resolve/relative ловят обход через `..`, но не символические ссылки:
    // файл внутри корня может указывать наружу. Сравниваем уже реальные пути.
    const [realRoot, realFile] = await Promise.all([
      realpath(rootDir),
      realpath(resolved.path),
    ]);
    const realInside = relative(realRoot, realFile);
    if (realInside === '' || realInside.startsWith('..') || isAbsolute(realInside)) {
      return notFound();
    }

    bytes = new Uint8Array(await readFile(realFile));
  } catch (cause) {
    const code = fsErrorCode(cause);
    if (code !== undefined && MISSING_FILE_CODES.has(code)) {
      return notFound();
    }
    return internalError(cause);
  }

  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': mime,
      // Ключ содержит случайную приписку, а `put` пишет файл флагом `wx` и не
      // перезаписывает его: адрес неизменный, поэтому кэш на год и `immutable`.
      'cache-control': 'public, max-age=31536000, immutable',
      // Мы ставим content-type по расширению — браузер не должен угадывать свой.
      'x-content-type-options': 'nosniff',
    },
  });
}

/**
 * Раздача файла по ключу. Сегменты `params.key` Next уже раскодировал:
 * `%2e%2e` приходит как `..`, так что проверка алфавита ловит и закодированные
 * варианты обхода.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ key: string[] }> },
): Promise<Response> {
  const { key } = await context.params;
  try {
    return await mediaResponse(getEnv().STORAGE_DIR, key);
  } catch (cause) {
    return internalError(cause);
  }
}
