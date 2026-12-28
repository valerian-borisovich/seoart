import { describe, expect, it } from 'vitest';

import { pseoCopy } from './pseo-copy';

describe('pseoCopy', () => {
  it('ru и en имеют одинаковый набор ключей', () => {
    const keys = (o: object): string[] => Object.keys(o).sort();
    expect(keys(pseoCopy.en)).toEqual(keys(pseoCopy.ru));
    expect(keys(pseoCopy.en.fields)).toEqual(keys(pseoCopy.ru.fields));
    expect(keys(pseoCopy.en.list)).toEqual(keys(pseoCopy.ru.list));
    expect(keys(pseoCopy.en.hints)).toEqual(keys(pseoCopy.ru.hints));
  });

  it('динамические строки подставляют число', () => {
    expect(pseoCopy.en.list.generated(1)).toBe('1 page created');
    expect(pseoCopy.ru.list.generated(3)).toBe('создано страниц: 3');
    expect(pseoCopy.ru.list.rows(12)).toBe('строк: 12');
  });

  it('list содержит выбор типа и текст про нехватку кредитов', () => {
    for (const copy of [pseoCopy.en, pseoCopy.ru]) {
      expect(copy.list.kind.trim()).not.toBe('');
      expect(copy.list.kindArticle.trim()).not.toBe('');
      expect(copy.list.kindNews.trim()).not.toBe('');
      expect(copy.list.noCredits.trim()).not.toBe('');
    }
    // Названия типов — короткие слова: они стоят в селекторе карточки.
    expect(pseoCopy.ru.list.kindArticle).toBe('Статья');
    expect(pseoCopy.ru.list.kindNews).toBe('Новость');
  });
});
