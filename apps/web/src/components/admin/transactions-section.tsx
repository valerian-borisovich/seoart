'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  BILLING_TRANSACTION_KINDS,
  type BillingTransactionKind,
  type BillingTransactionStatus,
} from '@seoart/shared';

import type { AccountView, BillingTxView, PlanAdminView } from '@/lib/admin-data';
import { formatCost, formatDelta, formatMoment, isUuid } from '@/lib/admin-data';
import { fill, transactionErrorText, type AdminCopy } from '@/lib/admin-copy';

interface Props {
  /** Транзакции выбранного аккаунта: список фильтрует родитель. */
  readonly transactions: readonly BillingTxView[];
  /** Все аккаунты — нужны только для подписей строк (почты). */
  readonly accounts: readonly AccountView[];
  /** Аккаунт, выбранный поиском: он же адресат новой заявки. */
  readonly selectedAccountId: string;
  readonly plans: readonly PlanAdminView[];
  readonly copy: AdminCopy;
  /**
   * Перечитать список и сводку аккаунтов: подтверждение меняет баланс, поэтому
   * после него должны обновиться обе таблицы, а не только список заявок.
   */
  readonly onSaved: () => void;
}

/** Ответ транзакционных роутов: код отказа, поле, статус и результат решения. */
interface ApiBody {
  readonly error?: string;
  readonly field?: string;
  readonly status?: string;
  readonly result?: string;
  readonly balance?: number;
  readonly transaction?: BillingTxView;
}

/** Цвет бейджа статуса: живая заявка — янтарь, выдача — зелень, отказ — роза. */
const STATUS_TONE: Record<BillingTransactionStatus, string> = {
  pending: 'bg-amber-100 text-amber-800',
  completed: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-rose-100 text-rose-800',
  duplicate: 'bg-sky-100 text-sky-800',
};

/**
 * Секция «Транзакции биллинга»: список заявок со статусами, форма новой заявки
 * в `pending` и решение по ней — «Подтвердить» или «Отклонить» с причиной.
 *
 * Разделение намеренное: создание ничего не выдаёт (деньги остаются у нас,
 * пока человек не решил), а подтверждение — единственная операция, которая
 * трогает баланс, и её нельзя отменить. Поэтому причина нужна отказу, а
 * подтверждение её игнорирует (см. подсказку формы).
 *
 * После любого 200 зовём `onSaved()`: список и балансы показывают то, что легло
 * в базу, а не то, что мы отправили. Повторное подтверждение отвечает 200 с
 * `result: 'duplicate'` — это не ошибка, и мы говорим об своими словами.
 */
export function TransactionsSection({
  transactions,
  accounts,
  selectedAccountId,
  plans,
  copy,
  onSaved,
}: Props) {
  const txCopy = copy.transactions;

  const [kind, setKind] = useState<BillingTransactionKind>('credits');
  const [credits, setCredits] = useState('10');
  const [planId, setPlanId] = useState(plans[0]?.id ?? '');
  const [periodEnd, setPeriodEnd] = useState('');
  const [amountUsd, setAmountUsd] = useState('');
  const [reason, setReason] = useState('');
  const [creating, setCreating] = useState(false);

  const [decisionId, setDecisionId] = useState('');
  const [decisionReason, setDecisionReason] = useState('');
  /** Ка кнопка сейчас занята: две разные операции, разная подпись и исход. */
  const [acting, setActing] = useState<'confirm' | 'reject' | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** Подпись аккаунта — почта: доменов (`accounts.name`) у нас несколько одинаковых. */
  const accountLabels = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.email])),
    [accounts],
  );
  const planNames = useMemo(() => new Map(plans.map((plan) => [plan.id, plan.name])), [plans]);
  const selected = accounts.find((account) => account.id === selectedAccountId);

  /** Только невыведенные заявки: по решённым решение принято и его не повторить. */
  const pending = useMemo(
    () => transactions.filter((transaction) => transaction.status === 'pending'),
    [transactions],
  );

  const nameOf = useCallback(
    (id: string | null): string => (id === null ? '—' : (accountLabels.get(id) ?? id)),
    [accountLabels],
  );

  // Тарифы и заявки приходят после гидратации: первоначальный выбор мог
  // остаться пустым или указать на удалённый план или решённую строку.
  // Подставляем первый доступный, чтобы форму можно было отправить, не
  // разворачивая список.
  useEffect(() => {
    setPlanId((current) =>
      plans.some((plan) => plan.id === current) ? current : (plans[0]?.id ?? ''),
    );
  }, [plans]);

  useEffect(() => {
    setDecisionId((current) =>
      pending.some((transaction) => transaction.id === current)
        ? current
        : (pending[0]?.id ?? ''),
    );
  }, [pending]);

  /**
   * Форма создания: у заявки на кредиты сумма обязательна, у заявки на лицензию
   * — тариф. Остальное чинит сервер: он же и решает, что такое «корректно».
   */
  const canCreate =
    isUuid(selectedAccountId) &&
    (kind === 'credits' ? credits.trim() !== '' : planId !== '') &&
    !creating;
  const canConfirm = isUuid(decisionId) && acting === null;
  const canReject = canConfirm && decisionReason.trim() !== '';

  const handleCreate = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = { accountId: selectedAccountId, kind };
      const creditsText = credits.trim();
      if (creditsText !== '') {
        payload['credits'] = creditsText;
      }
      if (kind === 'plan') {
        payload['planId'] = planId;
      }
      const amountText = amountUsd.trim();
      if (amountText !== '') {
        payload['amountUsd'] = amountText;
      }
      if (kind === 'plan' && periodEnd !== '') {
        payload['periodEnd'] = periodEnd;
      }
      const reasonText = reason.trim();
      if (reasonText !== '') {
        payload['reason'] = reasonText;
      }

      const response = await fetch('/api/admin/transactions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body: ApiBody = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(transactionErrorText(copy, body.error ?? 'network', body.field));
        return;
      }
      setNotice(
        fill(txCopy.created, { name: nameOf(selectedAccountId), kind: txCopy.kinds[kind] }),
      );
      setCredits('');
      setAmountUsd('');
      setReason('');
      onSaved();
    } catch {
      setError(copy.errors.network);
    } finally {
      setCreating(false);
    }
  };

  /**
   * Решение по заявке. `confirm` выдаёт заявленное и не отменяется, `reject`
   * требует причину. Обе ветки заканчиваются перечитыванием: баланс аккаунта
   * меняется только у подтверждения, и проверять это надо по данным базы.
   */
  const decide = async (action: 'confirm' | 'reject'): Promise<void> => {
    if (!isUuid(decisionId)) {
      setError(txCopy.errors.notFound);
      return;
    }
    if (action === 'reject' && decisionReason.trim() === '') {
      setError(txCopy.errors.reason);
      return;
    }

    const target = transactions.find((transaction) => transaction.id === decisionId);
    setActing(action);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(
        `/api/admin/transactions/${decisionId}/${action}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          ...(action === 'reject'
            ? { body: JSON.stringify({ reason: decisionReason.trim() }) }
            : {}),
        },
      );
      const body: ApiBody = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          transactionErrorText(copy, body.error ?? 'network', body.field, body.status),
        );
        return;
      }
      if (body.result === 'duplicate') {
        setNotice(txCopy.settled);
      } else if (action === 'confirm') {
        const issued = body.transaction?.credits ?? target?.credits ?? 0;
        setNotice(
          fill(txCopy.confirmed, {
            name: nameOf(target?.accountId ?? null),
            credits: formatDelta(issued),
            balance: body.balance ?? 0,
          }),
        );
      } else {
        setNotice(fill(txCopy.rejectDone, { name: nameOf(target?.accountId ?? null) }));
      }
      setDecisionReason('');
      onSaved();
    } catch {
      setError(copy.errors.network);
    } finally {
      setActing(null);
    }
  };

  const cells = 'px-3 py-2 text-right tabular-nums';
  const headCells = 'px-3 py-2 text-right font-medium';
  const fieldClass =
    'mt-1 block w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-neutral-900';

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto rounded-xl border border-neutral-200 bg-white">
        {transactions.length === 0 ? (
          <p className="p-6 text-sm text-neutral-500">
            {selected === undefined ? copy.noAccountHint : txCopy.empty}
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="border-b border-neutral-200 bg-neutral-50 text-neutral-500">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {txCopy.columns.when}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {txCopy.columns.account}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {txCopy.columns.kind}
                </th>
                <th scope="col" className={headCells}>
                  {txCopy.columns.credits}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {txCopy.columns.plan}
                </th>
                <th scope="col" className={headCells}>
                  {txCopy.columns.amount}
                </th>
                <th scope="col" className={headCells}>
                  {txCopy.columns.periodEnd}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {txCopy.columns.status}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {txCopy.columns.source}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {txCopy.columns.reason}
                </th>
              </tr>
            </thead>
            <tbody>
              {transactions.map((transaction) => (
                <tr
                  key={transaction.id}
                  className={`border-b border-neutral-100 last:border-0 ${
                    transaction.id === decisionId ? 'bg-amber-50' : 'hover:bg-neutral-50'
                  }`}
                  onClick={() => setDecisionId(transaction.id)}
                >
                  <th scope="row" className="px-3 py-2 text-left font-normal">
                    <span className="block whitespace-nowrap text-neutral-900">
                      {formatMoment(transaction.createdAt)}
                    </span>
                    <span className="block text-xs text-neutral-400">
                      {transaction.id.slice(0, 8)}
                    </span>
                  </th>
                  <td className="px-3 py-2 text-left text-neutral-900">
                    {nameOf(transaction.accountId)}
                  </td>
                  <td className="px-3 py-2 text-left text-neutral-700">
                    {txCopy.kinds[transaction.kind]}
                  </td>
                  <td className={cells}>
                    {transaction.credits === null ? '—' : formatDelta(transaction.credits)}
                  </td>
                  <td className="px-3 py-2 text-left text-neutral-700">
                    {(transaction.planId === null ? undefined : planNames.get(transaction.planId)) ??
                      transaction.planId ??
                      '—'}
                  </td>
                  <td className={cells}>
                    {transaction.amountUsd === null ? '—' : formatCost(transaction.amountUsd)}
                  </td>
                  <td className={cells}>{formatMoment(transaction.periodEnd)}</td>
                  <td className="px-3 py-2 text-left">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_TONE[transaction.status]}`}
                    >
                      {txCopy.statuses[transaction.status]}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-left text-neutral-700">
                    {txCopy.sources[transaction.source]}
                  </td>
                  <td className="px-3 py-2 text-left text-neutral-500">
                    {transaction.reason ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="grid gap-4 rounded-xl border border-neutral-200 bg-white p-6 sm:grid-cols-2"
      >
        <h3 className="text-base font-semibold text-neutral-800 sm:col-span-2">
          {txCopy.createTitle}
        </h3>
        <p className="text-sm text-neutral-600 sm:col-span-2">{txCopy.createHint}</p>

        <div className="space-y-1 text-sm">
          <span className="font-medium text-neutral-800">{txCopy.accountLabel}</span>
          <p
            className={`mt-1 block w-full rounded-md border px-3 py-2 ${
              selected === undefined
                ? 'border-dashed border-neutral-300 bg-neutral-50 text-neutral-400'
                : 'border-neutral-200 bg-neutral-50 text-neutral-900'
            }`}
          >
            {selected === undefined
              ? copy.noAccountHint
              : `${selected.email} · ${selected.credits}`}
          </p>
        </div>

        <label className="space-y-1 text-sm">
          <span className="font-medium text-neutral-800">{txCopy.kindLabel}</span>
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as BillingTransactionKind)}
            className={fieldClass}
          >
            {BILLING_TRANSACTION_KINDS.map((value) => (
              <option key={value} value={value}>
                {txCopy.kinds[value]}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium text-neutral-800">{txCopy.creditsLabel}</span>
          <input
            type="text"
            inputMode="numeric"
            value={credits}
            onChange={(event) => setCredits(event.target.value)}
            className={fieldClass}
          />
          <span className="block text-xs text-neutral-400">{txCopy.creditsHint}</span>
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium text-neutral-800">{txCopy.planLabel}</span>
          <select value={planId} onChange={(event) => setPlanId(event.target.value)} className={fieldClass}>
            <option value="">—</option>
            {plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name} · {plan.creditsPerPeriod}
              </option>
            ))}
          </select>
          <span className="block text-xs text-neutral-400">{txCopy.planHint}</span>
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium text-neutral-800">{txCopy.periodEndLabel}</span>
          <input
            type="datetime-local"
            value={periodEnd}
            onChange={(event) => setPeriodEnd(event.target.value)}
            className={fieldClass}
          />
          <span className="block text-xs text-neutral-400">{txCopy.periodEndHint}</span>
        </label>

        <label className="space-y-1 text-sm">
          <span className="font-medium text-neutral-800">{txCopy.amountLabel}</span>
          <input
            type="text"
            inputMode="decimal"
            value={amountUsd}
            onChange={(event) => setAmountUsd(event.target.value)}
            className={fieldClass}
          />
          <span className="block text-xs text-neutral-400">{txCopy.amountHint}</span>
        </label>

        <label className="space-y-1 text-sm sm:col-span-2">
          <span className="font-medium text-neutral-800">{txCopy.reasonLabel}</span>
          <input
            type="text"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            className={fieldClass}
          />
          <span className="block text-xs text-neutral-400">{txCopy.reasonHint}</span>
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={!canCreate}
            className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 disabled:opacity-50"
          >
            {creating ? txCopy.createSubmitting : txCopy.createSubmit}
          </button>
        </div>
      </form>

      <div className="grid gap-4 rounded-xl border border-neutral-200 bg-white p-6 sm:grid-cols-2">
        <h3 className="text-base font-semibold text-neutral-800 sm:col-span-2">
          {txCopy.decisionTitle}
        </h3>
        <p className="text-sm text-neutral-600 sm:col-span-2">{txCopy.decisionHint}</p>

        <label className="space-y-1 text-sm sm:col-span-2">
          <span className="font-medium text-neutral-800">{txCopy.decisionIdLabel}</span>
          <select
            value={decisionId}
            onChange={(event) => setDecisionId(event.target.value)}
            className={fieldClass}
          >
            <option value="">—</option>
            {pending.map((transaction) => (
              <option key={transaction.id} value={transaction.id}>
                {nameOf(transaction.accountId)} · {txCopy.kinds[transaction.kind]} ·{' '}
                {transaction.credits === null ? '—' : formatDelta(transaction.credits)} ·{' '}
                {transaction.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-sm sm:col-span-2">
          <span className="font-medium text-neutral-800">{txCopy.decisionReasonLabel}</span>
          <input
            type="text"
            value={decisionReason}
            onChange={(event) => setDecisionReason(event.target.value)}
            className={fieldClass}
          />
          <span className="block text-xs text-neutral-400">{txCopy.decisionReasonHint}</span>
        </label>

        <div className="flex flex-wrap items-end gap-3 sm:col-span-2">
          <button
            type="button"
            onClick={() => void decide('confirm')}
            disabled={!canConfirm}
            className="rounded-md bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
          >
            {acting === 'confirm' ? txCopy.confirming : txCopy.confirm}
          </button>
          <button
            type="button"
            onClick={() => void decide('reject')}
            disabled={!canReject}
            className="rounded-md border border-rose-300 bg-white px-4 py-2 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
          >
            {acting === 'reject' ? txCopy.rejecting : txCopy.reject}
          </button>
        </div>
      </div>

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
    </div>
  );
}
