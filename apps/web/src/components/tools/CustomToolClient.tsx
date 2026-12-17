'use client';

import { useState } from 'react';

import { renderResult, type ToolConfig } from '@/lib/tool-builder';
import { customToolErrorText } from '@/lib/tool-copy';

interface FieldDef {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'number';
}

interface Props {
  readonly title: string;
  readonly description: string;
  readonly config: ToolConfig;
  readonly runLabel: string;
  readonly resultLabel: string;
  readonly errors: Readonly<Record<string, string>>;
}

/**
 * Клиентская форма публичного кастомного инструмента: поля из config,
 * результат считает `renderResult` (чистая функция, без eval).
 */
export function CustomToolClient({ title: _title, description: _description, config, runLabel, resultLabel, errors }: Props) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function onChange(name: string, value: string): void {
    setValues((prev) => ({ ...prev, [name]: value }));
  }

  function onRun(): void {
    setError(null);
    const r = renderResult(config, values);
    if (!r.ok) {
      setResult(null);
      setError(customToolErrorText(errors, r.error));
      return;
    }
    setResult(r.html);
  }

  return (
    <div className="max-w-2xl">
      <div className="space-y-4">
        {config.fields.map((f: FieldDef) => (
          <label key={f.name} className="block text-caption text-secondary">
            {f.label}
            {f.type === 'number' ? (
              <input
                name={f.name}
                type="number"
                className="mt-1 h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                value={values[f.name] ?? ''}
                onChange={(e) => onChange(f.name, e.target.value)}
              />
            ) : (
              <input
                name={f.name}
                type="text"
                className="mt-1 h-10 w-full rounded-field border border-field bg-surface px-3 text-control text-primary placeholder:text-tertiary hover:border-secondary focus-visible:border-accent focus-visible:outline-accent focus-visible:outline-offset-2"
                value={values[f.name] ?? ''}
                onChange={(e) => onChange(f.name, e.target.value)}
              />
            )}
          </label>
        ))}
      </div>

      <button
        type="button"
        className="mt-4 inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-5 text-control text-accent-contrast hover:bg-accent-hover active:bg-accent-active focus-visible:outline-accent"
        onClick={onRun}
      >
        {runLabel}
      </button>

      {error !== null && <p className="mt-3 text-item-body text-danger">{error}</p>}
      {result !== null && (
        <div className="mt-4 rounded-card border border-subtle bg-surface-sunken px-4 py-3">
          <div className="font-mono text-meta uppercase text-secondary">{resultLabel}</div>
          <div className="mt-1 whitespace-pre-wrap break-words text-item-title text-primary">
            {result}
          </div>
        </div>
      )}
    </div>
  );
}
