'use client';

/**
 * Клиентская форма «добавить сайт»: name/url/language.
 *
 * Чистый React + fetch, без роутинга на стороне формы: ответ 201 →
 * `router.push('/app')` и `router.refresh()`, ошибка → текст под формой.
 * Строки ошибок прилетают машинным кодом из роута; словарь страницы
 * передаётся как проп, потому что клиентский компонент не имеет доступа
 * к cookie и не может сам выбирать локаль.
 *
 * Поля и кнопка — токены дизайн-системы (§6.1, §6.3, §6.5), как в
 * `components/auth-form.tsx`.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';

import type { Dictionary } from '@/lib/i18n';

/** Класс поля ввода/селекта по §6.3: высота 40 px, `border-field`, кольцо фокуса. */
const FIELD =
  'h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2';

/** Коды ошибок, которые может вернуть `/api/projects`. */
type ProjectErrorCode = keyof Dictionary['auth']['projects']['errors'];

/** Текст ошибки: кодовый → словарь, остальное → общая плашка. */
function errorMessage(dictionary: Dictionary, raw: string | null): string {
  if (raw === null) {
    return dictionary.auth.projects.formErrorGeneric;
  }
  return dictionary.auth.projects.errors[raw as ProjectErrorCode] ?? dictionary.auth.projects.formErrorGeneric;
}

export function ProjectForm({ dictionary }: { readonly dictionary: Dictionary }) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [error, setError] = React.useState<string | null>(null);

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const form = event.currentTarget;
    const data = new FormData(form);
    const payload = {
      name: String(data.get('name') ?? ''),
      url: String(data.get('url') ?? ''),
      language: String(data.get('language') ?? 'en'),
    };

    startTransition(async () => {
      let response: Response;
      try {
        response = await fetch('/api/projects', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch {
        // Сеть мёртвая или коридор сломан: общий текст, без деталей.
        setError(dictionary.auth.projects.formErrorGeneric);
        return;
      }

      if (response.ok) {
        router.push('/app');
        router.refresh();
        return;
      }

      let code: string | null = null;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === 'string') {
          code = body.error;
        }
      } catch {
        // Не-JSON тело: общий текст ниже.
      }
      setError(errorMessage(dictionary, code));
    });
  }

  const copy = dictionary.auth.projects;

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {error === null ? null : (
        <p role="alert" className="rounded-card border border-danger-border bg-danger-bg px-4 py-3 text-item-body text-danger">
          {error}
        </p>
      )}

      <label className="block space-y-2">
        <span className="block text-caption text-secondary">{copy.formNameLabel}</span>
        <input
          name="name"
          type="text"
          required
          minLength={3}
          maxLength={80}
          className={FIELD}
        />
        <span className="block text-caption text-secondary">{copy.formNameHint}</span>
      </label>

      <label className="block space-y-2">
        <span className="block text-caption text-secondary">{copy.formUrlLabel}</span>
        <input
          name="url"
          type="url"
          required
          placeholder="https://example.com"
          className={FIELD}
        />
        <span className="block text-caption text-secondary">{copy.formUrlHint}</span>
      </label>

      <label className="block space-y-2">
        <span className="block text-caption text-secondary">{copy.formLanguageLabel}</span>
        <select
          name="language"
          defaultValue="en"
          className={FIELD}
        >
          <option value="en">{copy.language.en}</option>
          <option value="ru">{copy.language.ru}</option>
        </select>
      </label>

      <button
        type="submit"
        disabled={isPending}
        className="inline-flex min-h-11 w-full items-center justify-center rounded-card bg-accent px-5 text-control text-accent-contrast hover:bg-accent-hover active:bg-accent-active focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-surface-sunken disabled:text-disabled"
      >
        {copy.formSubmit}
      </button>
    </form>
  );
}
