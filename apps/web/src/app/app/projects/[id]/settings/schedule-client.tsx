'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';

import {
  MAX_POSTS_PER_WEEK,
  MIN_POSTS_PER_WEEK,
  type ScheduleSettings,
} from '@seoart/shared';
import type { ScheduleCopy } from '@/lib/schedule-copy';

const WEEKDAYS: Record<number, { en: string; ru: string }> = {
  0: { en: 'Sunday', ru: 'Воскресенье' },
  1: { en: 'Monday', ru: 'Понедельник' },
  2: { en: 'Tuesday', ru: 'Вторник' },
  3: { en: 'Wednesday', ru: 'Среда' },
  4: { en: 'Thursday', ru: 'Четверг' },
  5: { en: 'Friday', ru: 'Пятница' },
  6: { en: 'Saturday', ru: 'Суббота' },
};

interface Props {
  readonly projectId: string;
  readonly copy: ScheduleCopy;
  readonly initial: ScheduleSettings & { autoSchedule: boolean };
  readonly locale: 'en' | 'ru';
}

interface FormState {
  postsPerWeek: number;
  preferredWeekday: number | null;
  preferredHour: number | null;
  timezone: string;
  autoSchedule: boolean;
}

function formFrom(settings: ScheduleSettings & { autoSchedule: boolean }): FormState {
  return {
    postsPerWeek: settings.postsPerWeek,
    preferredWeekday: settings.preferredWeekday,
    preferredHour: settings.preferredHour,
    timezone: settings.timezone,
    autoSchedule: settings.autoSchedule,
  };
}

export function ScheduleClient({ projectId, copy, initial, locale }: Props) {
  const [form, setForm] = useState<FormState>(formFrom(initial));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nextSlot, setNextSlot] = useState<string | null>(null);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]): void => {
    setSaved(false);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        postsPerWeek: form.postsPerWeek,
        preferredWeekday: form.preferredWeekday,
        preferredHour: form.preferredHour,
        timezone: form.timezone,
        autoSchedule: form.autoSchedule,
      };
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/schedule`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data: {
        ok?: boolean;
        nextRunAt?: string | null;
        settings?: ScheduleSettings;
        error?: string;
        message?: string;
      } = await res.json().catch((): Record<string, never> => ({}));

      if (!res.ok) {
        const code = data.error ?? '';
        const fallback = copy.errors[code as keyof typeof copy.errors] ?? copy.errorBanner;
        setError(data.message ?? fallback);
        return;
      }

      if (data.settings !== undefined) {
        setForm((current) => ({
          ...current,
          postsPerWeek: data.settings!.postsPerWeek,
          preferredWeekday: data.settings!.preferredWeekday,
          preferredHour: data.settings!.preferredHour,
          timezone: data.settings!.timezone,
        }));
      }
      setNextSlot(data.nextRunAt ?? null);
      setSaved(true);
    } finally {
      setBusy(false);
    }
  };

  const tzLabel = locale === 'ru' ? 'ru-RU' : 'en-US';

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-6">
      {saved ? (
        <div
          role="status"
          className="rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success"
        >
          {copy.savedBanner}
          {nextSlot !== null ? (
            <span className="ml-2 text-success">
              {copy.nextSlotLabel}: {new Date(nextSlot).toLocaleString(tzLabel, { timeZone: form.timezone })}
            </span>
          ) : null}
        </div>
      ) : null}

      {error !== null ? (
        <div
          role="alert"
          className="rounded-card border border-danger-border bg-danger-bg p-4 text-item-body text-danger"
        >
          {error}
        </div>
      ) : null}

      <div className="grid gap-6 sm:grid-cols-2">
        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.postsPerWeekLabel}</span>
          <input
            type="number"
            name="postsPerWeek"
            value={form.postsPerWeek}
            min={MIN_POSTS_PER_WEEK}
            max={MAX_POSTS_PER_WEEK}
            step={1}
            onChange={(e) => {
              const value = Number.parseInt(e.target.value, 10);
              if (!Number.isNaN(value)) {
                update('postsPerWeek', value);
              }
            }}
            className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-body text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
          <span className="text-caption text-tertiary">{copy.postsPerWeekHint}</span>
        </label>

        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.weekdayLabel}</span>
          <select
            name="preferredWeekday"
            value={form.preferredWeekday === null ? '' : String(form.preferredWeekday)}
            onChange={(e) => {
              const value = e.target.value;
              update('preferredWeekday', value === '' ? null : Number.parseInt(value, 10));
            }}
            className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-body text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          >
            <option value="">{copy.weekdayAny}</option>
            {Object.entries(WEEKDAYS)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([key, entry]) => (
                <option key={key} value={key}>
                  {entry[locale]}
                </option>
              ))}
          </select>
        </label>

        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.hoursLabel}</span>
          <select
            name="preferredHour"
            value={form.preferredHour === null ? '' : String(form.preferredHour)}
            onChange={(e) => {
              const value = e.target.value;
              update('preferredHour', value === '' ? null : Number.parseInt(value, 10));
            }}
            className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-body text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          >
            <option value="">{copy.hoursAny}</option>
            {Array.from({ length: 24 }, (_, i) => i).map((hour) => (
              <option key={hour} value={hour}>
                {String(hour).padStart(2, '0')}:00
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1 text-control text-secondary">
          <span className="font-medium text-primary">{copy.timezoneLabel}</span>
          <input
            type="text"
            name="timezone"
            value={form.timezone}
            placeholder="Europe/Moscow"
            onChange={(e) => update('timezone', e.target.value)}
            className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-body text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
          />
        </label>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-subtle disabled:bg-surface-sunken disabled:text-disabled"
        >
          {busy ? copy.savingCta : copy.saveCta}
        </button>
      </div>
    </form>
  );
}
