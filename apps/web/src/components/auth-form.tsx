/**
 * Минимальный набор элементов форм входа: заголовок страницы, поле, кнопка,
 * плашка результата. Классы — токены дизайн-системы
 * (docs/design/design-system.md: §6.1 кнопка, §6.3 поле, §6.5 баннер).
 *
 * Формы отправляются нативным `method="post"`: работать должно и без JavaScript,
 * а state на клиенте здесь не для чего — состояние живёт в БД и в cookie.
 */

import type { ReactNode } from 'react';

/** Колонка с заголовком и подводкой: одна ширина на всех страницах аутентификации. */
export function AuthShell({
  title,
  lead,
  children,
}: {
  readonly title: string;
  readonly lead: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-8">
      <section className="space-y-3">
        <h1 className="text-headline">{title}</h1>
        <p className="text-lede text-secondary">{lead}</p>
      </section>
      {children}
    </div>
  );
}

/** Плашка результата: успех зелёная, ошибка красная, текст приносит страница. */
export function Alert({ tone, children }: { readonly tone: 'success' | 'error'; readonly children: ReactNode }) {
  const classes =
    tone === 'success'
      ? 'border-success-border bg-success-bg text-success'
      : 'border-danger-border bg-danger-bg text-danger';
  return (
    <p role={tone === 'error' ? 'alert' : 'status'} className={`rounded-card border px-4 py-3 text-item-body ${classes}`}>
      {children}
    </p>
  );
}

/** Пост поля формы: подпись, сам input и подсказка под ним. */
export function Field({
  name,
  label,
  type,
  hint,
  placeholder,
  autoComplete,
  defaultValue,
  required = true,
  minLength,
}: {
  readonly name: string;
  readonly label: string;
  readonly type: 'email' | 'password' | 'text';
  readonly hint?: string;
  readonly placeholder?: string;
  readonly autoComplete?: string;
  readonly defaultValue?: string;
  readonly required?: boolean;
  readonly minLength?: number;
}) {
  return (
    <label className="block space-y-2">
      <span className="block text-caption text-secondary">{label}</span>
      <input
        name={name}
        type={type}
        spellCheck={type === 'email' ? false : undefined}
        defaultValue={defaultValue}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        minLength={minLength}
        className="h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
      />
      {hint === undefined ? null : (
        <span className="block text-caption text-secondary">{hint}</span>
      )}
    </label>
  );
}

/** Скрытое поле: токен ссылки, который человек не должен видеть и править. */
export function HiddenField({ name, value }: { readonly name: string; readonly value: string }) {
  return <input type="hidden" name={name} value={value} />;
}

/** Кнопка отправки формы. */
export function SubmitButton({ label }: { readonly label: string }) {
  return (
    <button
      type="submit"
      className="inline-flex min-h-11 w-full items-center justify-center rounded-card bg-accent px-5 text-control text-accent-contrast hover:bg-accent-hover active:bg-accent-active focus-visible:outline-accent"
    >
      {label}
    </button>
  );
}

/** Форма, уходящая POST'ом на route handler. */
export function AuthForm({ action, children }: { readonly action: string; readonly children: ReactNode }) {
  return (
    <form method="post" action={action} className="space-y-5">
      {children}
    </form>
  );
}
