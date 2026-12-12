/**
 * Тесты `billing-copy.ts`: наборы en/ru совпадают по ключам, строки непустые,
 * `checkoutErrorText` покрывает все коды `/api/billing/checkout`, блок бюджета
 * покрывает enum `budget_policy`, а текст про ненастроенную оплату называет
 * переменные, которых не хватает.
 */

import { describe, expect, it } from 'vitest';

import { BUDGET_POLICIES } from '@seoart/shared';

import { BUDGET_ROLLING_DAYS, CHECKOUT_HTTP } from './billing';
import { checkoutErrorText, getBillingCopy } from './billing-copy';

/** Все строковые пути словаря, включая вложенные (`errors.network`). */
function keysOf(value: object, prefix = ''): string[] {
  const out: string[] = [];
  for (const [key, nested] of Object.entries(value)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (nested !== null && typeof nested === 'object' && !Array.isArray(nested)) {
      out.push(...keysOf(nested, path));
      continue;
    }
    out.push(path);
  }
  return out.sort();
}

function stringsOf(value: object, prefix = ''): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [key, nested] of Object.entries(value)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (nested !== null && typeof nested === 'object' && !Array.isArray(nested)) {
      out.push(...stringsOf(nested, path));
      continue;
    }
    out.push([path, String(nested)]);
  }
  return out;
}

describe('getBillingCopy', () => {
  it('en и ru имеют одинаковый набор ключей', () => {
    expect(keysOf(getBillingCopy('en'))).toEqual(keysOf(getBillingCopy('ru')));
  });

  it('все строки непустые', () => {
    for (const locale of ['en', 'ru'] as const) {
      for (const [path, value] of stringsOf(getBillingCopy(locale))) {
        expect(value.trim(), `${locale}.${path}`).not.toBe('');
      }
    }
  });

  it('en и ru различаются текстами', () => {
    const en = getBillingCopy('en');
    const ru = getBillingCopy('ru');
    expect(en.heading).not.toBe(ru.heading);
    expect(en.chooseCta).not.toBe(ru.chooseCta);
    expect(en.statuses.active).not.toBe(ru.statuses.active);
  });

  it('в тексте про ненастроенную оплату названы обе переменные', () => {
    for (const locale of ['en', 'ru'] as const) {
      const copy = getBillingCopy(locale);
      expect(copy.notConfiguredText).toContain('STRIPE_SECRET_KEY');
      expect(copy.notConfiguredText).toContain('STRIPE_WEBHOOK_SECRET');
    }
  });

  it('подписи статусов покрывают enum subscription_status', () => {
    const copy = getBillingCopy('en');
    expect(Object.keys(copy.statuses).sort()).toEqual(
      ['active', 'canceled', 'incomplete', 'past_due'].sort(),
    );
  });

  it('блок бюджета: все строки обеих локалей непустые', () => {
    const keys = [
      'budgetHeading',
      'budgetHint',
      'budgetPlanLabel',
      'budgetLimitLabel',
      'budgetSpentLabel',
      'budgetRemainingLabel',
      'budgetPeriodLabel',
      'budgetPeriodRolling',
      'budgetModeLabel',
      'budgetNoLimit',
      'budgetNoLimitHint',
      'budgetExhausted',
    ] as const;

    for (const locale of ['en', 'ru'] as const) {
      const copy = getBillingCopy(locale);
      for (const key of keys) {
        expect(copy[key].trim(), `${locale}.${key}`).not.toBe('');
      }
    }
  });

  it('режим при исчерпании покрывает enum budget_policy и отличается от en', () => {
    for (const locale of ['en', 'ru'] as const) {
      const copy = getBillingCopy(locale);
      expect(Object.keys(copy.budgetPolicies).sort()).toEqual([...BUDGET_POLICIES].sort());
      for (const policy of BUDGET_POLICIES) {
        expect(copy.budgetPolicies[policy].trim()).not.toBe('');
      }
    }

    const en = getBillingCopy('en');
    const ru = getBillingCopy('ru');
    expect(ru.budgetHeading).not.toBe(en.budgetHeading);
    for (const policy of BUDGET_POLICIES) {
      expect(ru.budgetPolicies[policy]).not.toBe(en.budgetPolicies[policy]);
    }
  });

  it('у скользящего окна подставляется число дней', () => {
    for (const locale of ['en', 'ru'] as const) {
      const line = getBillingCopy(locale).budgetPeriodRolling;
      expect(line).toContain('{days}');
      expect(line.replace('{days}', String(BUDGET_ROLLING_DAYS))).not.toContain('{days}');
    }
  });
});

describe('checkoutErrorText', () => {
  it('каждый код из CHECKOUT_HTTP переводится', () => {
    const copy = getBillingCopy('en');
    const codes = Object.values(CHECKOUT_HTTP).map((entry) => entry.code);

    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      expect(checkoutErrorText(code, copy)).not.toBe('');
      expect(checkoutErrorText(code, copy)).not.toBe(copy.errors.fallback);
    }
  });

  it('коды различаются текстами, plan_id читается как неверное тело', () => {
    const copy = getBillingCopy('en');
    expect(checkoutErrorText('plan_id', copy)).toBe(copy.errors.invalidBody);
    expect(checkoutErrorText('billing_not_configured', copy)).toBe(
      copy.errors.billingNotConfigured,
    );
    expect(checkoutErrorText('plan_not_found', copy)).not.toBe(
      checkoutErrorText('plan_not_sellable', copy),
    );
  });

  it('неизвестный код — общее сообщение, а не текст провайдера', () => {
    const copy = getBillingCopy('ru');
    expect(checkoutErrorText('внутренняя_деталь', copy)).toBe(copy.errors.fallback);
    expect(checkoutErrorText('', copy)).toBe(copy.errors.fallback);
  });
});
