'use client';

import { useEffect, useState } from 'react';

import { formatCostUsd, formatTokens } from '@/lib/usage-view';

export interface EstimateCopy {
  title: string;
  tokensWord: string;
  credits: string;
  basisMedian: string;
  basisFallback: string;
  onboarding: string;
  /** Пояснение: цена для клиента = стоимость API + 20%. */
  costNote: string;
}

interface EstimateData {
  basis: string;
  perArticle: { totalTokens: number; costUsd: number; clientCostUsd: number };
  oneTimeOnboarding?: { costUsd?: number; clientCostUsd?: number } | null;
}

/** `basis` из API: «median» — по успешным статьям, иначе — запасная оценка. */
const FALLBACK_BASES = new Set(['fallback', 'default', 'flat', 'global']);

/**
 * Прогноз токенов и стоимости рядом с кнопкой «Generate now».
 * Данные — из /api/usage/estimate?project=…; при любой ошибке блок просто
 * не появляется, страница проекта не ломается.
 *
 * Блок — «колодец» (§2.1, `bg-surface-sunken`), поэтому подписи в нём
 * `text-secondary`: `text-tertiary` на утопленном фоне запрещён (§2.4).
 */
export function EstimateBlock({ projectId, copy }: { projectId: string; copy: EstimateCopy }) {
  const [estimate, setEstimate] = useState<EstimateData | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/usage/estimate?project=${encodeURIComponent(projectId)}`, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`status ${response.status}`);
        }
        return response.json() as Promise<EstimateData>;
      })
      .then((data) => {
        if (!cancelled) {
          setEstimate(data);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEstimate(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  if (estimate === null) {
    return null;
  }

  const fallback = FALLBACK_BASES.has(String(estimate.basis).toLowerCase());

  return (
    <div className="mt-3 rounded-card border border-subtle bg-surface-sunken p-3">
      <p className="text-item-body text-primary">
        {copy.title}: ≈ {formatTokens(estimate.perArticle.totalTokens)} {copy.tokensWord} · ≈ {formatCostUsd(estimate.perArticle.clientCostUsd)} · {copy.credits}
      </p>
      <p className="mt-1 text-caption text-secondary">{copy.costNote}</p>
      <p className="mt-1 text-caption text-secondary">
        {fallback ? copy.basisFallback : copy.basisMedian}
      </p>
      <p className="mt-1 text-caption text-secondary">{copy.onboarding}</p>
    </div>
  );
}
