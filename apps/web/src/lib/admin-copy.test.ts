import { describe, expect, it } from 'vitest';

import {
  BILLING_TRANSACTION_KINDS,
  BILLING_TRANSACTION_SOURCES,
  BILLING_TRANSACTION_STATUSES,
  BUDGET_POLICIES,
} from '@seoart/shared';

import { CREDIT_REASONS, type AdminErrorCode } from './admin-data';
import {
  adminErrorText,
  fill,
  getAdminCopy,
  transactionErrorText,
  type AdminCopy,
} from './admin-copy';

const LOCALES = ['en', 'ru'] as const;

/** Все коды отказа: запись typed как Record обязана быть полной. */
const ERROR_CODES: Record<AdminErrorCode, true> = {
  body: true,
  accountId: true,
  delta: true,
  reason: true,
  unauthorized: true,
  forbidden: true,
  notFound: true,
  insufficient: true,
  network: true,
};

/** Обходит словарь и возвращает все строки, какие в нём есть. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsOf);
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).flatMap(stringsOf);
  }
  return [];
}

/** Все листовые пути словаря, включая вложенные (`policies.free`). */
function keysOf(value: unknown, prefix = ''): string[] {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value as Record<string, unknown>)
      .flatMap(([key, nested]) => keysOf(nested, prefix === '' ? key : `${prefix}.${key}`))
      .sort();
  }
  return [prefix];
}

describe('getAdminCopy', () => {
  it('обе локали отдают словарь', () => {
    for (const locale of LOCALES) {
      expect(getAdminCopy(locale).heading.length).toBeGreaterThan(0);
    }
  });

  it('в словаре нет пустых строк', () => {
    for (const locale of LOCALES) {
      const texts = stringsOf(getAdminCopy(locale));
      expect(texts.length).toBeGreaterThan(20);
      for (const text of texts) {
        expect(text.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('en и ru различаются', () => {
    const en = getAdminCopy('en');
    const ru = getAdminCopy('ru');
    expect(en.heading).not.toBe(ru.heading);
    expect(en.submit).not.toBe(ru.submit);
    expect(en.errors.insufficient).not.toBe(ru.errors.insufficient);
  });
});

describe('errors', () => {
  it('у каждого кода отказа есть текст на обеих локалях', () => {
    for (const locale of LOCALES) {
      const { errors } = getAdminCopy(locale);
      for (const code of Object.keys(ERROR_CODES)) {
        expect(errors[code as AdminErrorCode].length).toBeGreaterThan(0);
      }
    }
  });

  it('adminErrorText отдаёт текст по коду, неизвестный код — общий текст body', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      expect(adminErrorText(copy, 'insufficient')).toBe(copy.errors.insufficient);
      expect(adminErrorText(copy, 'notFound')).toBe(copy.errors.notFound);
      expect(adminErrorText(copy, 'made-up')).toBe(copy.errors.body);
      expect(adminErrorText(copy, '')).toBe(copy.errors.body);
    }
  });
});

describe('основания движения кредитов', () => {
  it('подписаны все четыре основания', () => {
    for (const locale of LOCALES) {
      const { reasons } = getAdminCopy(locale);
      for (const reason of CREDIT_REASONS) {
        expect(reasons[reason].length).toBeGreaterThan(0);
      }
    }
  });

  it('разные основания не подписаны одним словом', () => {
    for (const locale of LOCALES) {
      const { reasons } = getAdminCopy(locale);
      const labels = CREDIT_REASONS.map((reason) => reasons[reason]);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });
});

describe('подстановки', () => {
  it('в заголовке итогов, баннере операции и подсказке баланса есть плейсхолдеры', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      expect(copy.totalsTitle).toContain('{accounts}');
      expect(copy.balanceNow).toContain('{balance}');
      for (const token of ['{name}', '{delta}', '{balance}']) {
        expect(copy.applied).toContain(token);
      }
    }
  });

  it('fill подставляет значения и не трогает чужие скобки', () => {
    expect(fill('Баланс {balance}', { balance: 12 })).toBe('Баланс 12');
    expect(fill('{a} и {b}', { a: 1, b: 'x' })).toBe('1 и x');
    expect(fill('{known} {unknown}', { known: 'ok' })).toBe('ok {unknown}');
    expect(fill('без подстановок', {})).toBe('без подстановок');
  });

  it('баннер операции собирается целиком', () => {
    const copy = getAdminCopy('en');
    const notice = fill(copy.applied, { name: 'example.com', delta: '+10', balance: 11 });
    expect(notice).toContain('example.com');
    expect(notice).toContain('+10');
    expect(notice).toContain('11');
    expect(notice).not.toContain('{');
  });
});

describe('колонки таблиц', () => {
  const check = (copy: AdminCopy, keys: readonly string[]) => {
    for (const key of keys) {
      const label = copy.columns[key as keyof AdminCopy['columns']];
      expect(label.length).toBeGreaterThan(0);
    }
  };

  it('у таблицы аккаунтов подписаны все восемь колонок', () => {
    for (const locale of LOCALES) {
      check(getAdminCopy(locale), [
        'account',
        'credits',
        'projects',
        'articles',
        'llmCalls',
        'cost',
        'clientCost',
        'margin',
      ]);
    }
  });

  it('у журналов вызовов и кредитов подписаны все колонки', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      for (const label of Object.values(copy.callsColumns)) {
        expect(label.length).toBeGreaterThan(0);
      }
      for (const label of Object.values(copy.txColumns)) {
        expect(label.length).toBeGreaterThan(0);
      }
    }
  });

  it('в журнале вызовов есть колонка цены для клиента', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      expect(copy.callsColumns.clientCost.trim().length).toBeGreaterThan(0);
      expect(copy.callsColumns.clientCost).not.toBe(copy.callsColumns.cost);
    }
  });
});

describe('три денежные колонки: реально, клиенту, разница', () => {
  it('en и ru имеют одинаковый набор ключей словаря', () => {
    expect(keysOf(getAdminCopy('en'))).toEqual(keysOf(getAdminCopy('ru')));
  });

  it('колонки подписаны разными словами, итоги — тоже', () => {
    for (const locale of LOCALES) {
      const { columns, totals } = getAdminCopy(locale);
      const labels = [columns.cost, columns.clientCost, columns.margin];
      for (const label of labels) {
        expect(label.trim().length).toBeGreaterThan(0);
      }
      expect(new Set(labels).size).toBe(labels.length);

      const totalsLabels = [totals.cost, totals.clientCost, totals.margin];
      for (const label of totalsLabels) {
        expect(label.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

describe('политика бюджета', () => {
  it('подписаны обе политики enum, тексты различаются', () => {
    for (const locale of LOCALES) {
      const { policies } = getAdminCopy(locale);
      expect(Object.keys(policies).sort()).toEqual([...BUDGET_POLICIES].sort());

      const labels = BUDGET_POLICIES.map((policy) => policies[policy].trim());
      for (const label of labels) {
        expect(label.length).toBeGreaterThan(0);
      }
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('ru не копирует en в новых строках', () => {
    const en = getAdminCopy('en');
    const ru = getAdminCopy('ru');
    expect(ru.policyTitle).not.toBe(en.policyTitle);
    expect(ru.policySubmit).not.toBe(en.policySubmit);
    for (const policy of BUDGET_POLICIES) {
      expect(ru.policies[policy]).not.toBe(en.policies[policy]);
    }
  });

  it('подсказка бюджета, «сейчас» и баннер сохранения содержат подстановки', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      for (const token of ['{budget}', '{spent}', '{left}']) {
        expect(copy.policyBudget).toContain(token);
      }
      expect(copy.policyNow).toContain('{policy}');
      for (const token of ['{name}', '{policy}']) {
        expect(copy.policyApplied).toContain(token);
      }
    }
  });

  it('баннер сохранения собирается целиком и для pause, и для free', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      for (const policy of BUDGET_POLICIES) {
        const notice = fill(copy.policyApplied, { name: 'yandex.ru', policy: copy.policies[policy] });
        expect(notice).toContain('yandex.ru');
        expect(notice).toContain(copy.policies[policy]);
        expect(notice).not.toContain('{');
      }
    }
  });

  it('строка бюджета аккаунта собирается из трёх чисел', () => {
    const copy = getAdminCopy('ru');
    const line = fill(copy.policyBudget, { budget: '$60', spent: '$0.012', left: '$59.988' });
    expect(line).toContain('$60');
    expect(line).toContain('$0.012');
    expect(line).toContain('$59.988');
    expect(line).not.toContain('{');
  });
});

describe('транзакции биллинга', () => {
  it('подписаны все статусы, виды и источники, тексты различаются', () => {
    for (const locale of LOCALES) {
      const tx = getAdminCopy(locale).transactions;

      expect(Object.keys(tx.statuses).sort()).toEqual([...BILLING_TRANSACTION_STATUSES].sort());
      const statusLabels = BILLING_TRANSACTION_STATUSES.map((status) => tx.statuses[status].trim());
      expect(new Set(statusLabels).size).toBe(statusLabels.length);

      expect(Object.keys(tx.kinds).sort()).toEqual([...BILLING_TRANSACTION_KINDS].sort());
      const kindLabels = BILLING_TRANSACTION_KINDS.map((value) => tx.kinds[value].trim());
      expect(new Set(kindLabels).size).toBe(kindLabels.length);

      expect(Object.keys(tx.sources).sort()).toEqual([...BILLING_TRANSACTION_SOURCES].sort());
      const sourceLabels = BILLING_TRANSACTION_SOURCES.map((value) => tx.sources[value].trim());
      expect(new Set(sourceLabels).size).toBe(sourceLabels.length);
    }
  });

  it('у таблицы транзакций подписаны все десять колонок', () => {
    for (const locale of LOCALES) {
      const labels = Object.values(getAdminCopy(locale).transactions.columns);
      expect(labels).toHaveLength(10);
      for (const label of labels) {
        expect(label.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('en и ru различаются в новых строках', () => {
    const en = getAdminCopy('en').transactions;
    const ru = getAdminCopy('ru').transactions;
    expect(ru.title).not.toBe(en.title);
    expect(ru.createSubmit).not.toBe(en.createSubmit);
    expect(ru.confirm).not.toBe(en.confirm);
    expect(ru.reject).not.toBe(en.reject);
    expect(keysOf(ru)).toEqual(keysOf(en));
  });

  it('баннеры решения и ошибка статуса содержат нужные подстановки', () => {
    for (const locale of LOCALES) {
      const tx = getAdminCopy(locale).transactions;
      for (const token of ['{name}', '{kind}']) {
        expect(tx.created).toContain(token);
      }
      for (const token of ['{name}', '{credits}', '{balance}']) {
        expect(tx.confirmed).toContain(token);
      }
      expect(tx.rejectDone).toContain('{name}');
      expect(tx.errors.notPending).toContain('{status}');
    }
  });

  it('баннер подтверждения собирается целиком', () => {
    for (const locale of LOCALES) {
      const tx = getAdminCopy(locale).transactions;
      const notice = fill(tx.confirmed, { name: 'example.com', credits: '+10', balance: 110 });
      expect(notice).toContain('example.com');
      expect(notice).toContain('+10');
      expect(notice).toContain('110');
      expect(notice).not.toContain('{');
    }
  });
});

describe('transactionErrorText: отказы по заявкам по-человечески', () => {
  const FIELDS = ['kind', 'planId', 'credits', 'amountUsd', 'periodEnd', 'reason'] as const;

  it('каждое поле 400 получает свой текст, отличный от общего «malformed body»', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      const texts = FIELDS.map((field) => transactionErrorText(copy, 'body', field));
      for (const text of texts) {
        expect(text.trim().length).toBeGreaterThan(0);
        expect(text).not.toBe(copy.errors.body);
      }
      expect(new Set(texts).size).toBe(texts.length);
    }
  });

  it('409 неPending называет статус и не оставляет подстановок', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      for (const status of BILLING_TRANSACTION_STATUSES) {
        const text = transactionErrorText(copy, 'notPending', undefined, status);
        expect(text).toContain(copy.transactions.statuses[status]);
        expect(text).not.toContain('{');
        expect(text).not.toBe(copy.errors.body);
      }
    }
  });

  it('409 с незнакомым статусом показывает строку базы, а не пустоту', () => {
    const copy = getAdminCopy('ru');
    expect(transactionErrorText(copy, 'notPending', undefined, 'refunded')).toContain('refunded');
    expect(transactionErrorText(copy, 'notPending')).not.toContain('{');
  });

  it('404 различает пропавшие аккаунт, тариф и саму заявку', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      const tx = copy.transactions.errors;
      expect(transactionErrorText(copy, 'notFound', 'accountId')).toBe(tx.accountGone);
      expect(transactionErrorText(copy, 'notFound', 'planId')).toBe(tx.planGone);
      expect(transactionErrorText(copy, 'notFound')).toBe(tx.notFound);
      expect(new Set([tx.accountGone, tx.planGone, tx.notFound]).size).toBe(3);
    }
  });

  it('отказ без причины и нехватка кредитов объяснены своими словами', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      expect(transactionErrorText(copy, 'reason')).toBe(copy.transactions.errors.reason);
      expect(transactionErrorText(copy, 'reason')).not.toBe(copy.errors.body);
      expect(transactionErrorText(copy, 'insufficient')).toBe(copy.errors.insufficient);
      expect(transactionErrorText(copy, 'accountId')).toBe(copy.transactions.errors.accountGone);
    }
  });

  it('неизвестный код остаётся общим текстом body', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      expect(transactionErrorText(copy, 'made-up')).toBe(copy.errors.body);
      expect(transactionErrorText(copy, '')).toBe(copy.errors.body);
    }
  });
});

describe('поиск аккаунта и его карточка', () => {
  it('каждая строка поиска и карточки заполнена на обеих локалях', () => {
    for (const locale of LOCALES) {
      const { accountPicker, accountCard, noAccountHint } = getAdminCopy(locale);
      for (const text of [...Object.values(accountPicker), ...Object.values(accountCard)]) {
        expect(text.trim().length).toBeGreaterThan(0);
      }
      expect(noAccountHint.trim().length).toBeGreaterThan(0);
    }
  });

  it('en и ru различаются в каждой новой строке', () => {
    const en = getAdminCopy('en');
    const ru = getAdminCopy('ru');
    for (const key of Object.keys(en.accountPicker)) {
      expect(ru.accountPicker[key as keyof typeof en.accountPicker]).not.toBe(
        en.accountPicker[key as keyof typeof en.accountPicker],
      );
    }
    for (const key of Object.keys(en.accountCard)) {
      expect(ru.accountCard[key as keyof typeof en.accountCard]).not.toBe(
        en.accountCard[key as keyof typeof en.accountCard],
      );
    }
    expect(ru.noAccountHint).not.toBe(en.noAccountHint);
  });

  it('ru не копирует английские слова в новых строках', () => {
    const ru = getAdminCopy('ru');
    for (const text of [...Object.values(ru.accountPicker), ...Object.values(ru.accountCard)]) {
      expect(text).toMatch(/[А-Яа-яЁё]/u);
    }
  });

  it('подстановки `{count}` и `{email}` на месте и собираются в строку', () => {
    for (const locale of LOCALES) {
      const { accountPicker } = getAdminCopy(locale);
      expect(accountPicker.found).toContain('{count}');
      expect(accountPicker.selected).toContain('{email}');

      const found = fill(accountPicker.found, { count: 3 });
      expect(found).not.toContain('{');
      expect(found).toContain('3');

      const selected = fill(accountPicker.selected, {
        email: 'test+pavel.abraksas@gmail.com',
      });
      expect(selected).toContain('test+pavel.abraksas@gmail.com');
      expect(selected).not.toContain('{');
    }
  });

  it('подсказка «нет аккаунта» — свои слова, а не код ошибки и не пустота', () => {
    for (const locale of LOCALES) {
      const copy = getAdminCopy(locale);
      expect(copy.noAccountHint).not.toBe(copy.errors.accountId);
      expect(copy.noAccountHint).not.toBe(copy.accountCard.empty);
      expect(copy.accountCard.empty).not.toBe(copy.accountCard.title);
    }
  });

  it('метки карточки различаются: почту, имя и id не назвать одним словом', () => {
    for (const locale of LOCALES) {
      const { accountCard } = getAdminCopy(locale);
      const labels = [
        accountCard.emailLabel,
        accountCard.nameLabel,
        accountCard.idLabel,
        accountCard.policyLabel,
      ];
      expect(new Set(labels).size).toBe(labels.length);
    }
  });
});
