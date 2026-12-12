/**
 * Тексты страницы `/admin` и ошибок `/api/admin/*` (en/ru).
 *
 * Отдельный словарь, а не общий i18n: страница не тянет общий словарь, и
 * параллельная работа над ним не конфликтует. Ключи `errors` — машинные коды,
 * которые возвращают роуты (`accountId`, `insufficient`, …), поэтому интерфейс
 * выведен из `AdminErrorCode`: забыть перевод нового кода = ошибка типов.
 */

import type {
  BillingTransactionKind,
  BillingTransactionSource,
  BillingTransactionStatus,
  BudgetPolicy,
} from '@seoart/shared';

import type { AdminErrorCode, CreditReasonKey } from './admin-data';

export interface AdminCopy {
  readonly heading: string;
  readonly lead: string;
  readonly backToApp: string;

  /** Вкладки админки: аккаунты и тарифы живут на разных страницах. */
  readonly adminNav: {
    readonly accounts: string;
    readonly plans: string;
  };

  /** Подстановка {accounts}. */
  readonly totalsTitle: string;
  readonly totals: {
    readonly accounts: string;
    readonly credits: string;
    readonly projects: string;
    readonly articles: string;
    readonly llmCalls: string;
    /** То, что реально списал провайдер (`cost_usd`). */
    readonly cost: string;
    /** То, что посчитано клиенту (`client_cost_usd`). */
    readonly clientCost: string;
    /** Клиентская цена минус реальная: заработок продукта. */
    readonly margin: string;
  };

  readonly accountsTitle: string;
  readonly accountsHint: string;
  readonly columns: {
    readonly account: string;
    readonly credits: string;
    readonly projects: string;
    readonly articles: string;
    readonly llmCalls: string;
    readonly cost: string;
    readonly clientCost: string;
    readonly margin: string;
  };
  readonly emptyAccounts: string;

  /**
   * Поиск аккаунта по почте: поле, подсказки и строки результата. Таблицы всех
   * аккаунтов на странице больше нет — аккаунт выбирают вводом почты.
   */
  readonly accountPicker: {
    readonly label: string;
    readonly placeholder: string;
    readonly hint: string;
    /** Подстановка {count}. */
    readonly found: string;
    readonly nothing: string;
    /** Подстановка {email}. */
    readonly selected: string;
    readonly clear: string;
  };

  /** Карточка выбранного аккаунта: чем он различается и его деньги. */
  readonly accountCard: {
    readonly title: string;
    readonly empty: string;
    readonly emailLabel: string;
    readonly nameLabel: string;
    readonly idLabel: string;
    readonly policyLabel: string;
  };

  /** Подсказка под поиском, пока аккаунт не выбран: что сделать, чтобы открыть формы. */
  readonly noAccountHint: string;

  readonly creditsTitle: string;
  readonly creditsHint: string;
  /** Подстановка {balance}. */
  readonly balanceNow: string;
  readonly accountLabel: string;
  readonly deltaLabel: string;
  readonly deltaHint: string;
  readonly reasonLabel: string;
  readonly reasonHint: string;
  readonly reasons: Record<CreditReasonKey, string>;
  readonly submit: string;
  readonly submitting: string;
  /** Подстановка {name}, {delta}, {balance}. */
  readonly applied: string;

  /**
   * Политика бюджета аккаунта: что делает воркер, когда денежный лимит
   * периода (`plans.budget_usd` или снимок подписки) исчерпан.
   */
  readonly policyTitle: string;
  readonly policyHint: string;
  readonly policyAccountLabel: string;
  readonly policyAccountHint: string;
  readonly policyLabel: string;
  readonly policies: Record<BudgetPolicy, string>;
  /** Подстановка {policy}. */
  readonly policyNow: string;
  /** Подстановка {budget}, {spent}, {left}. */
  readonly policyBudget: string;
  readonly policySubmit: string;
  readonly policySubmitting: string;
  /** Подстановка {name}, {policy}. */
  readonly policyApplied: string;

  readonly plansTitle: string;
  readonly plansHint: string;
  readonly planColumns: {
    readonly name: string;
    readonly price: string;
    readonly budget: string;
    readonly credits: string;
    readonly maxProjects: string;
    readonly active: string;
  };
  readonly planPriceLabel: string;
  readonly planBudgetLabel: string;
  readonly planCreditsLabel: string;
  readonly planMaxProjectsLabel: string;
  readonly planActiveLabel: string;
  readonly planSave: string;
  readonly planSaving: string;
  readonly planApplied: string;
  readonly emptyPlans: string;

  readonly licensesTitle: string;
  readonly licensesHint: string;
  readonly licenseColumns: {
    readonly account: string;
    readonly plan: string;
    readonly periodEnd: string;
    readonly credits: string;
    readonly budget: string;
    readonly provider: string;
  };
  readonly emptyLicenses: string;
  readonly licenseIssueTitle: string;
  readonly licenseIssueHint: string;
  readonly licenseAccountLabel: string;
  readonly licensePlanLabel: string;
  readonly licensePeriodEndLabel: string;
  readonly licenseReferenceLabel: string;
  readonly licenseReferenceHint: string;
  readonly licenseIssueSubmit: string;
  readonly licenseIssueSubmitting: string;
  readonly licenseIssued: string;
  /**
   * 409 от `POST /api/admin/licenses`: номер ссылки уже выдан. Отдельная строка,
   * а не код из `errors`, — это не отказ разбора, а штатный «повтор найден».
   */
  readonly licenseDuplicate: string;
  readonly licenseMoveTitle: string;
  readonly licenseMoveHint: string;
  readonly licenseMoveIdLabel: string;
  readonly licenseMoveDateLabel: string;
  readonly licenseMoveSubmit: string;
  readonly licenseMoveSubmitting: string;
  readonly licenseMoved: string;

  /**
   * Транзакции биллинга: очередь невыведенных заявок (`pending`) и история
   * решённых. Подстановки: `created` — {name}, {kind}; `confirmed` — {name},
   * {credits}, {balance}; `rejectDone` — {name}; `errors.notPending` — {status}.
   */
  readonly transactions: {
    readonly title: string;
    readonly hint: string;
    readonly columns: {
      readonly when: string;
      readonly account: string;
      readonly kind: string;
      readonly credits: string;
      readonly plan: string;
      readonly amount: string;
      readonly periodEnd: string;
      readonly status: string;
      readonly source: string;
      readonly reason: string;
    };
    readonly empty: string;
    readonly statuses: Record<BillingTransactionStatus, string>;
    readonly kinds: Record<BillingTransactionKind, string>;
    readonly sources: Record<BillingTransactionSource, string>;
    readonly createTitle: string;
    readonly createHint: string;
    readonly accountLabel: string;
    readonly kindLabel: string;
    readonly creditsLabel: string;
    readonly creditsHint: string;
    readonly planLabel: string;
    readonly planHint: string;
    readonly periodEndLabel: string;
    readonly periodEndHint: string;
    readonly amountLabel: string;
    readonly amountHint: string;
    readonly reasonLabel: string;
    readonly reasonHint: string;
    readonly createSubmit: string;
    readonly createSubmitting: string;
    /** Подстановка {name}, {kind}. */
    readonly created: string;
    readonly decisionTitle: string;
    readonly decisionHint: string;
    readonly decisionIdLabel: string;
    readonly decisionReasonLabel: string;
    readonly decisionReasonHint: string;
    readonly confirm: string;
    readonly confirming: string;
    /** Подстановка {name}, {credits}, {balance}. */
    readonly confirmed: string;
    /** 200 с `result: 'duplicate'`: решение было принято раньше, денег не добавили. */
    readonly settled: string;
    readonly reject: string;
    readonly rejecting: string;
    /** Подстановка {name}. */
    readonly rejectDone: string;
    /**
     * Тексты для кодов, которых нет в общем `errors`: у транзакций поле ошибки
     * (`field`) и статус важны не меньше кода, а общий словарь выведен из
     * `AdminErrorCode` и не умеет в два параметра.
     */
    readonly errors: {
      readonly kind: string;
      readonly planId: string;
      readonly credits: string;
      readonly amountUsd: string;
      readonly periodEnd: string;
      readonly reason: string;
      readonly notFound: string;
      readonly accountGone: string;
      readonly planGone: string;
      /** Подстановка {status}. */
      readonly notPending: string;
    };
  };

  readonly refresh: string;
  readonly refreshing: string;
  readonly updatedLabel: string;

  readonly costTitle: string;
  readonly costHint: string;
  readonly callsTitle: string;
  readonly callsColumns: {
    readonly when: string;
    readonly account: string;
    readonly step: string;
    readonly model: string;
    readonly tokens: string;
    readonly cost: string;
    /** Сохранённая цена вызова для клиента (`client_cost_usd`). */
    readonly clientCost: string;
  };
  readonly emptyCalls: string;

  readonly txTitle: string;
  readonly txColumns: {
    readonly when: string;
    readonly account: string;
    readonly delta: string;
    readonly reason: string;
  };
  readonly emptyTx: string;

  /** Роль ниже admin: страница показывает 403, API — код `forbidden`. */
  readonly errors: Record<AdminErrorCode, string>;
}

const en: AdminCopy = {
  heading: 'Admin',
  lead: 'Accounts, credits and the real cost of generation. Everything here is written to the database.',
  backToApp: 'Back to the app',

  adminNav: {
    accounts: 'Accounts',
    plans: 'Plans',
  },

  totalsTitle: 'Across {accounts} accounts',
  totals: {
    accounts: 'Accounts',
    credits: 'Credits on hand',
    projects: 'Sites',
    articles: 'Articles',
    llmCalls: 'LLM calls',
    cost: 'Real cost',
    clientCost: 'Billed to clients',
    margin: 'Margin',
  },

  accountsTitle: 'Account',
  accountsHint:
    'Find the client by e-mail: the card, credits, budget policy, licenses and billing requests appear only for the selected account.',
  columns: {
    account: 'Account',
    credits: 'Credits',
    projects: 'Sites',
    articles: 'Articles',
    llmCalls: 'LLM calls',
    cost: 'Real',
    clientCost: 'Billed',
    margin: 'Margin',
  },
  emptyAccounts: 'No accounts yet.',

  accountPicker: {
    label: 'Account e-mail',
    placeholder: 'Part of the e-mail, for example abraksas',
    hint: 'A case-insensitive substring, up to 10 results. Pick one account — every form on the page works on it.',
    found: 'Found {count} accounts',
    nothing: 'No account matches this e-mail.',
    selected: 'Selected: {email}',
    clear: 'Clear',
  },

  accountCard: {
    title: 'Account card',
    empty: 'No account selected. Find it by e-mail above — until then the forms stay inactive.',
    emailLabel: 'E-mail',
    nameLabel: 'Name',
    idLabel: 'ID',
    policyLabel: 'Budget policy',
  },

  noAccountHint: 'Pick an account in the search above to make this form active.',

  creditsTitle: 'Issue or write off credits',
  creditsHint:
    'One operation: the balance changes and a row appears in the ledger at the same time. A negative balance is not allowed.',
  balanceNow: 'Balance now: {balance}',
  accountLabel: 'Account',
  deltaLabel: 'Credits (+ or −)',
  deltaHint: 'Positive issues credits, negative writes them off. Whole numbers only.',
  reasonLabel: 'Reason',
  reasonHint: 'Why the balance moved — this goes into the ledger.',
  reasons: {
    grant: 'Grant',
    spend: 'Spend',
    refund: 'Refund',
    adjust: 'Manual adjustment',
  },
  submit: 'Apply',
  submitting: 'Applying…',
  applied: '{name}: {delta} credits applied, balance {balance}.',

  policyTitle: 'Budget policy',
  policyHint:
    'What happens when the money budget of the period is spent: keep going on free models, or stop runs until the next period. The choice is saved per account.',
  policyAccountLabel: 'Account',
  policyAccountHint: 'The same account as the credits form; another one is picked in the search above.',
  policyLabel: 'When the budget runs out',
  policies: {
    free: 'Free models',
    pause: 'Pause runs',
  },
  policyNow: 'Saved policy: {policy}',
  policyBudget: 'Budget {budget} · spent {spent} · left {left}',
  policySubmit: 'Save policy',
  policySubmitting: 'Saving…',
  policyApplied: '{name}: budget policy is now “{policy}”.',

  plansTitle: 'Plans',
  plansHint:
    'The pricing grid. Changes affect future issuances only — already-paid periods are frozen in the subscription snapshots.',
  planColumns: {
    name: 'Name',
    price: 'Price (USD)',
    budget: 'Budget (USD)',
    credits: 'Credits / period',
    maxProjects: 'Max projects',
    active: 'Active',
  },
  planPriceLabel: 'Price (USD)',
  planBudgetLabel: 'Budget (USD)',
  planCreditsLabel: 'Credits per period',
  planMaxProjectsLabel: 'Max projects',
  planActiveLabel: 'Active',
  planSave: 'Save',
  planSaving: 'Saving…',
  planApplied: '{name}: plan updated.',
  emptyPlans: 'No plans yet.',

  licensesTitle: 'Licenses',
  licensesHint:
    'Subscriptions issued manually or via webhook. Each row carries the credit and budget snapshot from the moment of issuance.',
  licenseColumns: {
    account: 'Account',
    plan: 'Plan',
    periodEnd: 'Period end',
    credits: 'Credits',
    budget: 'Budget (USD)',
    provider: 'Provider',
  },
  emptyLicenses: 'No licenses yet.',
  licenseIssueTitle: 'Issue a license',
  licenseIssueHint:
    'Creates a subscription with provider "manual", credits the account, and leaves a billing row. A duplicate reference number returns 409 without crediting twice.',
  licenseAccountLabel: 'Account',
  licensePlanLabel: 'Plan',
  licensePeriodEndLabel: 'Period end, UTC',
  licenseReferenceLabel: 'Reference (payment no.)',
  licenseReferenceHint: 'Optional. Used to detect duplicates: the same number is not issued twice.',
  licenseIssueSubmit: 'Issue',
  licenseIssueSubmitting: 'Issuing…',
  licenseIssued: 'License issued: {name}, {credits} credits, balance {balance}.',
  licenseDuplicate:
    'That reference number has already been issued — credits were not added twice. Use another number.',
  licenseMoveTitle: 'Move period end',
  licenseMoveHint:
    'Changes only the date. Credits and budget are not touched — the period is already granted, no extra credits are issued for the extra days.',
  licenseMoveIdLabel: 'License ID',
  licenseMoveDateLabel: 'New period end, UTC',
  licenseMoveSubmit: 'Apply',
  licenseMoveSubmitting: 'Applying…',
  licenseMoved: 'License period moved.',

  transactions: {
    title: 'Billing transactions',
    hint:
      'Every request to move money or credits, with its fate. A pending request changes nothing until someone confirms it — confirmation is what credits the account and leaves the audit trail.',
    columns: {
      when: 'Created',
      account: 'Account',
      kind: 'Type',
      credits: 'Credits',
      plan: 'Plan',
      amount: 'Amount (USD)',
      periodEnd: 'Period end',
      status: 'Status',
      source: 'Source',
      reason: 'Reason',
    },
    empty: 'No transactions yet.',
    statuses: {
      pending: 'Pending',
      completed: 'Completed',
      rejected: 'Rejected',
      duplicate: 'Duplicate',
    },
    kinds: {
      credits: 'Credits',
      plan: 'License',
    },
    sources: {
      manual: 'Manual',
      webhook: 'Webhook',
    },
    createTitle: 'Create a pending request',
    createHint:
      'For a payment that was taken but never reached us, and for a test accrual. Nothing is credited yet — the request waits for a decision below.',
    accountLabel: 'Account',
    kindLabel: 'Type',
    creditsLabel: 'Credits (+ or −)',
    creditsHint: 'Required for a credit request; for a license, empty means “as many as the plan grants”.',
    planLabel: 'Plan',
    planHint: 'Required for a license request.',
    periodEndLabel: 'Period end, UTC',
    periodEndHint: 'License requests only. Empty means one month from the moment of confirmation.',
    amountLabel: 'Amount (USD)',
    amountHint: 'Optional. What was actually paid, for reconciliation.',
    reasonLabel: 'Reason',
    reasonHint: 'Up to 250 characters: how you will find this row later.',
    createSubmit: 'Create request',
    createSubmitting: 'Creating…',
    created: '{name}: a “{kind}” request is created and waits for a decision.',
    decisionTitle: 'Decide on a request',
    decisionHint:
      'Pick the row in the table above or in the list. Confirmation issues what the request promises and cannot be undone — writing credits back is a separate operation. Rejection keeps the money untouched and requires a reason.',
    decisionIdLabel: 'Request',
    decisionReasonLabel: 'Reason (needed to reject)',
    decisionReasonHint: 'The reason is stored with a rejection; confirmation does not keep it.',
    confirm: 'Confirm',
    confirming: 'Confirming…',
    confirmed: '{name}: {credits} credits issued, balance {balance}.',
    settled: 'That request was decided earlier — nothing was credited twice.',
    reject: 'Reject',
    rejecting: 'Rejecting…',
    rejectDone: '{name}: request rejected.',
    errors: {
      kind: 'Pick the request type: credits or license.',
      planId: 'Pick a plan — a license request needs one.',
      credits: 'Credits must be a non-zero whole number up to 100000; minus is allowed.',
      amountUsd: 'Amount must be a dollar figure no finer than a cent.',
      periodEnd: 'Period end must be a date and time (the form sends it in UTC).',
      reason: 'Reason must be text up to 250 characters.',
      notFound: 'That request is gone — reload the list.',
      accountGone: 'The account of the request is gone — there is nobody to credit.',
      planGone: 'The plan of the request left the pricing grid — confirm with a new request.',
      notPending: 'The request is already “{status}” — its decision has been made.',
    },
  },

  refresh: 'Reload',
  refreshing: 'Reloading…',
  updatedLabel: 'Data as of',

  costTitle: 'Cost of generation',
  costHint:
    'What language models really cost us against what we bill for them; the difference is our margin. The margin is fixed on every call, so history does not move when the markup changes.',
  callsTitle: 'Latest LLM calls',
  callsColumns: {
    when: 'When',
    account: 'Account',
    step: 'Step',
    model: 'Model',
    tokens: 'Tokens',
    cost: 'Real',
    clientCost: 'Billed',
  },
  emptyCalls: 'No LLM calls yet.',

  txTitle: 'Latest credit operations',
  txColumns: {
    when: 'When',
    account: 'Account',
    delta: 'Delta',
    reason: 'Reason',
  },
  emptyTx: 'No credit operations yet.',

  errors: {
    body: 'Malformed request body.',
    accountId: 'Pick the account to change.',
    delta: 'Delta must be a non-zero whole number up to 100000.',
    reason: 'Pick a reason for the operation.',
    unauthorized: 'Sign in first.',
    forbidden: 'Your role does not open the admin area.',
    notFound: 'No such account.',
    insufficient: 'The account does not have enough credits to write off.',
    network: 'Could not reach the server — try again.',
  },
};

const ru: AdminCopy = {
  heading: 'Администрирование',
  lead: 'Аккаунты, кредиты и реальная себестоимость генерации. Всё отсюда пишется в базу.',
  backToApp: 'Вернуться в приложение',

  adminNav: {
    accounts: 'Аккаунты',
    plans: 'Тарифы',
  },

  totalsTitle: 'По {accounts} аккаунтам',
  totals: {
    accounts: 'Аккаунты',
    credits: 'Кредитов на руках',
    projects: 'Сайты',
    articles: 'Статьи',
    llmCalls: 'Вызовы LLM',
    cost: 'Реально',
    clientCost: 'Клиенту',
    margin: 'Разница',
  },

  accountsTitle: 'Аккаунт',
  accountsHint:
    'Найдите клиента по почте: карточка, кредиты, политика бюджета, лицензии и заявки появятся только для выбранного аккаунта.',
  columns: {
    account: 'Аккаунт',
    credits: 'Кредиты',
    projects: 'Сайты',
    articles: 'Статьи',
    llmCalls: 'Вызовы LLM',
    cost: 'Реально',
    clientCost: 'Клиенту',
    margin: 'Разница',
  },
  emptyAccounts: 'Аккаунтов пока нет.',

  accountPicker: {
    label: 'Почта аккаунта',
    placeholder: 'Кусок почты, например abraksas',
    hint: 'Подстрока без учёта регистра, не больше 10 результатов. Выберите аккаунт — все формы на странице работают по нему.',
    found: 'Найдено аккаунтов: {count}',
    nothing: 'Под эту почту нет ни одного аккаунта.',
    selected: 'Выбран: {email}',
    clear: 'Сбросить',
  },

  accountCard: {
    title: 'Карточка аккаунта',
    empty: 'Аккаунт не выбран. Найдите его по почте выше — до этого формы неактивны.',
    emailLabel: 'Почта',
    nameLabel: 'Имя',
    idLabel: 'Идентификатор',
    policyLabel: 'Политика бюджета',
  },

  noAccountHint: 'Выберите аккаунт в поиске выше — остальное появится после выбора.',

  creditsTitle: 'Выдать или списать кредиты',
  creditsHint:
    'Одна операция: баланс меняется и строка появляется в журнале одновременно. Уйти в минус нельзя.',
  balanceNow: 'Баланс сейчас: {balance}',
  accountLabel: 'Аккаунт',
  deltaLabel: 'Кредиты (+ или −)',
  deltaHint: 'Плюс выдаёт кредиты, минус списывает. Только целые числа.',
  reasonLabel: 'Основание',
  reasonHint: 'Зачем сдвинули баланс — попадёт в журнал.',
  reasons: {
    grant: 'Выдача',
    spend: 'Списание',
    refund: 'Возврат',
    adjust: 'Ручная правка',
  },
  submit: 'Применить',
  submitting: 'Применяю…',
  applied: '{name}: {delta} кредитов, баланс {balance}.',

  policyTitle: 'Политика бюджета',
  policyHint:
    'Что делать, когда денежный бюджет периода исчерпан: писать статьи бесплатными моделями или остановить прогоны до нового периода. Выбор сохраняется на аккаунт.',
  policyAccountLabel: 'Аккаунт',
  policyAccountHint: 'Тот же аккаунт, что в форме кредитов; другой выбирается в поиске выше.',
  policyLabel: 'При исчерпании бюджета',
  policies: {
    free: 'Бесплатные модели',
    pause: 'Пауза прогонов',
  },
  policyNow: 'Сохранённая политика: {policy}',
  policyBudget: 'Бюджет {budget} · потрачено {spent} · осталось {left}',
  policySubmit: 'Сохранить политику',
  policySubmitting: 'Сохраняю…',
  policyApplied: '{name}: политика бюджета — «{policy}».',

  plansTitle: 'Тарифы',
  plansHint:
    'Сетка тарифов. Изменения влияют только на будущие выдачи — оплаченные периоды заморожены в снимках подписки.',
  planColumns: {
    name: 'Имя',
    price: 'Цена (USD)',
    budget: 'Бюджет (USD)',
    credits: 'Кредиты / период',
    maxProjects: 'Макс. проектов',
    active: 'Активен',
  },
  planPriceLabel: 'Цена (USD)',
  planBudgetLabel: 'Бюджет (USD)',
  planCreditsLabel: 'Кредиты за период',
  planMaxProjectsLabel: 'Максимум проектов',
  planActiveLabel: 'Активен',
  planSave: 'Сохранить',
  planSaving: 'Сохраняю…',
  planApplied: '{name}: тариф обновлён.',
  emptyPlans: 'Тарифов пока нет.',

  licensesTitle: 'Лицензии',
  licensesHint:
    'Подписки, выданные вручную или через вебхук. В каждой строке — снимок кредитов и бюджета на момент выдачи.',
  licenseColumns: {
    account: 'Аккаунт',
    plan: 'Тариф',
    periodEnd: 'Конец периода',
    credits: 'Кредиты',
    budget: 'Бюджет (USD)',
    provider: 'Поставщик',
  },
  emptyLicenses: 'Лицензий пока нет.',
  licenseIssueTitle: 'Выдать лицензию',
  licenseIssueHint:
    'Создаёт подписку с поставщиком «manual», зачисляет кредиты аккаунту и оставляет строку биллинга. Повторный номер ссылки возвращает 409 без повторного начисления.',
  licenseAccountLabel: 'Аккаунт',
  licensePlanLabel: 'Тариф',
  licensePeriodEndLabel: 'Конец периода, UTC',
  licenseReferenceLabel: 'Номер ссылки (платёжка)',
  licenseReferenceHint: 'Необязательно. Используется для проверки повторов: один номер не выдаётся дважды.',
  licenseIssueSubmit: 'Выдать',
  licenseIssueSubmitting: 'Выдаю…',
  licenseIssued: 'Лицензия выдана: {name}, {credits} кредитов, баланс {balance}.',
  licenseDuplicate:
    'Такой номер ссылки уже выдан — кредиты повторно не начислились. Возьмите другой номер.',
  licenseMoveTitle: 'Перенести конец периода',
  licenseMoveHint:
    'Меняет только дату. Кредиты и бюджет не трогаются — период уже выдан, за дополнительные дни кредиты не начисляются.',
  licenseMoveIdLabel: 'ID лицензии',
  licenseMoveDateLabel: 'Новый конец периода, UTC',
  licenseMoveSubmit: 'Применить',
  licenseMoveSubmitting: 'Применяю…',
  licenseMoved: 'Период лицензии перенесён.',

  transactions: {
    title: 'Транзакции биллинга',
    hint:
      'Все заявки на движение денег и кредитов и их судьба. Пока заявку не подтвердили, она ничего не меняет: кредиты выдаёт подтверждение, оно же оставляет след в аудите.',
    columns: {
      when: 'Создана',
      account: 'Аккаунт',
      kind: 'Вид',
      credits: 'Кредиты',
      plan: 'Тариф',
      amount: 'Сумма (USD)',
      periodEnd: 'Конец периода',
      status: 'Статус',
      source: 'Источник',
      reason: 'Причина',
    },
    empty: 'Транзакций пока нет.',
    statuses: {
      pending: 'Ожидает',
      completed: 'Выполнена',
      rejected: 'Отклонена',
      duplicate: 'Повтор',
    },
    kinds: {
      credits: 'Кредиты',
      plan: 'Лицензия',
    },
    sources: {
      manual: 'Вручную',
      webhook: 'Вебхук',
    },
    createTitle: 'Создать заявку',
    createHint:
      'Для «зависшего» платежа (деньги взяли, вебхук не пришёл) и для тестового начисления. Кредиты ещё не выданы — заявка ждёт решения ниже.',
    accountLabel: 'Аккаунт',
    kindLabel: 'Вид',
    creditsLabel: 'Кредиты (+ или −)',
    creditsHint:
      'Для заявки на кредиты обязательно; для лицензии пусто — столько, сколько даёт тариф.',
    planLabel: 'Тариф',
    planHint: 'Обязателен для заявки на лицензию.',
    periodEndLabel: 'Конец периода, UTC',
    periodEndHint: 'Только для лицензии. Пусто — месяц от момента подтверждения.',
    amountLabel: 'Сумма (USD)',
    amountHint: 'Необязательно. Сколько заплатили на самом деле — для сверки.',
    reasonLabel: 'Причина',
    reasonHint: 'До 250 символов: так вы найдёте эту строку потом.',
    createSubmit: 'Создать заявку',
    createSubmitting: 'Создаю…',
    created: '{name}: заявка «{kind}» создана и ждёт решения.',
    decisionTitle: 'Решение по заявке',
    decisionHint:
      'Выберите строку в таблице выше или в списке. Подтверждение выдаёт заявленное и не отменяется: возврат кредитов — отдельная операция. Отказ денег не трогает и требует причины.',
    decisionIdLabel: 'Заявка',
    decisionReasonLabel: 'Причина (нужна для отказа)',
    decisionReasonHint: 'Причина сохраняется у отказа; подтверждение её не хранит.',
    confirm: 'Подтвердить',
    confirming: 'Подтверждаю…',
    confirmed: '{name}: выдано {credits} кредитов, баланс {balance}.',
    settled: 'По этой заявке решение приняли раньше — повторно кредиты не начислились.',
    reject: 'Отклонить',
    rejecting: 'Отклоняю…',
    rejectDone: '{name}: заявка отклонена.',
    errors: {
      kind: 'Выберите вид заявки: кредиты или лицензия.',
      planId: 'Выберите тариф — заявке на лицензию он нужен.',
      credits: 'Кредиты — ненулевое целое число до 100000, минус разрешён.',
      amountUsd: 'Сумма — число долларов не тоньше цента.',
      periodEnd: 'Конец периода — дата и время (форма отдаёт их в UTC).',
      reason: 'Причина — текст до 250 символов.',
      notFound: 'Такой заявки больше нет — обновите список.',
      accountGone: 'Аккаунт из заявки пропал — зачислять кредиты некому.',
      planGone: 'Тариф из заявки исчез из сетки — оформите новой заявкой.',
      notPending: 'Заявка уже в статусе «{status}» — решение по ней принято.',
    },
  },

  refresh: 'Обновить',
  refreshing: 'Обновляю…',
  updatedLabel: 'Данные на',

  costTitle: 'Себестоимость генерации',
  costHint:
    'Сколько языковые модели стоят на самом деле и сколько мы выставляем клиенту; разница — наш заработок. Наценка фиксируется на каждом вызове, поэтому история не переписывается при её смене.',
  callsTitle: 'Последние вызовы LLM',
  callsColumns: {
    when: 'Когда',
    account: 'Аккаунт',
    step: 'Шаг',
    model: 'Модель',
    tokens: 'Токены',
    cost: 'Реально',
    clientCost: 'Клиенту',
  },
  emptyCalls: 'Вызовов LLM пока нет.',

  txTitle: 'Последние операции с кредитами',
  txColumns: {
    when: 'Когда',
    account: 'Аккаунт',
    delta: 'Сдвиг',
    reason: 'Основание',
  },
  emptyTx: 'Операций с кредитами пока нет.',

  errors: {
    body: 'Непонятное тело запроса.',
    accountId: 'Выберите аккаунт, которому меняем баланс.',
    delta: 'Сдвиг — ненулевое целое число до 100000.',
    reason: 'Выберите основание операции.',
    unauthorized: 'Сначала войдите.',
    forbidden: 'Ваша роль не открывает зону администратора.',
    notFound: 'Такого аккаунта нет.',
    insufficient: 'На аккаунте не хватает кредитов для списания.',
    network: 'Сервер не ответил — повторите попытку.',
  },
};

export function getAdminCopy(locale: 'en' | 'ru'): AdminCopy {
  return locale === 'ru' ? ru : en;
}

/** Текст отказа API по машинному коду; неизвестный код — общий текст `body`. */
export function adminErrorText(copy: AdminCopy, code: string): string {
  const known = copy.errors[code as AdminErrorCode];
  return known ?? copy.errors.body;
}

/**
 * Поля, о которых транзакционные роуты пишут в `field`. У транзакций имена полей
 * совпадают с ключами `transactions.errors`, поэтому таблица простая.
 */
const TX_FIELD_ERRORS: Record<string, keyof AdminCopy['transactions']['errors']> = {
  kind: 'kind',
  planId: 'planId',
  credits: 'credits',
  amountUsd: 'amountUsd',
  periodEnd: 'periodEnd',
  reason: 'reason',
};

/** Статус по-человечески; незнакомое значение (миграция опередила код) — как есть. */
function transactionStatusLabel(copy: AdminCopy, raw: string | undefined): string {
  if (raw === undefined) {
    return '';
  }
  const labels: Readonly<Record<string, string | undefined>> = copy.transactions.statuses;
  return labels[raw] ?? raw;
}

/**
 * Человекочитаемый отказ по транзакции: `{error, field}` из тела ответа и,
 * для 409, статус строки.
 *
 * Общего `adminErrorText` тут не хватает: у транзакций половина смысла в поле
 * (сломанный `planId` — не то же самое, что сломанная `amountUsd`) и в статусе
 * («выполнено» ≠ «отклонено»). Если этого не разобрать, оператор на любой
 * отказ получает «непонятное тело запроса» и не понимает, что чинить.
 *
 * Порядок — от самого конкретного к общему: 409 со статусом → 404 с полем →
 * поле 400 → общий словарь кодов.
 */
export function transactionErrorText(
  copy: AdminCopy,
  code: string,
  field?: string,
  status?: string,
): string {
  const tx = copy.transactions;

  if (code === 'notPending') {
    return fill(tx.errors.notPending, { status: transactionStatusLabel(copy, status) });
  }

  if (code === 'notFound') {
    if (field === 'accountId') {
      return tx.errors.accountGone;
    }
    if (field === 'planId') {
      return tx.errors.planGone;
    }
    return tx.errors.notFound;
  }

  // `accountId` значит разное: у создания — «uuid не прислали», у подтверждения —
  // «аккаунт из заявки пропал». В интерфейсе uuid берётся из списка аккаунтов,
  // значит до роута он доживает только если аккаунт успели удалить.
  if (code === 'accountId') {
    return tx.errors.accountGone;
  }

  // Отказ без причины приходит кодом `reason` и без поля: смысл тот же.
  if (code === 'reason') {
    return tx.errors.reason;
  }

  const fieldKey = field === undefined ? undefined : TX_FIELD_ERRORS[field];
  if (fieldKey !== undefined) {
    return tx.errors[fieldKey];
  }

  return adminErrorText(copy, code);
}


/** Подстановка `{ключ}` в строку словаря: `fill('Баланс {balance}', {balance: 5})`. */
export function fill(template: string, values: Record<string, string | number>): string {
  let out = template;
  for (const [key, value] of Object.entries(values)) {
    out = out.split(`{${key}}`).join(String(value));
  }
  return out;
}
