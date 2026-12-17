'use client';

import { useCallback, useEffect, useState } from 'react';

import { KNOWN_EVENTS, type WebhookCopy } from '@/lib/webhook-copy';

interface WebhookItem {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly url: string;
  readonly events: readonly string[];
  readonly isActive: boolean;
  readonly createdAt: string;
}

interface DeliveryItem {
  readonly id: string;
  readonly event: string;
  readonly requestUrl: string;
  readonly responseStatus: number | null;
  readonly ok: boolean;
  readonly error: string | null;
  readonly attempts: number;
  readonly createdAt: string;
}

interface Props {
  readonly initial: WebhookItem[];
  readonly copy: WebhookCopy;
}

export function WebhooksClient({ initial, copy }: Props) {
  const [webhooks, setWebhooks] = useState<WebhookItem[]>(initial);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<Record<string, boolean>>({});
  const [secretBox, setSecretBox] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Доставки одного webhook'а — lazy-загружаем при клике.
  const [openId, setOpenId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);

  const toggleEvent = (name: string) => {
    setEvents((current) => ({ ...current, [name]: !current[name] }));
  };

  /**
   * Перечитать список с сервера — источник правды там.
   *
   * Возвращает `false` при любой неудаче (не-2xx, в теле нет `webhooks`,
   * сетевой reject), наружу исключений не выпускает: по этому флагу вызыватель
   * честно скажет, что произошло, а не «запрос не выполнен» там, где webhook
   * уже создан.
   */
  const refreshList = async (): Promise<boolean> => {
    try {
      const res = await fetch('/api/webhooks');
      if (!res.ok) {
        return false;
      }
      const data: { webhooks?: WebhookItem[] } = await res.json().catch(() => ({}));
      if (data.webhooks === undefined) {
        return false;
      }
      setWebhooks(data.webhooks);
      return true;
    } catch {
      return false;
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const chosen = KNOWN_EVENTS.filter((name) => events[name]);
    if (chosen.length === 0) {
      setError(copy.errors.events);
      setBusy(false);
      return;
    }
    try {
      const res = await fetch('/api/webhooks', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), events: chosen }),
      });
      const data: { id?: string; secret?: string; error?: string } = await res
        .json()
        .catch(() => ({}));
      if (!res.ok) {
        const code = data.error ?? 'url';
        const text =
          code === 'unauthorized'
            ? copy.errors.unauthorized
            : code === 'notFound'
              ? copy.errors.notFound
              : code === 'events'
                ? copy.errors.events
                : copy.errors.url;
        setError(text);
        return;
      }
      setUrl('');
      setEvents({});
      if (data.secret !== undefined) {
        setSecretBox(data.secret);
      }
      // Webhook уже создан и секрет показан: сбой перечитывания — не отказ,
      // а предупреждение. Иначе человек жмёт «Создать» второй раз и получает
      // вторую подписку на те же события.
      const refreshed = await refreshList();
      if (!refreshed) {
        setError(copy.refreshFailed);
      }
    } catch {
      // fetch падает только на сетевой ошибке — статусы POST уже разобраны выше.
      setError(copy.errorBanner);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = useCallback(async (id: string) => {
    if (!window.confirm(copy.deleteConfirm)) {
      return;
    }
    const res = await fetch(`/api/webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      return;
    }
    setWebhooks((current) => current.filter((w) => w.id !== id));
    if (openId === id) {
      setOpenId(null);
      setDeliveries([]);
    }
  }, [openId, copy.deleteConfirm]);

  const loadDeliveries = useCallback(
    async (id: string) => {
      setDeliveriesLoading(true);
      try {
        const res = await fetch(`/api/webhooks/${encodeURIComponent(id)}/deliveries`);
        if (!res.ok) {
          return;
        }
        const data: { deliveries?: DeliveryItem[] } = await res.json().catch(() => ({}));
        setDeliveries(data.deliveries ?? []);
      } catch {
        // Сетевой reject: пустой список — честный результат, выдумывать
        // ошибку доставки нечем; `void loadDeliveries(...)` не должен оставлять
        // необработанное отклонение промиса.
        setDeliveries([]);
      } finally {
        setDeliveriesLoading(false);
      }
    },
    [],
  );

  const handleToggleDeliveries = (id: string) => {
    if (openId === id) {
      setOpenId(null);
      setDeliveries([]);
      return;
    }
    setOpenId(id);
    void loadDeliveries(id);
  };

  useEffect(() => {
    // Если открыт deliveries и список обновился — перечитываем.
    if (openId !== null) {
      void loadDeliveries(openId);
    }
  }, [webhooks, openId, loadDeliveries]);

  return (
    <div className="space-y-8">
      {secretBox !== null ? (
        <div className="rounded-card border border-success-border bg-success-bg p-4 space-y-2">
          <p className="text-item-body font-medium text-success">{copy.secretTitle}</p>
          <code className="block break-all rounded-card bg-surface p-3 text-meta text-secondary">
            {secretBox}
          </code>
          <p className="text-meta text-success">{copy.secretOneTime}</p>
        </div>
      ) : null}

      <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
        <h2 className="text-lede font-semibold text-primary">{copy.createTitle}</h2>

        <label className="block space-y-1 text-item-body text-secondary">
          <span className="font-medium text-primary">{copy.urlLabel}</span>
          <input
            name="url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={copy.urlPlaceholder}
            required
            className="mt-1 block h-10 w-full rounded-card border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>

        <div className="space-y-1 text-item-body text-secondary">
          <span className="font-medium text-primary">{copy.eventsLabel}</span>
          <p className="text-meta text-tertiary">{copy.eventsHint}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            {KNOWN_EVENTS.map((name) => (
              <label key={name} className="flex items-center gap-2 text-item-body">
                <input
                  name="event"
                  type="checkbox"
                  checked={events[name] ?? false}
                  onChange={() => toggleEvent(name)}
                />
                <code className="text-meta">{name}</code>
              </label>
            ))}
          </div>
        </div>

        {error !== null ? (
          <div
            role="alert"
            className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger"
          >
            {error}
          </div>
        ) : null}

        <div>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
          >
            {busy ? copy.creatingCta : copy.createCta}
          </button>
        </div>
      </form>

      <section className="space-y-3">
        <h2 className="text-lede font-semibold text-primary">{copy.heading}</h2>
        {webhooks.length === 0 ? (
          <p className="text-item-body text-tertiary">{copy.emptyList}</p>
        ) : (
          <ul className="space-y-2">
            {webhooks.map((w) => (
              <li
                key={w.id}
                className="rounded-card border border-subtle bg-surface p-4 space-y-2"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <code className="block break-all text-item-body text-secondary">{w.url}</code>
                    <p className="text-meta text-tertiary">
                      {w.projectName} · {w.events.join(', ')}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button
                      type="button"
                      onClick={() => handleToggleDeliveries(w.id)}
                      aria-expanded={openId === w.id}
                      aria-controls={openId === w.id ? `deliveries-${w.id}` : undefined}
                      className="inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent"
                    >
                      {copy.deliveriesTitle}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(w.id)}
                      className="inline-flex min-h-11 items-center justify-center rounded-card border border-danger-border bg-surface px-4 text-control text-danger hover:bg-surface-hover focus-visible:outline-accent"
                    >
                      {copy.deleteCta}
                    </button>
                  </div>
                </div>

                {openId === w.id ? (
                  <div id={`deliveries-${w.id}`} className="space-y-2 border-t border-subtle pt-2">
                    {deliveriesLoading ? (
                      <p className="text-meta text-tertiary">…</p>
                    ) : deliveries.length === 0 ? (
                      <p className="text-meta text-tertiary">{copy.deliveryNoData}</p>
                    ) : (
                      <ul className="space-y-1">
                        {deliveries.map((d) => (
                          <li
                            key={d.id}
                            className="flex flex-wrap items-center gap-2 text-meta text-secondary"
                          >
                            <span
                              className={
                                d.ok
                                  ? 'rounded-card bg-success-bg px-1.5 py-0.5 text-success'
                                  : 'rounded-card bg-danger-bg px-1.5 py-0.5 text-danger'
                              }
                            >
                              {d.ok ? copy.deliveryOk : copy.deliveryFailed}
                            </span>
                            <span>{d.event}</span>
                            {d.responseStatus !== null ? <span>{d.responseStatus}</span> : null}
                            <span>
                              {d.attempts} {copy.deliveryAttempts}
                            </span>
                            {d.error !== null ? <span className="text-danger">{d.error}</span> : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
