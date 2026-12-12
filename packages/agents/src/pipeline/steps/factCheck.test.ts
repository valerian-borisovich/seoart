import { describe, expect, it } from 'vitest';

import { AppError, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import {
  applyCorrections,
  FACT_CHECK_MAX_CORRECTIONS,
  FACT_CHECK_MIN_KEEP_RATIO,
  keepKnownCitations,
  runFactCheck,
  rawFactCheckSchema,
} from './factCheck';
import { stubLlm } from '../testSupport';
import type { ResearchSource } from '../artifacts';
import type { PipelineDeps } from '../types';

/**
 * Шаг `fact-check`: модель возвращает только список правок, текст статьи
 * остаётся у нас. Проверяем детерминизм применения правок (точное вхождение,
 * первое, с лимитами), что битый ответ модели не роняет шаг и не теряет
 * статью, и что цитаты берутся только из списка источников.
 */

const SOURCES: ResearchSource[] = [
  {
    url: 'https://coffee.blog/kak-vybrat',
    title: 'Как выбрать кофемолку',
    snippet: 'Жерновые модели мелют равномернее.',
    thesis: 'Жерновые модели мелют равномернее.',
  },
  {
    url: 'https://grind.info/pomol',
    title: 'О помоле',
    snippet: 'Тонкий помол подходит для эспрессо.',
    thesis: 'Тонкий помол подходит для эспрессо.',
  },
];

function paragraph(): string {
  return Array.from({ length: 20 }, () => 'Жерновой помол равномерный и не греет зерно').join(' ');
}

const ARTICLE = `## Виды помольных систем\n\n${paragraph()}\n\n## Выводы\n\n${paragraph()}`;

function depsWith(answer: unknown): PipelineDeps {
  return {
    llm: stubLlm(() => ({ object: answer })),
    serp: { name: 'stub', search: async () => [] },
    suggest: { name: 'stub', suggestions: async () => [] },
  };
}

function depsThrowing(error: Error): PipelineDeps {
  return {
    llm: stubLlm(() => {
      throw error;
    }),
    serp: { name: 'stub', search: async () => [] },
    suggest: { name: 'stub', suggestions: async () => [] },
  };
}

describe('rawFactCheckSchema', () => {
  it('не требует полей: пустой ответ — валидный ответ', () => {
    expect(rawFactCheckSchema.parse({})).toEqual({});
  });

  it('игнорирует текст статьи в ответе модели: остаются только правки и цитаты', () => {
    const parsed = rawFactCheckSchema.parse({
      markdown: ARTICLE,
      explanations: 'вот моя исправленная версия целиком',
      corrections: [{ original: 'фраза', replacement: 'замена', reason: 'по источнику' }],
      citations: [{ url: 'https://coffee.blog/kak-vybrat', quote: 'Жерновые модели мелют равномернее.' }],
    });

    expect(parsed).not.toHaveProperty('markdown');
    expect(parsed.corrections).toHaveLength(1);
    expect(parsed.citations).toHaveLength(1);
  });

  it('пропускает кривые записи вместо того, чтобы ронять шаг', () => {
    const parsed = rawFactCheckSchema.parse({
      corrections: ['просто строка', { replacement: 'нет original' }, { original: 'фраза', replacement: 'замена' }],
      citations: [42, { url: '   ' }, { url: 'https://grind.info/pomol' }],
    });

    expect(parsed.corrections).toEqual([{ original: 'фраза', replacement: 'замена' }]);
    expect(parsed.citations).toEqual([{ url: 'https://grind.info/pomol' }]);
  });
});

describe('applyCorrections', () => {
  it('заменяет первое точное вхождение, повторения оставляя как есть', () => {
    const text = 'Мелет ровно. Мелет ровно и тихо.';
    const result = applyCorrections(text, [{ original: 'Мелет ровно', replacement: 'Мелет равномернее' }]);

    expect(result.markdown).toBe('Мелет равномернее. Мелет ровно и тихо.');
    expect(result.applied).toHaveLength(1);
    expect(result.ignored).toEqual([]);
  });

  it('правку с фрагментом, которого нет в тексте, игнорирует', () => {
    const result = applyCorrections(ARTICLE, [
      { original: 'такого фрагмента в статье нет', replacement: 'а замена есть' },
    ]);

    expect(result.markdown).toBe(ARTICLE);
    expect(result.applied).toEqual([]);
    expect(result.ignored).toEqual(['такого фрагмента в статье нет']);
  });

  it('слишком короткий original игнорирует: он совпадёт где попало', () => {
    const result = applyCorrections(ARTICLE, [{ original: 'не', replacement: 'ни' }]);

    expect(result.markdown).toBe(ARTICLE);
    expect(result.ignored).toEqual(['не']);
  });

  it('пустая replacement удаляет фрагмент', () => {
    const text = 'Это выдуманное число. Остальной текст правдив.';
    const result = applyCorrections(text, [{ original: 'Это выдуманное число.', replacement: '' }]);

    expect(result.markdown).not.toContain('выдуманное');
    expect(result.applied).toHaveLength(1);
  });

  it('применяет не больше FACT_CHECK_MAX_CORRECTIONS правок, лишние игнорирует', () => {
    const originals = Array.from({ length: 40 }, (_, i) => `фраза${String(i)}`);
    const edits = originals.map((original) => ({ original, replacement: `замена${original.slice(5)}` }));
    const result = applyCorrections(originals.join(' '), edits);

    expect(result.applied).toHaveLength(FACT_CHECK_MAX_CORRECTIONS);
    expect(result.ignored).toHaveLength(originals.length - FACT_CHECK_MAX_CORRECTIONS);
    expect(result.markdown).toContain('замена24');
    expect(result.markdown).not.toContain('замена25');
  });

  it('правки, съевшие больше половины слов, откатывает целиком', () => {
    const first = ARTICLE.split('\n\n')[1] ?? '';
    const second = ARTICLE.split('\n\n')[3] ?? '';
    const result = applyCorrections(ARTICLE, [
      { original: first, replacement: '' },
      { original: second, replacement: '' },
    ]);

    expect(result.rolledBack).toBe(true);
    expect(result.markdown).toBe(ARTICLE);
    expect(result.applied).toEqual([]);
  });

  it('итоговый текст короче исходного ровно на сумму замен и не больше', () => {
    const deletions = [
      { original: 'Жерновой помол равномерный и не греет зерно', replacement: '' },
      { original: 'Жерновой помол равномерный', replacement: 'Помол ровный' },
    ];
    const result = applyCorrections(ARTICLE, deletions);
    const reduction = deletions.reduce(
      (sum, edit) => sum + edit.original.length - edit.replacement.length,
      0,
    );

    expect(result.markdown.length).toBeLessThan(ARTICLE.length);
    expect(result.markdown.length).toBeGreaterThanOrEqual(ARTICLE.length - reduction);
  });
});

describe('keepKnownCitations', () => {
  it('оставляет только адреса из списка источников и сообщает об остальных', () => {
    const { citations, rejected } = keepKnownCitations(
      [
        { url: 'https://coffee.blog/kak-vybrat', quote: 'Жерновые модели мелют равномернее.' },
        { url: 'https://fake.example/vymyslen', quote: 'Этого источника нет.' },
        { url: 'https://grind.info/pomol', quote: 'Тонкий помол.' },
        { url: 'https://grind.info/pomol', quote: 'Повтор того же адреса.' },
      ],
      SOURCES,
    );

    expect(citations.map((citation) => citation.url)).toEqual([
      'https://coffee.blog/kak-vybrat',
      'https://grind.info/pomol',
    ]);
    expect(rejected).toEqual(['https://fake.example/vymyslen']);
  });

  it('обрезает слишком длинную цитату вместо ошибки схемы', () => {
    const { citations } = keepKnownCitations(
      [{ url: 'https://grind.info/pomol', quote: 'слово '.repeat(300) }],
      SOURCES,
    );

    expect(citations[0]?.quote.length).toBeLessThanOrEqual(600);
  });
});

describe('runFactCheck', () => {
  it('без правок возвращает исходный markdown и пустые списки', async () => {
    const result = await runFactCheck(
      { language: 'ru', markdown: ARTICLE, sources: SOURCES },
      depsWith({}),
    );

    expect(result.artifact.markdown).toBe(ARTICLE);
    expect(result.artifact.citations).toEqual([]);
    expect(result.artifact.corrections).toEqual([]);
    expect(result.usage).toHaveLength(1);
  });

  it('применяет найденную правку и описывает её в corrections', async () => {
    const result = await runFactCheck(
      { language: 'ru', markdown: ARTICLE, sources: SOURCES },
      depsWith({
        corrections: [
          { original: 'не греет зерно', replacement: 'не перегревает зерно', reason: 'формулировка источника' },
        ],
        citations: [{ url: 'https://coffee.blog/kak-vybrat', quote: 'Жерновые модели мелют равномернее.' }],
      }),
    );

    expect(result.artifact.markdown).toContain('не перегревает зерно');
    expect(result.artifact.markdown).toContain('не греет зерно'); // заменили первое вхождение
    expect(result.artifact.corrections[0]).toContain('не перегревает зерно');
    expect(result.artifact.citations).toHaveLength(1);
  });

  it('правку с ненайденным фрагментом игнорирует и пишет об этом', async () => {
    const result = await runFactCheck(
      { language: 'ru', markdown: ARTICLE, sources: SOURCES },
      depsWith({
        corrections: [{ original: 'такого фрагмента в статье нет', replacement: 'замена' }],
      }),
    );

    expect(result.artifact.markdown).toBe(ARTICLE);
    expect(result.artifact.corrections.some((note) => note.includes('не применены'))).toBe(true);
  });

  it('битый ответ модели не роняет шаг: статья остаётся исходной', async () => {
    const result = await runFactCheck(
      { language: 'ru', markdown: ARTICLE, sources: SOURCES },
      depsThrowing(new AppError('external_service_error', 'Модель вернула не JSON')),
    );

    expect(result.artifact.markdown).toBe(ARTICLE);
    expect(result.artifact.corrections).toEqual([]);
    expect(result.artifact.citations).toEqual([]);
    expect(result.usage).toEqual([]);
  });

  it('лимит запросов и другие операционные ошибки не глотает', async () => {
    await expect(
      runFactCheck(
        { language: 'ru', markdown: ARTICLE, sources: SOURCES },
        depsThrowing(new AppError('rate_limited', 'OpenRouter ограничил частоту запросов')),
      ),
    ).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('фильтрует цитаты по спискам источников и пишет об отброшенных', async () => {
    const result = await runFactCheck(
      { language: 'ru', markdown: ARTICLE, sources: SOURCES },
      depsWith({
        citations: [
          { url: 'https://coffee.blog/kak-vybrat', quote: 'Жерновые модели мелют равномернее.' },
          { url: 'https://vymysel.example/x', quote: 'Придуманная ссылка.' },
        ],
      }),
    );

    expect(result.artifact.citations).toHaveLength(1);
    expect(result.artifact.corrections.at(-1)).toContain('vymysel.example');
  });

  it('короткий ответ модели не укорачивает статью сильнее суммы замен', async () => {
    const result = await runFactCheck(
      { language: 'ru', markdown: ARTICLE, sources: SOURCES },
      depsWith({
        corrections: [{ original: 'Жерновой помол равномерный', replacement: 'Помол ровный' }],
      }),
    );

    const reduction = 'Жерновой помол равномерный'.length - 'Помол ровный'.length;
    expect(result.artifact.markdown.length).toBeLessThan(ARTICLE.length);
    expect(result.artifact.markdown.length).toBeGreaterThanOrEqual(ARTICLE.length - reduction);
  });

  it('задаёт явный потолок выхода и даёт переопределить его входом', async () => {
    const llm = stubLlm(() => ({ object: {} }));
    await runFactCheck({ language: 'ru', markdown: ARTICLE, sources: SOURCES }, { ...depsWith({}), llm });
    expect(llm.structuredCalls[0]?.maxTokens).toBe(LLM_MAX_OUTPUT_TOKENS['fact-check']);

    const llmOverride = stubLlm(() => ({ object: {} }));
    await runFactCheck(
      { language: 'ru', markdown: ARTICLE, sources: SOURCES, maxTokens: 2000 },
      { ...depsWith({}), llm: llmOverride },
    );
    expect(llmOverride.structuredCalls[0]?.maxTokens).toBe(2000);
  });

  it('страховка от поедания текста осталась на месте', () => {
    expect(FACT_CHECK_MIN_KEEP_RATIO).toBe(0.5);
  });
});
