'use client';

import { useState } from 'react';

interface Props {
  readonly projectId: string;
  readonly initialChecked: boolean;
  readonly label: string;
  readonly hint: string;
}

export function AutoScheduleToggle({ projectId, initialChecked, label, hint }: Props) {
  const [checked, setChecked] = useState(initialChecked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleChange = async (next: boolean) => {
    setChecked(next);
    setBusy(true);
    setError(null);
    try {
      // Сохраняем только autoSchedule, остальные поля — как в БД.
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/schedule`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ autoSchedule: next }),
      });
      if (!res.ok) {
        setChecked(!next); // откат
        const data: { error?: string } = await res.json().catch(() => ({}));
        setError(data.error ?? 'Error');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-3">
      <label className="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={checked}
          disabled={busy}
          onChange={(e) => void handleChange(e.target.checked)}
          className="h-4 w-4 rounded-card border-strong text-primary focus-visible:ring-accent"
        />
        <span className="text-item-body font-medium text-primary">{label}</span>
      </label>
      <span className="text-meta text-tertiary">{hint}</span>
      {error !== null ? (
        <span role="alert" className="text-meta text-danger">
          {error}
        </span>
      ) : null}
    </div>
  );
}
