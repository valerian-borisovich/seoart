import { describe, expect, it } from 'vitest';

import { LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import {
  WRITE_MIN_WORDS,
  markdownHeadings,
  missingSections,
  normalizeArticleMarkdown,
  runWrite,
} from './write';
import { stubLlm } from '../testSupport';
import { writeArtifactSchema, type OutlineArtifact, type ResearchArtifact } from '../artifacts';
import type { PipelineDeps } from '../types';

/**
 * Шаг `write`: план → markdown. Проверяем «приборку» ответа модели (обрамление,
 * лишний H1, пустые строки), подсчёт слов и защиту от статьи, которая плану
 * не следует.
 */

const OUTLINE: OutlineArtifact = {
  title: 'Как выбрать кофемолку для дома',
  targetWords: 1800,
  intents: ['информационный'],
  sections: [
    { heading: 'Виды помольных систем', thesis: 'Жерновые и ножевые', wordsTarget: 700 },
    { heading: 'Что проверить в магазине', thesis: 'Ровность помола', wordsTarget: 700 },
    { heading: 'Выводы', thesis: 'Итог', wordsTarget: 400 },
  ],
};

const RESEARCH: ResearchArtifact = {
  query: 'кофемолка для дома',
  sources: [
    {
      url: 'https://coffee.blog/kak-vybrat',
      title: 'Как выбрать кофемолку',
      snippet: 'Жерновые модели мелют равномернее.',
      thesis: 'Жерновые модели мелют равномернее.',
    },
  ],
  questions: ['как выбрать кофемолку'],
};

/** Текста много, чтобы пройти порог минимального объёма. */
function paragraph(): string {
  return Array.from({ length: 25 }, () => 'Жерновой помол равномерный и не греет зерно').join(' ');
}

function article(headings: readonly string[]): string {
  return headings.map((heading) => `## ${heading}\n\n${paragraph()}`).join('\n\n');
}

function depsWith(text: string): PipelineDeps {
  return {
    llm: stubLlm(() => ({ text })),
    serp: { name: 'stub', search: async () => [] },
    suggest: { name: 'stub', suggestions: async () => [] },
  };
}

const baseInput = {
  language: 'ru',
  outline: OUTLINE,
  research: RESEARCH,
  brandSummary: 'Mola — производитель жерновых кофемолок.',
};

describe('normalizeArticleMarkdown', () => {
  it('снимает обрамление ```markdown и убирает H1', () => {
    const normalized = normalizeArticleMarkdown(
      '```markdown\n# Как выбрать кофемолку\n\n## Раздел\n\nТекст\n\n\n\nЕщё текст\n```',
    );

    expect(normalized.startsWith('## Раздел')).toBe(true);
    expect(normalized).not.toContain('# Как выбрать');
    expect(normalized).not.toContain('```');
    expect(normalized).not.toContain('\n\n\n');
  });
});

describe('missingSections и markdownHeadings', () => {
  it('находит заголовки и недостающие разделы плана с допуском на окончание', () => {
    const markdown = article(['Виды помольных систем', 'Что проверить в магазине']);

    expect(markdownHeadings(markdown)).toEqual([
      'виды помольных систем',
      'что проверить в магазине',
    ]);
    expect(missingSections(OUTLINE, markdown)).toEqual(['Выводы']);
  });
});

describe('runWrite', () => {
  it('пишет статью по плану, считает слова и отдаёт usage', async () => {
    const result = await runWrite(
      baseInput,
      depsWith(article(['Виды помольных систем', 'Что проверить в магазине', 'Выводы'])),
    );

    expect(result.artifact.markdown).toContain('## Выводы');
    expect(result.artifact.words).toBeGreaterThan(WRITE_MIN_WORDS);
    expect(result.usage).toHaveLength(1);
  });

  it('короткий текст — ошибка провайдера, шаг имеет смысл повторить', async () => {
    await expect(runWrite(baseInput, depsWith('Коротко.'))).rejects.toMatchObject({
      code: 'external_service_error',
    });
  });

  it('пропало больше половины разделов — статья плану не следует', async () => {
    await expect(
      runWrite(baseInput, depsWith(article(['Выводы', 'Прочее']))),
    ).rejects.toMatchObject({ code: 'external_service_error' });
  });

  it('просит сильную модель', async () => {
    const llm = stubLlm(() => ({ text: article(['Виды помольных систем', 'Что проверить в магазине', 'Выводы']) }));
    await runWrite(baseInput, { ...depsWith(''), llm });

    expect(llm.textCalls[0]?.model).toBe('strong');
  });

  it('задаёт явный потолок выхода — иначе шлюз обрежет статью', async () => {
    const llm = stubLlm(() => ({ text: article(['Виды помольных систем', 'Что проверить в магазине', 'Выводы']) }));
    await runWrite(baseInput, { ...depsWith(''), llm });

    expect(llm.textCalls[0]?.maxTokens).toBe(LLM_MAX_OUTPUT_TOKENS.write);
  });

  it('вход `maxTokens` важнее константы', async () => {
    const llm = stubLlm(() => ({ text: article(['Виды помольных систем', 'Что проверить в магазине', 'Выводы']) }));
    await runWrite({ ...baseInput, maxTokens: 1234 }, { ...depsWith(''), llm });

    expect(llm.textCalls[0]?.maxTokens).toBe(1234);
  });
});

describe('writeArtifactSchema', () => {
  it('по-прежнему отвергает короткий markdown: объём статьи не снижаем', () => {
    expect(() => writeArtifactSchema.parse({ markdown: 'Коротко.', words: 1 })).toThrowError(
      /Поле короче допустимого: markdown/,
    );
  });
});
