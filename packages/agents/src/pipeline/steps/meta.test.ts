import { describe, expect, it } from 'vitest';

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import { META_DESCRIPTION_MAX, META_TAGS_MAX, META_TITLE_MAX, metaSlug, runMeta } from './meta';
import { stubLlm } from '../testSupport';
import type { PipelineDeps } from '../types';

/**
 * Шаг `meta`: поисковые метаданные, время чтения и безопасный HTML.
 * Проверяются лимиты сниппета, доводка полей из самого текста и то, что
 * HTML не пропускает сырой HTML статьи.
 */

const MARKDOWN = [
  '## Виды помольных систем',
  '',
  'Жерновой помол равномерный и не греет зерно. Ножевые модели дешевле.',
  '',
  '## Выводы',
  '',
  'Берите жерновую кофемолку. <script>alert(1)</script>',
  '',
].join('\n');

function depsWith(answer: unknown): PipelineDeps {
  return {
    llm: stubLlm(() => ({ object: answer })),
    serp: { name: 'stub', search: async () => [] },
    suggest: { name: 'stub', suggestions: async () => [] },
  };
}

const baseInput = {
  language: 'ru',
  markdown: MARKDOWN,
  headlineHint: 'Как выбрать кофемолку для дома',
  keyword: 'кофемолка для дома',
  brandName: 'Mola',
};

describe('runMeta', () => {
  it('берёт поля модели, обрезает их по лимитам и рендерит безопасный HTML', async () => {
    const result = await runMeta(baseInput, depsWith({
      headline: 'Как выбрать кофемолку для дома',
      metaTitle: 'Как выбрать кофемолку для дома: подробный иллюстрированный гид по моделям 2026 года',
      metaDescription: 'Описание'.repeat(40),
      metaKeywords: ['жернова', 'помол'],
      tags: ['жернова', 'помол'],
      slug: 'kak-vybrat-kofemolku',
    }));

    const meta = result.artifact;
    expect(meta.headline).toBe('Как выбрать кофемолку для дома');
    expect(meta.metaTitle.length).toBeLessThanOrEqual(META_TITLE_MAX);
    expect(meta.metaTitle.endsWith('…')).toBe(true);
    expect(meta.metaDescription.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    expect(meta.metaKeywords[0]).toBe('кофемолка для дома');
    expect(meta.tags).toEqual(['жернова', 'помол']);
    expect(meta.slug).toBe('kak-vybrat-kofemolku');
    expect(meta.words).toBeGreaterThan(10);
    expect(meta.readingTimeMin).toBe(1);

    expect(meta.html).toContain('<h2 id="vidy-pomolnyh-sistem">');
    expect(meta.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(meta.html).not.toContain('<script>');
    expect(result.usage).toHaveLength(1);
  });

  it('достраивает все поля из текста, когда модель вернула мусор', async () => {
    const result = await runMeta(baseInput, depsWith({}));
    const meta = result.artifact;

    expect(meta.headline).toBe('Как выбрать кофемолку для дома');
    expect(meta.metaTitle).toBe('Как выбрать кофемолку для дома — Mola');
    expect(meta.metaDescription).toContain('Жерновой помол равномерный');
    expect(meta.metaKeywords).toContain('кофемолка для дома');
    expect(meta.tags.length).toBeGreaterThan(0);
    expect(meta.tags.length).toBeLessThanOrEqual(META_TAGS_MAX);
    expect(meta.slug).toBe('kak-vybrat-kofemolku-dlya-doma');
  });

  it('не валит генерацию, если модель недоступна', async () => {
    const brokenLlm = stubLlm(() => {
      throw new AppError('rate_limited', 'Модель недоступна');
    });
    const result = await runMeta(baseInput, { ...depsWith({}), llm: brokenLlm });

    expect(result.usage).toEqual([]);
    expect(result.artifact.metaDescription.length).toBeGreaterThan(10);
    expect(result.artifact.html).toContain('<p>');
  });

  it('по пустому тексту мета не собирается', async () => {
    await expect(runMeta({ ...baseInput, markdown: '   ' }, depsWith({}))).rejects.toMatchObject({
      code: 'validation_error',
    });
  });

  it('задаёт явный потолок выхода', async () => {
    const llm = stubLlm(() => ({ object: { headline: 'Как выбрать кофемолку' } }));
    await runMeta(baseInput, { ...depsWith({}), llm });

    expect(llm.structuredCalls[0]?.maxTokens).toBe(LLM_MAX_OUTPUT_TOKENS.meta);
  });

  it('вход `maxTokens` важнее константы', async () => {
    const llm = stubLlm(() => ({ object: { headline: 'Как выбрать кофемолку' } }));
    await runMeta({ ...baseInput, maxTokens: 700 }, { ...depsWith({}), llm });

    expect(llm.structuredCalls[0]?.maxTokens).toBe(700);
  });

  it('slug всегда из алфавита SLUG_PATTERN, иначе заглушка', () => {
    expect(metaSlug('Как выбрать кофемолку!')).toBe('kak-vybrat-kofemolku');
    expect(metaSlug('!!!')).toBe('article');
  });
});
