/**
 * Тесты раздачи файлов из хранилища (`/media/<ключ>`).
 *
 * Живый сервер не поднимаем: проверяем `resolveMediaPath` (путь не выходит за
 * корень) и `mediaResponse` (статусы, заголовки, байты) на временном каталоге.
 * Корень хранилища передаётся аргументом, поэтому окружение (`STORAGE_DIR`)
 * тестам не нужен.
 */

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { mediaResponse, resolveMediaPath } from './route';

/** Магические байты PNG (137, 'P', 'N', 'G', CR, LF, 26, LF) — важны байты, не смысл. */
const PNG_BYTES = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

let root = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'seoart-media-'));
  await mkdir(join(root, 'covers'), { recursive: true });
  await writeFile(join(root, 'covers', 'test.png'), PNG_BYTES);
  await writeFile(join(root, 'covers', 'notes.md'), '# заметка\n');
  // Файл на диске есть, но тип не входит в белый список — отдавать нельзя.
  await writeFile(join(root, 'covers', 'malware.exe'), PNG_BYTES);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('resolveMediaPath', () => {
  it('обычный ключ — абсолютный путь внутри корня', () => {
    expect(resolveMediaPath(root, 'covers/test.png')).toEqual({
      ok: true,
      path: join(root, 'covers', 'test.png'),
    });
  });

  it('ключ с вложенным каталогом и точками в имени проходит', () => {
    expect(resolveMediaPath(root, 'covers/sub-dir/file-9f2c1a.webp').ok).toBe(true);
  });

  const rejected: ReadonlyArray<readonly [string, string]> = [
    ['пустой ключ', ''],
    ['ключ из пробелов', '   '],
    ['выход к /etc', '../etc/passwd'],
    ['выход из вложенного ключа', 'covers/../../etc/passwd'],
    ['завершающее ..', 'covers/..'],
    ['одна точка как сегмент', '.'],
    ['две точки в начале имени', 'covers/..hidden.png'],
    ['закодированные точки (%2e%2e)', '%2e%2e/etc/passwd'],
    ['обратные слэши', '..\\..\\etc\\passwd'],
    ['абсолютный путь', '/etc/passwd'],
    ['двойной слэш', 'covers//test.png'],
    ['замыкающий слэш', 'covers/'],
    ['dotfile', '.hidden/config'],
    ['заглавные буквы', 'Covers/Test.png'],
    ['юникод в имени', 'covers/обложка.png'],
    ['пробел в имени', 'covers/my file.png'],
    ['сегмент длиннее 64 символов', `covers/${'a'.repeat(65)}.png`],
    // Четыре сегмента по 64 символа — каждый в норме, а ключ (259 символов) нет.
    ['ключ длиннее 200 символов', `${'a'.repeat(64)}/${'b'.repeat(64)}/${'c'.repeat(64)}/${'d'.repeat(64)}`],
  ];

  for (const [label, key] of rejected) {
    it(`отказ: ${label}`, () => {
      expect(resolveMediaPath(root, key).ok).toBe(false);
    });
  }
});

describe('mediaResponse', () => {
  it('png отдаётся байтами с image/png и заголовками кэша', async () => {
    const response = await mediaResponse(root, ['covers', 'test.png']);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('markdown из хранилища отдаётся как text/markdown', async () => {
    const response = await mediaResponse(root, ['covers', 'notes.md']);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/markdown');
  });

  it('несуществующий файл — 404, и в теле нет ни пути, ни ключа', async () => {
    const response = await mediaResponse(root, ['covers', 'does-not-exist.png']);

    expect(response.status).toBe(404);
    const body = await response.text();
    expect(body).not.toContain(root);
    expect(body).not.toContain('does-not-exist');
  });

  it('каталог вместо файла — 404', async () => {
    const response = await mediaResponse(root, ['covers']);
    expect(response.status).toBe(404);
  });

  it('файл с неизвестным расширением — 404, хотя он лежит на диске', async () => {
    const response = await mediaResponse(root, ['covers', 'malware.exe']);
    expect(response.status).toBe(404);
  });

  it('traversal через сегменты — 404', async () => {
    const response = await mediaResponse(root, ['..', '..', 'etc', 'passwd']);
    expect(response.status).toBe(404);
  });

  it('закодированные точки в сегментах — 404', async () => {
    const response = await mediaResponse(root, ['%2e%2e', 'etc', 'passwd']);
    expect(response.status).toBe(404);
  });

  it('пустой ключ и пустой сегмент — 404', async () => {
    const emptyKey = await mediaResponse(root, []);
    const emptySegment = await mediaResponse(root, ['covers', '']);

    expect(emptyKey.status).toBe(404);
    expect(emptySegment.status).toBe(404);
  });

  it('файл за пределами корня недоступен даже «изнутри» этого корня', async () => {
    const response = await mediaResponse(join(root, 'covers'), ['..', 'covers', 'test.png']);
    expect(response.status).toBe(404);
  });

  it('символическая ссылка наружу не отдаёт чужой файл', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'seoart-media-outside-'));
    try {
      await writeFile(join(outside, 'secret.png'), PNG_BYTES);
      await symlink(join(outside, 'secret.png'), join(root, 'covers', 'linked.png'));

      const response = await mediaResponse(root, ['covers', 'linked.png']);
      expect(response.status).toBe(404);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
