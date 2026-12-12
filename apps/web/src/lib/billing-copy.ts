/**
 * Тексты страницы `/app/billing` (en/ru).
 *
 * Отдельный словарь, а не общий i18n: страница не тянет общий словарь, и
 * параллельная работа над ним не конфликтует (так же устроены `webhook-copy`
 * и `credential-copy`).
 *
 * Отдельная честность: при пустом `STRIPE_SECRET_KEY` мы не прячем кнопку и не
 * делаем вид, что оплата работает, — показываем `notConfiguredTitle` с именем
 * переменной, которую нужно задать.
 */

import type { BudgetPolicy } from '@seoart/shared';

export interface BillingCopy {
  readonly heading: string;
  readonly lead: string;

  /** Баланс и подписка. */
  readonly balanceLabel: string;
  readonly subscriptionHeading: string;
  readonly noSubscription: string;
  readonly subscriptionPlanLabel: string;
  readonly subscriptionStatusLabel: string;
  readonly subscriptionPeriodEndLabel: string;
  readonly subscriptionSnapshotLabel: string;
  readonly statuses: {
    readonly active: string;
    readonly past_due: string;
    readonly canceled: string;
    readonly incomplete: string;
  };

  /**
   * Бюджет тарифа: денежный потолок периода и что происходит, когда он
   * кончается (`accounts.budget_policy`).
   */
  readonly budgetHeading: string;
  readonly budgetHint: string;
  readonly budgetPlanLabel: string;
  readonly budgetLimitLabel: string;
  readonly budgetSpentLabel: string;
  readonly budgetRemainingLabel: string;
  readonly budgetPeriodLabel: string;
  /** Подстановка {days}: подписки нет, считаем скользящий месяц. */
  readonly budgetPeriodRolling: string;
  readonly budgetModeLabel: string;
  readonly budgetPolicies: Record<BudgetPolicy, string>;
  /** Потолок не задан: у тарифа нет денежного бюджета. */
  readonly budgetNoLimit: string;
  readonly budgetNoLimitHint: string;
  /** Бейдж «лимит пройден» рядом с остатком. */
  readonly budgetExhausted: string;

  /** Тарифы. */
  readonly plansHeading: string;
  readonly chooseCta: string;
  readonly currentPlanBadge: string;
  readonly freeBadge: string;
  readonly processingCta: string;
  readonly perMonth: string;
  readonly creditsUnit: string;
  readonly projectsUnit: string;
  readonly priceUnknown: string;

  /** Оплата не настроена. */
  readonly notConfiguredTitle: string;
  readonly notConfiguredText: string;

  /** Возврат из платёжной формы. */
  readonly paidTitle: string;
  readonly paidText: string;
  readonly cancelledTitle: string;
  readonly cancelledText: string;
  readonly refreshCta: string;

  /** История кредитов. */
  readonly historyHeading: string;
  readonly historyEmpty: string;
  readonly historyReasons: {
    readonly grant: string;
    readonly spend: string;
    readonly refund: string;
    readonly adjust: string;
  };

  /** Ошибки: код из ответа API → текст под кнопкой. */
  readonly errors: {
    readonly invalidBody: string;
    readonly planNotFound: string;
    readonly planNotSellable: string;
    readonly billingNotConfigured: string;
    readonly billingProviderError: string;
    readonly unauthorized: string;
    readonly network: string;
    readonly fallback: string;
  };
}

const en: BillingCopy = {
  heading: 'Billing',
  lead: 'Pick a plan, top up your article credits and watch the ledger. Prices and credit allowances come from the database, not from a release.',

  balanceLabel: 'Credits available',
  subscriptionHeading: 'Subscription',
  noSubscription: 'No subscription yet. The free plan gives you one article a month.',
  subscriptionPlanLabel: 'Plan',
  subscriptionStatusLabel: 'Status',
  subscriptionPeriodEndLabel: 'Current period ends',
  subscriptionSnapshotLabel: 'Credits granted this period',
  statuses: {
    active: 'Active',
    past_due: 'Payment overdue',
    canceled: 'Canceled',
    incomplete: 'Incomplete',
  },

  budgetHeading: 'Plan budget',
  budgetHint:
    'A money cap for the period: what the language models cost you at the billed price. Until it runs out we use the usual models; after that the account switches to free models, or pauses if the strict mode is set.',
  budgetPlanLabel: 'Plan',
  budgetLimitLabel: 'Budget for the period',
  budgetSpentLabel: 'Spent',
  budgetRemainingLabel: 'Left',
  budgetPeriodLabel: 'Period ends',
  budgetPeriodRolling: 'Rolling window: the last {days} days',
  budgetModeLabel: 'When the budget runs out',
  budgetPolicies: {
    free: 'Free models',
    pause: 'Pause generation',
  },
  budgetNoLimit: 'No money cap',
  budgetNoLimitHint:
    'This plan has no money budget: the limit appears with a paid plan or when an administrator sets one.',
  budgetExhausted: 'Budget spent',

  plansHeading: 'Plans',
  chooseCta: 'Subscribe',
  currentPlanBadge: 'Current plan',
  freeBadge: 'Free',
  processingCta: 'Opening checkout…',
  perMonth: '/month',
  creditsUnit: 'credits',
  projectsUnit: 'sites',
  priceUnknown: 'Price unavailable',

  notConfiguredTitle: 'Payments are not configured in this environment',
  notConfiguredText:
    'Checkout is disabled until the server gets STRIPE_SECRET_KEY, and the webhook needs STRIPE_WEBHOOK_SECRET. The billing page, the API routes and the credit ledger still work — an administrator can grant credits by hand.',

  paidTitle: 'Payment accepted',
  paidText:
    'Credits land on your balance as soon as the payment provider posts its webhook. If the balance has not moved yet, refresh the page.',
  cancelledTitle: 'Payment canceled',
  cancelledText: 'Nothing was charged, and your balance did not change.',
  refreshCta: 'Refresh',

  historyHeading: 'Recent credit movements',
  historyEmpty: 'No credit movements yet.',
  historyReasons: {
    grant: 'Granted',
    spend: 'Spent',
    refund: 'Refunded',
    adjust: 'Adjusted',
  },

  errors: {
    invalidBody: 'The request was malformed. Try again.',
    planNotFound: 'This plan is not in the current price list.',
    planNotSellable: 'This plan is not purchased online.',
    billingNotConfigured:
      'Payments are not configured here: set STRIPE_SECRET_KEY on the server and try again.',
    billingProviderError: 'The payment provider refused to open checkout. Try again later.',
    unauthorized: 'Sign in again.',
    network: 'No answer from the server. Check the connection and try again.',
    fallback: 'Something went wrong. Try again.',
  },
};

const ru: BillingCopy = {
  heading: 'Оплата',
  lead: 'Выберите тариф, пополняйте кредиты на статьи и следите за журналом. Цены и число кредитов берутся из базы, а не из релиза.',

  balanceLabel: 'Доступно кредитов',
  subscriptionHeading: 'Подписка',
  noSubscription: 'Подписки пока нет. Бесплатный тариф — одна статья в месяц.',
  subscriptionPlanLabel: 'Тариф',
  subscriptionStatusLabel: 'Состояние',
  subscriptionPeriodEndLabel: 'Текущий период до',
  subscriptionSnapshotLabel: 'Кредитов выдано за период',
  statuses: {
    active: 'Активна',
    past_due: 'Платёж просрочен',
    canceled: 'Отменена',
    incomplete: 'Не завершена',
  },

  budgetHeading: 'Бюджет тарифа',
  budgetHint:
    'Денежный потолок на период: сколько языковые модели «стоят» вам по выставленной цене. Пока он не кончился — обычные модели; кончится — бесплатные, а если включён жёсткий режим, генерация встанет до нового периода.',
  budgetPlanLabel: 'Тариф',
  budgetLimitLabel: 'Бюджет на период',
  budgetSpentLabel: 'Потрачено',
  budgetRemainingLabel: 'Осталось',
  budgetPeriodLabel: 'Период до',
  budgetPeriodRolling: 'Скользящий отсчёт: последние {days} дней',
  budgetModeLabel: 'При исчерпании бюджета',
  budgetPolicies: {
    free: 'Бесплатные модели',
    pause: 'Пауза генерации',
  },
  budgetNoLimit: 'Денежного потолка нет',
  budgetNoLimitHint:
    'У этого тарифа бюджет не задан: потолок появится с платным тарифом или когда его выставит администратор.',
  budgetExhausted: 'Бюджет исчерпан',

  plansHeading: 'Тарифы',
  chooseCta: 'Подписаться',
  currentPlanBadge: 'Текущий тариф',
  freeBadge: 'Бесплатно',
  processingCta: 'Открываем оплату…',
  perMonth: '/месяц',
  creditsUnit: 'кредитов',
  projectsUnit: 'сайта',
  priceUnknown: 'Цена не задана',

  notConfiguredTitle: 'Оплата в этом окружении не настроена',
  notConfiguredText:
    'Checkout включится, когда сервер получит STRIPE_SECRET_KEY, а webhook — STRIPE_WEBHOOK_SECRET. Страница, API и журнал кредитов работают уже сейчас: кредиты может выдать администратор.',

  paidTitle: 'Оплата принята',
  paidText:
    'Кредиты появятся на балансе, как только платёжный провайдер пришлёт webhook. Если баланс ещё не изменился — обновите страницу.',
  cancelledTitle: 'Оплата отменена',
  cancelledText: 'Ничего не списано, баланс не изменился.',
  refreshCta: 'Обновить',

  historyHeading: 'Последние движения кредитов',
  historyEmpty: 'Движений кредитов пока нет.',
  historyReasons: {
    grant: 'Начислено',
    spend: 'Списано',
    refund: 'Возврат',
    adjust: 'Корректировка',
  },

  errors: {
    invalidBody: 'Запрос собран неверно. Попробуйте ещё раз.',
    planNotFound: 'Такого тарифа нет в текущей сетке.',
    planNotSellable: 'Этот тариф не покупают онлайн.',
    billingNotConfigured:
      'Оплата здесь не настроена: задайте STRIPE_SECRET_KEY на сервере и попробуйте снова.',
    billingProviderError: 'Платёжный провайдер не открыл форму оплаты. Попробуйте позже.',
    unauthorized: 'Войдите снова.',
    network: 'Сервер не ответил. Проверьте соединение и попробуйте снова.',
    fallback: 'Что-то пошло не так. Попробуйте ещё раз.',
  },
};

export function getBillingCopy(locale: 'en' | 'ru'): BillingCopy {
  return locale === 'ru' ? ru : en;
}

/**
 * Код отказа `/api/billing/checkout` → текст под кнопкой.
 *
 * Сопоставление — по замкнутому списку кодов роута (`CHECKOUT_HTTP`);
 * незнакомый код даёт общее сообщение, а не вывод наружу: тексты провайдера
 * и стеки пользователю не показывают.
 */
export function checkoutErrorText(code: string, copy: BillingCopy): string {
  switch (code) {
    case 'invalid_body':
    case 'plan_id':
      return copy.errors.invalidBody;
    case 'plan_not_found':
      return copy.errors.planNotFound;
    case 'plan_not_sellable':
      return copy.errors.planNotSellable;
    case 'billing_not_configured':
      return copy.errors.billingNotConfigured;
    case 'billing_provider_error':
      return copy.errors.billingProviderError;
    case 'unauthorized':
      return copy.errors.unauthorized;
    default:
      return copy.errors.fallback;
  }
}
