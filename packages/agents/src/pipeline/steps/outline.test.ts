import { describe, expect, it } from 'vitest';

import { LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import { MIN_SECTION_WORDS, normalizeOutline, runOutline, rawOutlineSchema } from './outline';
import { stubLlm } from '../testSupport';
import type { PipelineDeps } from '../types';

/**
 * Шаг `outline`: план разделов. Модель отвечает «сырым» JSON, поэтому
 * проверяются и правила нормализации (дубли, минимальный объём раздела,
 * бюджет слов), и то, что шаг действительно валидизирует ответ.
 */

const WORDS = { min: 1500, max: 2500 };

function depsWith(answer: unknown): PipelineDeps {
  return {
    llm: stubLlm(() => ({ object: answer })),
    serp: { name: 'stub', search: async () => [] },
    suggest: { name: 'stub', suggestions: async () => [] },
  };
}

const baseInput = {
  language: 'ru',
  ideaTitle: 'Как выбрать кофемолку для дома',
  keyword: 'кофемолка для дома',
  brandSummary: 'Mola — производитель жерновых кофемолок.',
  questions: ['как выбрать кофемолку'],
  sources: [{ title: 'Как выбрать кофемолку', thesis: 'Жернова равномернее.' }],
  wordsTarget: WORDS,
};

describe('normalizeOutline', () => {
  it('убирает дубли заголовков и считает цели по умолчанию', () => {
    const raw = rawOutlineSchema.parse({
      title: '  Как выбрать кофемолку  ',
      sections: [
        { heading: 'Виды помольных систем', thesis: 'Жерновые и ножевые' },
        { heading: 'виды помольных систем', thesis: 'Дубль' },
        { heading: 'Что проверить в магазине', thesis: 'Ровность помола' },
        { heading: 'Выводы', thesis: 'Итог' },
      ],
    });

    const outline = normalizeOutline(raw, WORDS);

    expect(outline.title).toBe('Как выбрать кофемолку');
    expect(outline.sections.map((section) => section.heading)).toEqual([
      'Виды помольных систем',
      'Что проверить в магазине',
      'Выводы',
    ]);
    expect(outline.sections[0]?.wordsTarget).toBe(500);
    expect(outline.targetWords).toBe(2000);
  });

  it('поднимает минимальный объём раздела и урезает сверхбюджетный план', () => {
    const raw = rawOutlineSchema.parse({
      title: 'План',
      sections: [
        { heading: 'Раздел один', thesis: '', wordsTarget: 10 },
        { heading: 'Раздел два', thesis: '', wordsTarget: 2000 },
        { heading: 'Раздел три', thesis: '', wordsTarget: 2000 },
      ],
    });

    const outline = normalizeOutline(raw, WORDS);

    expect(outline.sections[0]?.wordsTarget).toBe(MIN_SECTION_WORDS);
    expect(outline.sections[1]?.wordsTarget).toBe(1456);
    const total = outline.sections.reduce((sum, section) => sum + section.wordsTarget, 0);
    expect(total).toBeLessThanOrEqual(3100);
  });

  it('плана из двух разделов мало — шаг должен повториться', () => {
    const raw = rawOutlineSchema.parse({
      title: 'Коротко',
      sections: [
        { heading: 'Только один', thesis: '' },
        { heading: 'И второй', thesis: '' },
      ],
    });

    expect(() => normalizeOutline(raw, WORDS)).toThrowError(/слишком короткий план/);
  });
});

describe('runOutline', () => {
  it('прогоняет ответ модели через схему и возвращает usage', async () => {
    const deps = depsWith({
      title: 'Как выбрать кофемолку для дома',
      targetWords: 1800,
      intents: ['информационный'],
      sections: [
        { heading: 'Виды помольных систем', thesis: 'Жерновые и ножевые', wordsTarget: 600 },
        { heading: 'Что проверить в магазине', thesis: 'Ровность помола', wordsTarget: 600 },
        { heading: 'Выводы', thesis: 'Итог', wordsTarget: 400 },
      ],
    });

    const result = await runOutline(baseInput, deps);

    expect(result.artifact.sections).toHaveLength(3);
    expect(result.artifact.intents).toEqual(['информационный']);
    expect(result.usage[0]).toMatchObject({ promptTokens: 1200, completionTokens: 800 });
  });

  it('просит сильную модель и не принимает мусор вместо плана', async () => {
    const deps = depsWith({ sections: [{ heading: 'Один' }] });
    await expect(runOutline(baseInput, deps)).rejects.toMatchObject({ code: 'external_service_error' });

    const llm = stubLlm(() => ({ object: { sections: [{ heading: 'А' }, { heading: 'Б' }, { heading: 'В' }] } }));
    await expect(
      runOutline(baseInput, { ...depsWith({}), llm }),
    ).rejects.toBeInstanceOf(Error);
    expect(llm.structuredCalls[0]?.model).toBe('strong');
  });

  it('задаёт явный потолок выхода для плана', async () => {
    const llm = stubLlm(() => ({ object: { sections: [{ heading: 'Помол' }, { heading: 'Покупка' }, { heading: 'Выводы' }] } }));
    await runOutline(baseInput, { ...depsWith({}), llm });

    expect(llm.structuredCalls[0]?.maxTokens).toBe(LLM_MAX_OUTPUT_TOKENS.outline);
  });

  it('вход `maxTokens` важнее константы', async () => {
    const llm = stubLlm(() => ({ object: { sections: [{ heading: 'Помол' }, { heading: 'Покупка' }, { heading: 'Выводы' }] } }));
    await runOutline({ ...baseInput, maxTokens: 900 }, { ...depsWith({}), llm });

    expect(llm.structuredCalls[0]?.maxTokens).toBe(900);
  });
});
