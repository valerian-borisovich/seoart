/**
 * Генерация обложки статьи через OpenAI Images API.
 *
 * Обложка нужна для Open Graph — 1200×630 (константы `COVER_WIDTH` и
 * `COVER_HEIGHT` в `@seoart/shared`). Images API таких размеров не умеет:
 * доступны 1024×1024, 1536×1024 и 1024×1536. Поэтому просим ближайший
 * ландшафтный 1536×1024, а кроп до 1200×630 делает вызывающий код или CDN:
 * наша задача — получить байты и честно сказать, что внутри.
 *
 * Как и остальные провайдеры, в базу не пишем: возвращаем `bytes` + `mime`,
 * а учёт вызовов (в нашем случае денег) ведёт шаг пайплайна.
 */

import { AppError, getEnv } from '@seoart/shared';

/** Шлюз OpenAI; переопределяется опцией — например для прокси в тестах. */
export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

/** Модель по умолчанию, если `OPENAI_IMAGE_MODEL` не задан. */
export const DEFAULT_IMAGE_MODEL = 'gpt-image-1';

/** Картинка генерируется минуты, а не секунды: таймаут SERP здесь слишком мал. */
export const DEFAULT_IMAGE_TIMEOUT_MS = 120_000;

/** Размеры, которые реально принимает Images API. */
export const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536'] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

/** Размер запроса для обложки: ландшафтный, ближе всего к 1200×630 по пропорции. */
export const COVER_REQUEST_SIZE: ImageSize = '1536x1024';

/** Готовая картинка: байты и их тип. */
export interface CoverImage {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly model: string;
  readonly size: ImageSize;
}

/** Что просит сгенерировать шаг `cover-image`. */
export interface CoverRequest {
  /** Промпт из заголовка и описания статьи. */
  readonly prompt: string;
  /** По умолчанию — `OPENAI_IMAGE_MODEL` или `DEFAULT_IMAGE_MODEL`. */
  readonly model?: string;
  readonly size?: ImageSize;
  readonly signal?: AbortSignal;
}

/** Провайдер картинок; реализация — OpenAI, запасная — любой другой Images API. */
export interface ImageProvider {
  readonly name: string;
  generateCover(request: CoverRequest): Promise<CoverImage>;
}

/** Seam (точка подмены) HTTP: нужны статус, текст и байты ответа. */
export type ImageFetch = (url: string, init: ImageFetchInit) => Promise<ImageFetchResponse>;

export interface ImageFetchInit {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly signal?: AbortSignal;
}

export interface ImageFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface OpenAiImageOptions {
  /** По умолчанию `OPENAI_API_KEY`. */
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly fetchImpl?: ImageFetch;
  readonly timeoutMs?: number;
}

/** Сигнатуры форматов: файл определяем по байтам, а не по обещанию провайдера. */
interface ImageSignature {
  readonly mime: string;
  readonly bytes: readonly number[];
}

const SIGNATURES: readonly ImageSignature[] = [
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
  { mime: 'image/gif', bytes: [0x47, 0x49, 0x46, 0x38] },
  { mime: 'image/webp', bytes: [0x52, 0x49, 0x46, 0x46] },
];

/**
 * Определить MIME по первым байтам (magic numbers).
 * `undefined` — формат неизвестен: лучше явная ошибка, чем отдать браузер
 * неизвестные байты как картинку.
 */
export function detectImageMime(bytes: Uint8Array): string | undefined {
  for (const signature of SIGNATURES) {
    const matches = signature.bytes.every((byte, index) => bytes[index] === byte);
    if (!matches) {
      continue;
    }
    // У WebP сигнатура RIFF общая с WAV: уточняем марку на байтах 8..11.
    if (signature.mime === 'image/webp') {
      const brand = String.fromCharCode(...bytes.slice(8, 12));
      return brand === 'WEBP' ? signature.mime : undefined;
    }
    return signature.mime;
  }

  // ISO-BMFF (ftyp): бренд формата лежит на байтах 8..12.
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp') {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (brand === 'avif' || brand === 'avis') {
      return 'image/avif';
    }
  }
  return undefined;
}

/** Тело запроса к `/images/generations`. Чистая функция — проверяется тестом. */
export function buildImagesRequestBody(
  request: Pick<CoverRequest, 'prompt' | 'size'>,
  model: string,
): { readonly model: string; readonly prompt: string; readonly size: ImageSize; readonly n: 1 } {
  if (request.prompt.trim() === '') {
    throw new AppError('validation_error', 'Промпт для обложки не может быть пустым');
  }
  const size = request.size ?? COVER_REQUEST_SIZE;
  if (!IMAGE_SIZES.includes(size)) {
    throw new AppError('validation_error', 'Недопустимый размер изображения', {
      details: { size, allowed: IMAGE_SIZES },
    });
  }
  return { model, prompt: request.prompt, size, n: 1 };
}

/** Ответ Images API: base64 внутри JSON или ссылка на файл. */
export type ImagesPayload =
  | { readonly kind: 'b64'; readonly data: string }
  | { readonly kind: 'url'; readonly data: string };

/**
 * Разобрать ответ: у `gpt-image-1` всегда `b64_json`, у `dall-e-3` без
 * `response_format` приходит временная `url` — поддерживаем обе формы.
 *
 * @throws AppError `external_service_error` — битый JSON, `error` в ответе
 * или отсутствие картинки в `data`.
 */
export function parseImagesResponse(raw: string): ImagesPayload {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new AppError('external_service_error', 'Images API вернул не JSON', {
      cause: raw.replace(/\s+/g, ' ').trim().slice(0, 120),
    });
  }

  if (typeof payload !== 'object' || payload === null) {
    throw new AppError('external_service_error', 'Images API вернул неожиданную структуру');
  }
  const record = payload as { readonly error?: unknown; readonly data?: unknown };
  if (record.error !== undefined) {
    throw new AppError('external_service_error', 'Images API отклонил запрос', {
      cause: JSON.stringify(record.error).slice(0, 200),
    });
  }

  const data = record.data;
  const first = Array.isArray(data) ? data[0] : undefined;
  if (typeof first !== 'object' || first === null) {
    throw new AppError('external_service_error', 'Images API вернул пустой ответ');
  }
  const item = first as { readonly b64_json?: unknown; readonly url?: unknown };
  if (typeof item.b64_json === 'string' && item.b64_json !== '') {
    return { kind: 'b64', data: item.b64_json };
  }
  if (typeof item.url === 'string' && item.url !== '') {
    return { kind: 'url', data: item.url };
  }
  throw new AppError('external_service_error', 'Images API не вернул изображение');
}

/**
 * Base64 → байты. Ручная проверка алфавита нужна потому, что `Buffer.from`
 * не падает на мусоре, а молча возвращает обрезанные байты — такую картинку
 * не покажет ни один браузер.
 */
export function bytesFromBase64(value: string): Uint8Array {
  const compact = value.replace(/\s+/g, '');
  if (compact === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
    throw new AppError('external_service_error', 'Images API вернул повреждённые данные картинки');
  }
  return new Uint8Array(Buffer.from(compact, 'base64'));
}

/** Статус HTTP → наш код ошибки. */
function mapImageHttpError(status: number, body: string): AppError {
  if (status === 401 || status === 403) {
    return new AppError('unauthorized', 'Images API отклонил ключ', {
      details: { status },
      cause: body.replace(/\s+/g, ' ').trim().slice(0, 200),
    });
  }
  if (status === 429) {
    return new AppError('rate_limited', 'Images API ограничил частоту запросов', {
      details: { status },
      cause: body.replace(/\s+/g, ' ').trim().slice(0, 200),
    });
  }
  return new AppError('external_service_error', 'Images API ответил ошибкой', {
    details: { status },
    cause: body.replace(/\s+/g, ' ').trim().slice(0, 200),
  });
}

export function createOpenAiImageProvider(options: OpenAiImageOptions = {}): ImageProvider {
  const fetchImpl: ImageFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;

  function settings(): { apiKey: string; endpoint: string } {
    const apiKey = options.apiKey ?? getEnv().OPENAI_API_KEY;
    if (apiKey === undefined || apiKey.trim() === '') {
      throw new AppError('internal_error', 'Провайдер изображений не настроен: задан пустой ключ', {
        details: { needEnv: 'OPENAI_API_KEY' },
      });
    }
    const baseUrl = options.baseUrl ?? OPENAI_BASE_URL;
    return { apiKey, endpoint: `${baseUrl.replace(/\/+$/, '')}/images/generations` };
  }

  async function post(endpoint: string, apiKey: string, body: string, signal: AbortSignal): Promise<string> {
    let response: ImageFetchResponse;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body,
        signal,
      });
    } catch (cause) {
      const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
      throw new AppError('external_service_error', 'Images API недоступен', { cause: reason });
    }

    const text = await response.text();
    if (!response.ok) {
      throw mapImageHttpError(response.status, text);
    }
    return text;
  }

  async function download(url: string, signal: AbortSignal): Promise<Uint8Array> {
    // Отдельный запрос без Authorization: ссылку выдаёт CDN OpenAI, и наш ключ
    // туда уходить не должен.
    let response: ImageFetchResponse;
    try {
      response = await fetchImpl(url, { method: 'GET', headers: {}, signal });
    } catch (cause) {
      const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
      throw new AppError('external_service_error', 'Не удалось скачать обложку', { cause: reason });
    }
    if (!response.ok) {
      throw mapImageHttpError(response.status, '');
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  return {
    name: 'openai-images',
    async generateCover(request: CoverRequest): Promise<CoverImage> {
      const model = request.model ?? options.model ?? getEnv().OPENAI_IMAGE_MODEL ?? DEFAULT_IMAGE_MODEL;
      const { apiKey, endpoint } = settings();
      const signal = request.signal ?? AbortSignal.timeout(timeoutMs);

      const text = await post(endpoint, apiKey, JSON.stringify(buildImagesRequestBody(request, model)), signal);
      const payload = parseImagesResponse(text);
      const bytes = payload.kind === 'b64' ? bytesFromBase64(payload.data) : await download(payload.data, signal);

      const mime = detectImageMime(bytes);
      if (mime === undefined) {
        throw new AppError('external_service_error', 'Images API вернул изображение неизвестного формата', {
          details: { model },
        });
      }

      return { bytes, mime, model, size: request.size ?? COVER_REQUEST_SIZE };
    },
  };
}
