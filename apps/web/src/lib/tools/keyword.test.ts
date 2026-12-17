import { describe, expect, it } from 'vitest';

import { estimateKeywordDifficulty } from './keyword';

describe('estimateKeywordDifficulty', () => {
  it('пустой ключ — score 0, low', () => {
    const result = estimateKeywordDifficulty('   ');
    expect(result.score).toBe(0);
    expect(result.level).toBe('low');
  });

  it('короткий ключ сложнее длинного', () => {
    const short = estimateKeywordDifficulty('chair');
    const long = estimateKeywordDifficulty('ergonomic chair for back pain with lumbar support');
    expect(short.score).toBeGreaterThan(long.score);
  });

  it('цифры снижают оценку', () => {
    const withDigits = estimateKeywordDifficulty('model X200');
    const without = estimateKeywordDifficulty('model chair');
    expect(withDigits.score).toBeLessThanOrEqual(without.score);
  });

  it('коммерческие слова поднимают', () => {
    const commercial = estimateKeywordDifficulty('buy ergonomic chair price');
    const neutral = estimateKeywordDifficulty('ergonomic chair');
    expect(commercial.score).toBeGreaterThan(neutral.score);
  });

  it('информационные слова снижают', () => {
    const info = estimateKeywordDifficulty('what is an ergonomic chair');
    const neutral = estimateKeywordDifficulty('ergonomic chair');
    expect(info.score).toBeLessThanOrEqual(neutral.score);
  });

  it('балл в диапазоне 0..100', () => {
    for (const kw of ['a', 'buy cheap ergonomic chair 2026 near me', 'how to fix a chair at home']) {
      const { score } = estimateKeywordDifficulty(kw);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
    }
  });

  it('уровни low/medium/high по порогам', () => {
    expect(estimateKeywordDifficulty('what is a x').level).toBe('low');
    expect(estimateKeywordDifficulty('chair').level).not.toBe('low');
    expect(estimateKeywordDifficulty('buy chair price').level).toBe('high');
  });

  it('причины — коды из KeywordReason, а не человекочитаемые строки', () => {
    expect(estimateKeywordDifficulty('   ').reasons).toEqual(['empty']);
    expect(estimateKeywordDifficulty('chair').reasons).toEqual(['short']);
    expect(estimateKeywordDifficulty('model X200').reasons).toEqual(['short', 'digits']);
    expect(estimateKeywordDifficulty('buy model X200').reasons).toEqual(['digits', 'commercial']);
    expect(estimateKeywordDifficulty('what is an ergonomic chair').reasons).toEqual(['informational']);
  });
});
