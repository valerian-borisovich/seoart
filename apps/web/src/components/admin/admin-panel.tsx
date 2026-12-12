'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  BUDGET_POLICIES,
  DEFAULT_BUDGET_POLICY,
  type BudgetPolicy,
} from '@seoart/shared';

import type {
  AdminOverview,
  BillingTxView,
  CreditReasonKey,
  LicenseView,
  PlanAdminView,
} from '@/lib/admin-data';
import {
  CREDIT_REASONS,
  formatCost,
  formatDelta,
  formatMoment,
  isUuid,
} from '@/lib/admin-data';
import { adminErrorText, fill, type AdminCopy } from '@/lib/admin-copy';

import { AccountCard } from './account-card';
import { AccountSearch } from './account-search';
import { LicensesSection } from './licenses-section';
import { CreditTxTable, LlmCallsTable } from './recent-flows';
import { TransactionsSection } from './transactions-section';

interface Props {
  readonly initial: AdminOverview;
  readonly copy: AdminCopy;
  /** Момент, когда сервер собрал первоначальный свод (ISO). */
  readonly generatedAt: string;
}

/** Тело успешного отказа API: `{ error: 'код' }`. */
interface ApiError {
  readonly error?: string;
}

/**
 * Операторская панель: сводка, поиск аккаунта по почте с его карточкой, форма
 * выдачи кредитов, переключатель политики бюджета, лицензии, заявки и два
 * журнала. Тарифы живут на отдельной странице `/admin/plans`.
 *
 * Пока аккаунт не найден, страница пустая: сверху итоги по всем аккаунтам и
 * поле поиска, больше ничего. Так оператор не примет чужие лицензии и заявки за
 * свои, а случайное нажатие не тронет первый попавший счёт.
 *
 * Аккаунт на странице один — его выбирают поиском, и все формы и списки
 * работают по нему: `accounts.name` это домен, три `gmail.com` им не различить,
 * а почта различает. Показывать два сотня аккаунтов таблицей незачем.
 *
 * Данные приходят с сервера (страница рендерит их сразу), а после успешной
 * операции и по кнопке «Обновить» перечитываются с `/api/admin/overview` —
 * так карточка показывает реальное сальдо и сохранённую политику, а не то, что
 * мы сами посчитали.
 */
export function AdminPanel({ initial, copy, generatedAt }: Props) {
  const [overview, setOverview] = useState<AdminOverview>(initial);
  const [updatedAt, setUpdatedAt] = useState(generatedAt);
  /**
   * Выбранный аккаунт: сначала его нет намеренно — форма кредитов не должна
   * случайно обновить первый попавший счёт, пока человек его не выбрал.
   */
  const [accountId, setAccountId] = useState('');
  const [delta, setDelta] = useState('10');
  const [reason, setReason] = useState<CreditReasonKey>('grant');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * Политика в форме политики: `null` — «как в базе», то есть показываем
   * сохранённую политику выбранного аккаунта. Держим отдельно от `overview`,
   * чтобы выбор человека не смешивался с прочитанным из базы.
   */
  const [policyDraft, setPolicyDraft] = useState<BudgetPolicy | null>(null);
  const [policySaving, setPolicySaving] = useState(false);
  /**
   * Тарифы, лицензии и транзакции: страница отдаёт только сводку, эти три списка
   * приходят с `GET /api/admin/plans`, `/api/admin/licenses` и
   * `/api/admin/transactions` после гидратации.
   */
  const [plans, setPlans] = useState<PlanAdminView[]>([]);
  const [licenses, setLicenses] = useState<LicenseView[]>([]);
  const [transactions, setTransactions] = useState<BillingTxView[]>([]);

  /** Тарифы: перечитать список (он нужен и форме лицензии). */
  const reloadPlans = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch('/api/admin/plans', { cache: 'no-store' });
      if (!response.ok) {
        const body: ApiError = await response.json().catch(() => ({}));
        setError(adminErrorText(copy, body.error ?? 'network'));
        return;
      }
      const data = (await response.json()) as { plans?: PlanAdminView[] };
      setPlans(data.plans ?? []);
    } catch {
      setError(copy.errors.network);
    }
  }, [copy]);

  /** Лицензии: перечитать список после выдачи или переноса даты. */
  const reloadLicenses = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch('/api/admin/licenses', { cache: 'no-store' });
      if (!response.ok) {
        const body: ApiError = await response.json().catch(() => ({}));
        setError(adminErrorText(copy, body.error ?? 'network'));
        return;
      }
      const data = (await response.json()) as { licenses?: LicenseView[] };
      setLicenses(data.licenses ?? []);
    } catch {
      setError(copy.errors.network);
    }
  }, [copy]);

  /**
   * Транзакции: перечитать очередь и историю после создания заявки,
   * подтверждения или отказа.
   *
   * Отдельный список, а не часть сводки: у сводки своя роль (аккаунты и
   * журналы), а заявки живут своей страницей данных и перечитываются вместе с
   * балансами — иначе «выдано +10» и число в карточке аккаунта могут расходиться.
   */
  const reloadTransactions = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch('/api/admin/transactions', { cache: 'no-store' });
      if (!response.ok) {
        const body: ApiError = await response.json().catch(() => ({}));
        setError(adminErrorText(copy, body.error ?? 'network'));
        return;
      }
      const data = (await response.json()) as { transactions?: BillingTxView[] };
      setTransactions(data.transactions ?? []);
    } catch {
      setError(copy.errors.network);
    }
  }, [copy]);

  useEffect(() => {
    void reloadPlans();
    void reloadLicenses();
    void reloadTransactions();
  }, [reloadPlans, reloadLicenses, reloadTransactions]);

  const reload = useCallback(async (): Promise<void> => {
    setRefreshing(true);
    try {
      const response = await fetch('/api/admin/overview', { cache: 'no-store' });
      if (!response.ok) {
        const body: ApiError = await response.json().catch(() => ({}));
        setError(adminErrorText(copy, body.error ?? 'network'));
        return;
      }
      const data = (await response.json()) as AdminOverview;
      setOverview(data);
      setUpdatedAt(new Date().toISOString());
      // Аккаунт могли удалить между загрузками: снимаем выбор, иначе форма
      // отправит uuid, которого больше нет. Другой вместо него не подставляем:
      // выбрать аккаунт — решение оператора, а не наш догадливый дефолт.
      if (!data.accounts.some((account) => account.id === accountId)) {
        setAccountId('');
        setPolicyDraft(null);
      }
      // Тарифы, лицензии и заявки обновляются тем же нажатием «Обновить»: после
      // выдачи лицензии или подтверждения заявки список подписок, очередь заявок
      // и сальдо аккаунта должны сойтись вместе.
      await Promise.all([reloadPlans(), reloadLicenses(), reloadTransactions()]);
    } catch {
      setError(copy.errors.network);
    } finally {
      setRefreshing(false);
    }
  }, [accountId, copy, reloadLicenses, reloadPlans, reloadTransactions]);

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/admin/credits', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId, delta: delta.trim(), reason }),
      });
      const body: ApiError & { balance?: number } = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(adminErrorText(copy, body.error ?? 'body'));
        return;
      }
      setNotice(
        fill(copy.applied, {
          name: overview.accounts.find((account) => account.id === accountId)?.email ?? accountId,
          delta: formatDelta(Number(delta.trim()) || 0),
          balance: body.balance ?? 0,
        }),
      );
      await reload();
    } catch {
      setError(copy.errors.network);
    } finally {
      setBusy(false);
    }
  };

  const selected = overview.accounts.find((account) => account.id === accountId);
  const hasAccount = selected !== undefined;
  const canSubmit = isUuid(accountId) && delta.trim() !== '' && !busy;
  const totals = overview.totals;

  /** Показанное политике: выбранное человеком, иначе сохранённая в базе. */
  const policyValue: BudgetPolicy = policyDraft ?? selected?.budgetPolicy ?? DEFAULT_BUDGET_POLICY;
  const canSavePolicy = isUuid(accountId) && !policySaving;

  /**
   * Сменой аккаунта снимаем несохранённый выбор политики: он про другой счёт.
   * Заодно гасим плашки: «выдано 5 кредитов» относится к прежнему аккаунту и на
   * пустой странице читалось бы как отчёт о несуществующем выборе.
   */
  const selectAccount = (value: string): void => {
    setAccountId(value);
    setPolicyDraft(null);
    setError(null);
    setNotice(null);
  };

  /**
   * Списки показывают только выбранный аккаунт: без выбора не показывают ничего,
   * иначе оператор принял бы чужие лицензии и заявки за свои.
   */
  const visibleLicenses = useMemo(
    () =>
      hasAccount ? licenses.filter((license) => license.accountId === accountId) : [],
    [accountId, hasAccount, licenses],
  );
  const visibleTransactions = useMemo(
    () =>
      hasAccount
        ? transactions.filter((transaction) => transaction.accountId === accountId)
        : [],
    [accountId, hasAccount, transactions],
  );
  const visibleCalls = useMemo(
    () => (hasAccount ? overview.llmCalls.filter((call) => call.accountId === accountId) : []),
    [accountId, hasAccount, overview.llmCalls],
  );
  const visibleCreditTransactions = useMemo(
    () =>
      hasAccount
        ? overview.creditTransactions.filter((row) => row.accountId === accountId)
        : [],
    [accountId, hasAccount, overview.creditTransactions],
  );

  /**
   * Смена политики бюджета аккаунта.
   *
   * После 200 делаем `reload()`: сводка и сама форма показывают политику и
   * бюджет из базы, а не то, что мы решили отправить. Так сохранение видно по
   * данным — если роут не записал строку, поле вернётся к старому значению.
   */
  const handlePolicySubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!isUuid(accountId)) {
      setError(copy.errors.accountId);
      return;
    }

    const policy = policyValue;
    setPolicySaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/admin/budget-policy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId, policy }),
      });
      const body: ApiError & { policy?: string } = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(adminErrorText(copy, body.error ?? 'network'));
        return;
      }
      setNotice(
        fill(copy.policyApplied, {
          name: overview.accounts.find((account) => account.id === accountId)?.email ?? accountId,
          policy: copy.policies[policy],
        }),
      );
      setPolicyDraft(null);
      await reload();
    } catch {
      setError(copy.errors.network);
    } finally {
      setPolicySaving(false);
    }
  };

  /** Поле «аккаунт»: формы работают с выбранным аккаунтом, выбор — в поиске. */
  const accountFieldClass =
    'mt-1 block w-full rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-neutral-900';
  const accountLine = `${selected?.email ?? ''} · ${selected?.credits ?? 0}`;
  /** Поля форм активны, пока идут операции по аккаунту. */
  const formDisabled = busy || policySaving;

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold text-neutral-800">
            {fill(copy.totalsTitle, { accounts: totals.accounts })}
          </h2>
          <div className="flex items-center gap-3">
            <span className="text-xs text-neutral-400">
              {copy.updatedLabel} {formatMoment(updatedAt)}
            </span>
            <button
              type="button"
              onClick={() => void reload()}
              disabled={refreshing}
              className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
            >
              {refreshing ? copy.refreshing : copy.refresh}
            </button>
          </div>
        </div>

        <dl className="grid gap-6 rounded-xl border border-neutral-200 bg-white p-6 sm:grid-cols-3 lg:grid-cols-4">
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.credits}</dt>
            <dd className="text-xl font-semibold text-neutral-900">{totals.credits}</dd>
          </div>
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.projects}</dt>
            <dd className="text-xl font-semibold text-neutral-900">{totals.projects}</dd>
          </div>
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.articles}</dt>
            <dd className="text-xl font-semibold text-neutral-900">{totals.articles}</dd>
          </div>
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.llmCalls}</dt>
            <dd className="text-xl font-semibold text-neutral-900">{totals.llmCalls}</dd>
          </div>
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.cost}</dt>
            <dd className="text-xl font-semibold tabular-nums text-neutral-900">
              {formatCost(totals.costUsd)}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.clientCost}</dt>
            <dd className="text-xl font-semibold tabular-nums text-neutral-900">
              {formatCost(totals.clientCostUsd)}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.margin}</dt>
            <dd className="text-xl font-semibold tabular-nums text-emerald-700">
              {formatCost(totals.marginUsd)}
            </dd>
          </div>
          <div className="space-y-1">
            <dt className="text-sm text-neutral-500">{copy.totals.accounts}</dt>
            <dd className="text-xl font-semibold text-neutral-900">{totals.accounts}</dd>
          </div>
        </dl>
      </section>

      <section className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-neutral-800">{copy.accountsTitle}</h2>
          <p className="max-w-2xl text-sm text-neutral-600">{copy.accountsHint}</p>
        </div>
        <AccountSearch
          accounts={overview.accounts}
          selectedId={accountId}
          onSelect={selectAccount}
          copy={copy}
        />
        {hasAccount ? null : (
          <p className="text-sm text-neutral-500">{copy.noAccountHint}</p>
        )}
      </section>

      {error !== null ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          {error}
        </div>
      ) : null}

      {notice !== null ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800"
        >
          {notice}
        </div>
      ) : null}

      {hasAccount ? (
        <>
          <AccountCard account={selected} copy={copy} />

          <section className="space-y-3">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-neutral-800">{copy.creditsTitle}</h2>
              <p className="max-w-2xl text-sm text-neutral-600">{copy.creditsHint}</p>
            </div>

            <form
              onSubmit={(event) => void handleSubmit(event)}
              className="grid gap-4 rounded-xl border border-neutral-200 bg-white p-6 sm:grid-cols-3"
            >
              <div className="space-y-1 text-sm sm:col-span-2">
                <span className="font-medium text-neutral-800">{copy.accountLabel}</span>
                <p className={accountFieldClass}>{accountLine}</p>
                <span className="block text-xs text-neutral-400">
                  {fill(copy.balanceNow, { balance: selected?.credits ?? 0 })}
                </span>
              </div>

              <label className="space-y-1 text-sm">
                <span className="font-medium text-neutral-800">{copy.deltaLabel}</span>
                <input
                  type="number"
                  step={1}
                  value={delta}
                  onChange={(event) => setDelta(event.target.value)}
                  disabled={formDisabled}
                  className="mt-1 block w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-neutral-900 disabled:opacity-50"
                />
                <span className="block text-xs text-neutral-400">{copy.deltaHint}</span>
              </label>

              <label className="space-y-1 text-sm">
                <span className="font-medium text-neutral-800">{copy.reasonLabel}</span>
                <select
                  value={reason}
                  onChange={(event) => setReason(event.target.value as CreditReasonKey)}
                  disabled={formDisabled}
                  className="mt-1 block w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-neutral-900 disabled:opacity-50"
                >
                  {CREDIT_REASONS.map((value) => (
                    <option key={value} value={value}>
                      {copy.reasons[value]}
                    </option>
                  ))}
                </select>
                <span className="block text-xs text-neutral-400">{copy.reasonHint}</span>
              </label>

              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
                >
                  {busy ? copy.submitting : copy.submit}
                </button>
              </div>
            </form>
          </section>

          <section className="space-y-3">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-neutral-800">{copy.policyTitle}</h2>
              <p className="max-w-2xl text-sm text-neutral-600">{copy.policyHint}</p>
            </div>

            <form
              onSubmit={(event) => void handlePolicySubmit(event)}
              className="grid gap-4 rounded-xl border border-neutral-200 bg-white p-6 sm:grid-cols-3"
            >
              <div className="space-y-1 text-sm">
                <span className="font-medium text-neutral-800">{copy.policyAccountLabel}</span>
                <p className={accountFieldClass}>{accountLine}</p>
                <span className="block text-xs text-neutral-400">{copy.policyAccountHint}</span>
              </div>

              <label className="space-y-1 text-sm">
                <span className="font-medium text-neutral-800">{copy.policyLabel}</span>
                <select
                  value={policyValue}
                  onChange={(event) => setPolicyDraft(event.target.value as BudgetPolicy)}
                  disabled={formDisabled}
                  className="mt-1 block w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-neutral-900 disabled:opacity-50"
                >
                  {BUDGET_POLICIES.map((value) => (
                    <option key={value} value={value}>
                      {copy.policies[value]}
                    </option>
                  ))}
                </select>
                <span className="block text-xs text-neutral-400">
                  {fill(copy.policyNow, {
                    policy: copy.policies[selected?.budgetPolicy ?? policyValue],
                  })}
                </span>
              </label>

              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={!canSavePolicy}
                  className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
                >
                  {policySaving ? copy.policySubmitting : copy.policySubmit}
                </button>
              </div>

              {selected === undefined ? null : (
                <p className="text-xs text-neutral-500 sm:col-span-3">
                  {fill(copy.policyBudget, {
                    budget: formatCost(selected.budgetUsd),
                    spent: formatCost(selected.budgetSpentUsd),
                    left: formatCost(selected.budgetRemainingUsd),
                  })}
                </p>
              )}
            </form>
          </section>

          <section className="space-y-3">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-neutral-800">{copy.licensesTitle}</h2>
              <p className="max-w-2xl text-sm text-neutral-600">{copy.licensesHint}</p>
            </div>
            <LicensesSection
              licenses={visibleLicenses}
              accounts={overview.accounts}
              selectedAccountId={accountId}
              plans={plans}
              copy={copy}
              onSaved={() => void reload()}
            />
          </section>

          <section className="space-y-3">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-neutral-800">
                {copy.transactions.title}
              </h2>
              <p className="max-w-2xl text-sm text-neutral-600">{copy.transactions.hint}</p>
            </div>
            <TransactionsSection
              transactions={visibleTransactions}
              accounts={overview.accounts}
              selectedAccountId={accountId}
              plans={plans}
              copy={copy}
              onSaved={() => void reload()}
            />
          </section>

          <section className="space-y-3">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-neutral-800">{copy.costTitle}</h2>
              <p className="max-w-2xl text-sm text-neutral-600">{copy.costHint}</p>
            </div>
            <LlmCallsTable calls={visibleCalls} copy={copy} />
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold text-neutral-800">{copy.txTitle}</h2>
            <CreditTxTable rows={visibleCreditTransactions} copy={copy} />
          </section>
        </>
      ) : null}
    </div>
  );
}
