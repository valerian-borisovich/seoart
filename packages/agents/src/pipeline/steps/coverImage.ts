/**
 * Шаг `cover-image`: обложка статьи.
 *
 * Порядок: промпт из заголовка → генерация у провайдера картинок → запись
 * байтов в хранилище → наружу ключ и публичный адрес. В базу шаг ничего не
 * пишет: `image_key`/`image_url` в `article_versions` проставляет воркер.
 *
 * Промпт запрещает текст на картинке: подпись делает редактор в HTML, а
 * сгенерированные буквы — самый частый брак таких обложек.
 *
 * Провайдер картинок отдаёт ближайший доступный размер (например 1536×1024),
 * кроп до 1200×630 (`COVER_WIDTH` × `COVER_HEIGHT`) делает вызывающий код или
 * CDN — в артефакте честно записан размер того, что мы сохранили.
 */

import { AppError } from '@seoart/shared';
import { buildStorageKey, slugify } from '../../storage';
import { coverArtifactSchema, type CoverArtifact } from '../artifacts';
import { buildCoverPrompt } from '../prompts';
import { STEP_DEFAULT_MODEL, defineStep, type PipelineDeps, type StepResult } from '../types';

export interface CoverImageInput {
  /** Заголовок статьи: из него собирают промпт. */
  readonly headline: string;
  readonly language: string;
  readonly projectId: string;
  /** Slug статьи — имя файла обложки; если пусто, берём заголовок. */
  readonly articleSlug?: string;
  /** Приписка к имени файла: в тестах передаётся явно, в проде случайная. */
  readonly entropy?: string;
  readonly signal?: AbortSignal;
}

/** Размер из ответа провайдера (`1536x1024`) → пара чисел. */
function parseSize(size: string): { readonly width: number; readonly height: number } {
  const match = /(\d+)\s*x\s*(\d+)/i.exec(size);
  if (match === null) {
    return { width: 1536, height: 1024 };
  }
  return {
    width: Number.parseInt(match[1] ?? '1536', 10),
    height: Number.parseInt(match[2] ?? '1024', 10),
  };
}

export async function runCoverImage(
  input: CoverImageInput,
  deps: PipelineDeps,
): Promise<StepResult<CoverArtifact>> {
  const images = deps.images;
  const storage = deps.storage;
  if (images === undefined || storage === undefined) {
    const missing = [images === undefined ? 'images' : '', storage === undefined ? 'storage' : ''].filter(
      (name) => name !== '',
    );
    throw new AppError('internal_error', 'Шаг cover-image не настроен', {
      details: { reason: 'not_configured', missing },
    });
  }
  if (input.headline.trim() === '') {
    throw new AppError('validation_error', 'Для обложки нужен заголовок');
  }

  const prompt = buildCoverPrompt(input.headline, input.language);
  const cover = await images.generateCover({
    prompt,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });

  const name = input.articleSlug?.trim() || slugify(input.headline, 60) || 'cover';
  const key = buildStorageKey({
    name,
    mime: cover.mime,
    prefix: `covers/${input.projectId}`,
    ...(input.entropy === undefined ? {} : { entropy: input.entropy }),
  });
  const stored = await storage.put(key, cover.bytes, cover.mime);

  const artifact: CoverArtifact = {
    key: stored.key,
    url: stored.url,
    mime: stored.mime,
    prompt,
    model: cover.model,
    bytes: cover.bytes.byteLength,
    ...parseSize(cover.size),
  };
  return { artifact: coverArtifactSchema.parse(artifact), usage: [] };
}

export const coverImageStep = defineStep<CoverImageInput, CoverArtifact>({
  name: 'cover-image',
  model: STEP_DEFAULT_MODEL['cover-image'],
  output: coverArtifactSchema,
  run: runCoverImage,
});
