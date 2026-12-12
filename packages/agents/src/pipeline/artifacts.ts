/**
 * Артефакты шагов: типы и схемы проверки.
 *
 * Артефакт — это единственный способ, которым шаги обмениваются данными:
 * в базу шаг ничего не пишет, он возвращает значение, а воркер решает,
 * куда его положить (`project_pages`, `article_versions`, `llm_calls`).
 * Поэтому у каждого артефакта есть схема из `./schema`, и она же
 * используется как `StructuredSchema` для `generateStructured`.
 *
 * Имена полей совпадают со схемы БД (`packages/db/src/schema/projects.ts`),
 * чтобы воркеру не приходилось ничего переименовывать:
 * `pages[].url/path/title/description/summary/isKey` ↔ `project_pages`.
 */

import { AppError } from '@seoart/shared';
import {
  arraySchema,
  booleanSchema,
  defineSchema,
  enumSchema,
  httpUrlSchema,
  numberSchema,
  objectSchema,
  optionalSchema,
  stringSchema,
  type Schema,
} from './schema';

/** Целевой объём статьи в словах: как в `ARTICLE_DEFAULT_WORDS`. */
export interface WordsTarget {
  readonly min: number;
  readonly max: number;
}

export const wordsTargetSchema: Schema<WordsTarget> = objectSchema({
  min: numberSchema({ integer: true, min: 1 }),
  max: numberSchema({ integer: true, min: 1 }),
});

export interface CrawledPage {
  readonly url: string;
  /** Путь относительно домена — ключ дедупликации в `project_pages`. */
  readonly path: string;
  readonly title?: string;
  readonly description?: string;
  /** Краткое содержание страницы: первые абзацы текста. */
  readonly summary?: string;
  /** Ключевая страница (главная, раздел услуг, карточка товара). */
  readonly isKey: boolean;
}

export const crawledPageSchema: Schema<CrawledPage> = objectSchema({
  url: httpUrlSchema(),
  path: stringSchema({ minLength: 1, maxLength: 2048 }),
  title: optionalSchema(stringSchema({ maxLength: 300 })),
  description: optionalSchema(stringSchema({ maxLength: 500 })),
  summary: optionalSchema(stringSchema({ maxLength: 2000 })),
  isKey: booleanSchema(),
});

export interface CrawlArtifact {
  readonly pages: CrawledPage[];
  /** Выжимка о бренде: тон, продукт, аудитория. Дальше её видят все шаги. */
  readonly brandSummary: string;
  /** Нашёлся ли sitemap.xml: без него список страниц беднее. */
  readonly sitemapUsed: boolean;
}

export const crawlArtifactSchema: Schema<CrawlArtifact> = objectSchema({
  pages: arraySchema(crawledPageSchema, { minItems: 1 }),
  brandSummary: stringSchema({ minLength: 10, maxLength: 4000 }),
  sitemapUsed: booleanSchema(),
});

export interface ResearchSource {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
  /** Тезис источника: что из него берём в статью. */
  readonly thesis: string;
}

export const researchSourceSchema: Schema<ResearchSource> = objectSchema({
  url: httpUrlSchema(),
  title: stringSchema({ maxLength: 300 }),
  snippet: stringSchema({ maxLength: 1000 }),
  thesis: stringSchema({ maxLength: 600 }),
});

export interface ResearchArtifact {
  /** Запрос, по которому искали. */
  readonly query: string;
  readonly sources: ResearchSource[];
  /** Вопросы людей из подсказок ввода: будущие подзаголовки и FAQ. */
  readonly questions: string[];
}

export const researchArtifactSchema: Schema<ResearchArtifact> = objectSchema({
  query: stringSchema({ minLength: 1, maxLength: 300 }),
  sources: arraySchema(researchSourceSchema, { minItems: 1 }),
  questions: arraySchema(stringSchema({ minLength: 1, maxLength: 300 })),
});

export interface OutlineSection {
  readonly heading: string;
  readonly thesis: string;
  /** Сколько слов отвести разделу. */
  readonly wordsTarget: number;
}

export const outlineSectionSchema: Schema<OutlineSection> = objectSchema({
  heading: stringSchema({ minLength: 2, maxLength: 200 }),
  thesis: stringSchema({ maxLength: 600 }),
  wordsTarget: numberSchema({ integer: true, min: 40, max: 4000 }),
});

export interface OutlineArtifact {
  readonly title: string;
  readonly targetWords: number;
  readonly sections: OutlineSection[];
  /** Интенты, под которые пишем (из ключевики и вопросов). */
  readonly intents: string[];
}

export const outlineArtifactSchema: Schema<OutlineArtifact> = objectSchema({
  title: stringSchema({ minLength: 2, maxLength: 300 }),
  targetWords: numberSchema({ integer: true, min: 100, max: 20000 }),
  sections: arraySchema(outlineSectionSchema, { minItems: 2 }),
  intents: arraySchema(stringSchema({ maxLength: 200 })),
});

export interface WriteArtifact {
  /** Markdown статьи без H1: заголовок живёт в `outline.title` и в `meta`. */
  readonly markdown: string;
  readonly words: number;
}

export const writeArtifactSchema: Schema<WriteArtifact> = objectSchema({
  markdown: stringSchema({ minLength: 200, maxLength: 200000, normalize: 'none' }),
  words: numberSchema({ integer: true, min: 1 }),
});

export interface Citation {
  readonly url: string;
  readonly quote: string;
}

export const citationSchema: Schema<Citation> = objectSchema({
  url: httpUrlSchema(),
  quote: stringSchema({ maxLength: 600 }),
});

export interface FactCheckArtifact {
  readonly markdown: string;
  readonly citations: Citation[];
  /** Что исправили: галлюцинации, опечатки, факты. Для журнала и модератора. */
  readonly corrections: string[];
}

export const factCheckArtifactSchema: Schema<FactCheckArtifact> = objectSchema({
  markdown: stringSchema({ minLength: 200, maxLength: 200000, normalize: 'none' }),
  citations: arraySchema(citationSchema),
  corrections: arraySchema(stringSchema({ maxLength: 400 })),
});

export interface InsertedLink {
  readonly url: string;
  /** Текст ссылки получился из совпадения в тексте, а не из заголовка цели. */
  readonly anchor: string;
  readonly kind: 'internal' | 'external';
}

export const insertedLinkSchema: Schema<InsertedLink> = objectSchema({
  url: stringSchema({ minLength: 1, maxLength: 2048 }),
  anchor: stringSchema({ minLength: 1, maxLength: 300 }),
  kind: enumSchema(['internal', 'external'] as const),
});

export interface InternalLinksArtifact {
  readonly markdown: string;
  readonly links: InsertedLink[];
  /** Добавлен ли блок «Источники» с внешними ссылками. */
  readonly sourcesSectionAdded: boolean;
}

export const internalLinksArtifactSchema: Schema<InternalLinksArtifact> = objectSchema({
  markdown: stringSchema({ minLength: 200, maxLength: 200000, normalize: 'none' }),
  links: arraySchema(insertedLinkSchema),
  sourcesSectionAdded: booleanSchema(),
});

export interface CoverArtifact {
  /** Ключ хранилища, например `covers/<projectId>/slug-9f2c1a.png`. */
  readonly key: string;
  /** Публичный адрес обложки. */
  readonly url: string;
  readonly mime: string;
  /** Промпт, из которого генерировали: нужен для повторяемости и отладки. */
  readonly prompt: string;
  readonly model: string;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
}

export const coverArtifactSchema: Schema<CoverArtifact> = objectSchema({
  key: stringSchema({ minLength: 3, maxLength: 200 }),
  url: stringSchema({ minLength: 8, maxLength: 2048 }),
  mime: stringSchema({ minLength: 5, maxLength: 100 }),
  prompt: stringSchema({ maxLength: 4000 }),
  model: stringSchema({ maxLength: 200 }),
  bytes: numberSchema({ integer: true, min: 1 }),
  width: numberSchema({ integer: true, min: 1 }),
  height: numberSchema({ integer: true, min: 1 }),
});

export interface MetaArtifact {
  readonly headline: string;
  readonly metaTitle: string;
  readonly metaDescription: string;
  readonly metaKeywords: string[];
  readonly tags: string[];
  readonly slug: string;
  /** Время чтения в минутах, округлено вверх, минимум 1. */
  readonly readingTimeMin: number;
  readonly words: number;
  /** Безопасный HTML для `article_versions.html`: весь ввод экранирован. */
  readonly html: string;
}

export const metaArtifactSchema: Schema<MetaArtifact> = objectSchema({
  headline: stringSchema({ minLength: 2, maxLength: 300 }),
  metaTitle: stringSchema({ minLength: 2, maxLength: 70 }),
  metaDescription: stringSchema({ minLength: 10, maxLength: 200 }),
  metaKeywords: arraySchema(stringSchema({ maxLength: 120 })),
  tags: arraySchema(stringSchema({ maxLength: 60 })),
  slug: stringSchema({ minLength: 1, maxLength: 120 }),
  readingTimeMin: numberSchema({ integer: true, min: 1 }),
  words: numberSchema({ integer: true, min: 1 }),
  html: stringSchema({ minLength: 10, maxLength: 400000, normalize: 'none' }),
});

/**
 * Все артефакты одного запуска. Ключи совпадают с именами шагов, поэтому
 * «передать готовый артефакт» и «перезапустить шаг» — одна и та же операция.
 */
export interface PipelineArtifacts {
  crawl?: CrawlArtifact;
  research?: ResearchArtifact;
  outline?: OutlineArtifact;
  write?: WriteArtifact;
  'fact-check'?: FactCheckArtifact;
  'internal-links'?: InternalLinksArtifact;
  'cover-image'?: CoverArtifact;
  meta?: MetaArtifact;
}

/**
 * Схема по имени артефакта. Ключи — строки (имена шагов), чтобы этот модуль
 * ничего не знал про `StepName`: порядок шагов объявлен в `./types`, и он
 * зависит от артефактов, а не наоборот.
 */
export const ARTIFACT_SCHEMAS: Readonly<Record<keyof PipelineArtifacts, Schema<unknown>>> = {
  crawl: crawlArtifactSchema,
  research: researchArtifactSchema,
  outline: outlineArtifactSchema,
  write: writeArtifactSchema,
  'fact-check': factCheckArtifactSchema,
  'internal-links': internalLinksArtifactSchema,
  'cover-image': coverArtifactSchema,
  meta: metaArtifactSchema,
};

/** Схема целиком: ей валидируют то, что вернули извне как `artifacts`. */
export const pipelineArtifactsSchema: Schema<PipelineArtifacts> = defineSchema(
  (data, path) => {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new AppError('validation_error', 'Готовые артефакты должны быть объектом', {
        details: { path },
      });
    }
    const source = data as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, schema] of Object.entries(ARTIFACT_SCHEMAS)) {
      const value = source[key];
      if (value === undefined) {
        continue;
      }
      result[key] = schema.validate(value, key);
    }
    return result as PipelineArtifacts;
  },
  { optional: true },
);
