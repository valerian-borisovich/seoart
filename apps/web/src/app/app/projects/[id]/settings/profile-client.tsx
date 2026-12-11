'use client';

import { useState } from 'react';

import {
  PROFILE_FIELD_KEYS,
  PROFILE_FIELD_MAX_LENGTH,
  formatMaxLengthHint,
  type ProfileCopy,
  type ProfileFieldKey,
  type ProfileValues,
} from '@/lib/profile-copy';

interface Props {
  readonly projectId: string;
  readonly copy: ProfileCopy;
  readonly initial: ProfileValues;
}

/**
 * Форма профиля сайта.
 *
 * Отправляет все шесть полей разом: то, что в форме пустое, и правда должно
 * стать пустым в базе — пользователю видно ровно то, что сохраняется. Поэтому
 * здесь нет различия «изменили / не изменили», а PATCH идемпотентен.
 *
 * Ошибку показываем баннером, а не alert'ом: её видно на скриншоте и она не
 * блокирует ввод. Текст берём из словаря по машинному коду, который вернул
 * роут.
 */
export function ProfileClient({ projectId, copy, initial }: Props) {
  const [values, setValues] = useState<ProfileValues>(initial);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setValue = (key: ProfileFieldKey, value: string) => {
    setSaved(false);
    setValues((current) => ({ ...current, [key]: value }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/profile`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(values),
      });
      const data: { profile?: ProfileValues; error?: string } = await res
        .json()
        .catch(() => ({}));

      if (!res.ok) {
        const code = data.error ?? '';
        const text = copy.errors[code as keyof typeof copy.errors];
        setError(text ?? copy.errorBanner);
        return;
      }

      // Значения из ответа, а не из формы: нормализацию делает сервер, и
      // пользователю важно увидеть именно то, что легло в базу.
      if (data.profile !== undefined) {
        setValues(data.profile);
      }
      setSaved(true);
    } finally {
      setBusy(false);
    }
  };

  const maxHint = formatMaxLengthHint(copy.maxLengthHint, PROFILE_FIELD_MAX_LENGTH);

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-6">
      {saved ? (
        <div
          role="status"
          className="rounded-card border border-success-border bg-success-bg p-4 text-item-body text-success"
        >
          {copy.savedBanner}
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

      <p className="max-w-2xl rounded-card border border-warning-border bg-warning-bg p-4 text-item-body text-warning">
        {copy.blogThemeHint}
      </p>

      <div className="space-y-6">
        {PROFILE_FIELD_KEYS.map((key) => {
          const field = copy.fields[key];
          const value = values[key] ?? '';
          return (
            <label key={key} className="block space-y-1 text-control text-secondary">
              <span className="font-medium text-primary">{field.label}</span>
              <textarea
                name={key}
                value={value}
                rows={4}
                maxLength={PROFILE_FIELD_MAX_LENGTH}
                placeholder={field.placeholder}
                onChange={(event) => setValue(key, event.target.value)}
                className="mt-1 block w-full rounded-field border border-field bg-surface px-3 py-2 text-body text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
              />
              <span className="flex flex-wrap justify-between gap-2 text-caption text-tertiary">
                <span>
                  {field.hint} {maxHint}
                </span>
                <span>{`${value.length}/${PROFILE_FIELD_MAX_LENGTH}`}</span>
              </span>
            </label>
          );
        })}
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
