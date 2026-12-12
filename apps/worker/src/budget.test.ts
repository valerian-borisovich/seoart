/**
 * Тесты решения о бюджете: границы «хватает / не хватает» и обе политики.
 *
 * Ни базы, ни сети: на вход подаются числа, на выходе — одно из трёх слов.
 * Границы здесь важнее среднего: именно на них (ровно остаток, ровно ноль,
 * перерасход) биллинг либо честно дописывает статью, либо уходит на бесплатные
 * модели, либо останавливается.
 */

import { describe, expect, it } from 'vitest';
import { AppError, DEFAULT_CLIENT_MARKUP_PERCENT } from '@seoart/shared';

import {
  BUDGET_DECISIONS,
  budgetDecision,
  expectedArticleClientUsd,
  FALLBACK_ARTICLE_REAL_COST_USD,
  type BudgetDecisionInput,
} from './budget';

function input(overrides: Partial<BudgetDecisionInput> = {}): BudgetDecisionInput {
  return {
    budgetUsd: 49,
    spentUsd: 0,
    expectedClientUsd: 0.12,
    policy: 'free',
    ...overrides,
  };
}

describe('budgetDecision: бюджета хватает', () => {
  it('решение отдаёт одно из трёх слов', () => {
    expect([...BUDGET_DECISIONS]).toEqual(['normal', 'free', 'pause']);
  });

  it('остаток больше ожидаемой цены — обычный режим', () => {
    expect(budgetDecision(input({ budgetUsd: 49, spentUsd: 10 }))).toBe('normal');
  });

  it('ожидаемая цена равна остатку — всё ещё обычный режим', () => {
    expect(budgetDecision(input({ budgetUsd: 10, spentUsd: 9.88, expectedClientUsd: 0.12 }))).toBe(
      'normal',
    );
  });

  it('ожидаемая цена на миг больше остатка — уже не обычный режим', () => {
    expect(
      budgetDecision(input({ budgetUsd: 10, spentUsd: 9.88, expectedClientUsd: 0.120001 })),
    ).toBe('free');
  });

  it('нулевая ожидаемая цена при положительном остатке — обычный режим', () => {
    expect(budgetDecision(input({ budgetUsd: 49, spentUsd: 1, expectedClientUsd: 0 }))).toBe(
      'normal',
    );
  });

  it('нулевая ожидаемая цена при исчерпанном бюджете — не обычный режим', () => {
    // Остатка нет вовсе: решение отдаёт политике, иначе $0 бюджета открыл бы
    // дорогу платным моделям.
    expect(budgetDecision(input({ budgetUsd: 0, spentUsd: 0, expectedClientUsd: 0 }))).toBe('free');
    expect(
      budgetDecision(input({ budgetUsd: 0, spentUsd: 0, expectedClientUsd: 0, policy: 'pause' })),
    ).toBe('pause');
  });
});

describe('budgetDecision: бюджета не хватает', () => {
  it('политика free — переходим на бесплатные модели', () => {
    expect(budgetDecision(input({ budgetUsd: 10, spentUsd: 9.95 }))).toBe('free');
  });

  it('политика pause — пауза', () => {
    expect(budgetDecision(input({ budgetUsd: 10, spentUsd: 9.95, policy: 'pause' }))).toBe('pause');
  });

  it('бюджет $0 и расходов не было — free-модели (нулевой тариф)', () => {
    expect(budgetDecision(input({ budgetUsd: 0, spentUsd: 0 }))).toBe('free');
  });

  it('бюджет $0 при политике pause — пауза', () => {
    expect(budgetDecision(input({ budgetUsd: 0, spentUsd: 0, policy: 'pause' }))).toBe('pause');
  });

  it('перерасход (потрачено больше бюджета) при политике free — free-модели', () => {
    expect(budgetDecision(input({ budgetUsd: 10, spentUsd: 12.4 }))).toBe('free');
  });

  it('перерасход при политике pause — пауза', () => {
    expect(budgetDecision(input({ budgetUsd: 10, spentUsd: 12.4, policy: 'pause' }))).toBe('pause');
  });

  it('остаток меньше цента не спасает статью', () => {
    expect(budgetDecision(input({ budgetUsd: 10, spentUsd: 9.999999, expectedClientUsd: 0.01 }))).toBe(
      'free',
    );
  });
});

describe('budgetDecision: плохой вход', () => {
  it('отрицательный бюджет — типизированная ошибка', () => {
    expect(() => budgetDecision(input({ budgetUsd: -1 }))).toThrowError(AppError);
  });

  it('отрицательная сумма расходов — типизированная ошибка', () => {
    expect(() => budgetDecision(input({ spentUsd: -0.01 }))).toThrowError(/spentUsd/);
  });

  it('ожидаемая цена NaN — типизированная ошибка', () => {
    expect(() => budgetDecision(input({ expectedClientUsd: Number.NaN }))).toThrowError(
      /expectedClientUsd/,
    );
  });

  it('ожидаемая цена Infinity — типизированная ошибка', () => {
    expect(() => budgetDecision(input({ expectedClientUsd: Number.POSITIVE_INFINITY }))).toThrowError(
      AppError,
    );
  });

  it('ожидаемая цена меньше нуля — типизированная ошибка', () => {
    expect(() => budgetDecision(input({ expectedClientUsd: -0.12 }))).toThrowError(
      /expectedClientUsd/,
    );
  });
});

describe('expectedArticleClientUsd: медиана или запасная оценка', () => {
  it('медиана есть — берём её как есть', () => {
    expect(expectedArticleClientUsd(0.335721)).toBe(0.335721);
  });

  it('медиана 0 (вся история на бесплатных моделях) — остаётся 0', () => {
    expect(expectedArticleClientUsd(0)).toBe(0);
  });

  it('истории нет — запасная оценка с наценкой по умолчанию', () => {
    expect(expectedArticleClientUsd(null)).toBe(
      FALLBACK_ARTICLE_REAL_COST_USD * (1 + DEFAULT_CLIENT_MARKUP_PERCENT / 100),
    );
    expect(expectedArticleClientUsd(null)).toBe(0.12);
  });

  it('истории нет — запасная оценка учитывает текущую наценку', () => {
    expect(expectedArticleClientUsd(null, 0)).toBe(0.1);
    expect(expectedArticleClientUsd(null, 100)).toBe(0.2);
  });

  it('испорченная медиана (NaN, отрицательная) — считаем «истории нет»', () => {
    expect(expectedArticleClientUsd(Number.NaN)).toBe(0.12);
    expect(expectedArticleClientUsd(-1)).toBe(0.12);
    expect(expectedArticleClientUsd(Number.POSITIVE_INFINITY)).toBe(0.12);
  });
});
