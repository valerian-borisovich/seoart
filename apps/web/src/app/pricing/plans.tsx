'use client';

import Link from 'next/link';
import { useState, type KeyboardEvent, type MouseEvent } from 'react';

export interface Plan {
  readonly name: string;
  readonly price: string;
  readonly period: string;
  readonly articles: string;
  readonly projects: string;
  readonly cta: string;
  readonly tooltip: string;
  readonly highlighted: boolean;
}

interface PlansProps {
  readonly plans: Plan[];
  /** Базовый путь CTA: /register для гостя, /app для авторизованного. */
  readonly planBase: string;
  readonly articlesLabel: string;
  readonly projectsLabel: string;
}

function planSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Сетка карточек тарифов.
 *
 * Каждая карточка — `div role="radio"` с tabIndex=0: клик или Space/Enter
 * выделяет рамкой, можно переключаться туда-сюда. CTA — отдельный `<Link>`
 * внутри карточки; клик по нему не меняет выбранный тариф (stopPropagation).
 * Тултип с подробным описанием показывается при наведении и фокусе с клавиатуры.
 */
export function Plans({ plans, planBase, articlesLabel, projectsLabel }: PlansProps) {
  // Выбранный по умолчанию — тариф с highlighted: true (или первый).
  const [selected, setSelected] = useState<string>(
    plans.find((p) => p.highlighted)?.name ?? plans[0]?.name ?? '',
  );
  // Карточка, к которой привязан видимый тултип (hover или keyboard focus).
  const [tooltipTarget, setTooltipTarget] = useState<string | null>(null);

  function handleCardClick(event: MouseEvent<HTMLDivElement>, planName: string) {
    // Клик по CTA-ссылке не должен переключать выбор.
    if (event.target instanceof HTMLElement && event.target.closest('a')) {
      return;
    }
    setSelected(planName);
  }

  function handleCardKeyDown(event: KeyboardEvent<HTMLDivElement>, plan: Plan) {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      setSelected(plan.name);
    }
  }

  return (
    <ul className="grid gap-6 sm:grid-cols-3" role="radiogroup" aria-label="Plan">
      {plans.map((plan) => {
        const isSelected = plan.name === selected;
        const showTooltip = tooltipTarget === plan.name;
        const tooltipId = `plan-tooltip-${planSlug(plan.name)}`;

        return (
          <li key={plan.name} className="relative">
            <div
              role="radio"
              aria-checked={isSelected}
              aria-describedby={tooltipId}
              tabIndex={0}
              onClick={(e) => handleCardClick(e, plan.name)}
              onKeyDown={(e) => handleCardKeyDown(e, plan)}
              onMouseEnter={() => setTooltipTarget(plan.name)}
              onMouseLeave={() => setTooltipTarget(null)}
              onFocus={() => setTooltipTarget(plan.name)}
              onBlur={() => setTooltipTarget(null)}
              className={
                isSelected
                  ? 'flex h-full w-full cursor-pointer flex-col gap-6 rounded-card border border-subtle bg-surface-key p-6 text-left shadow-[inset_0_2px_0_var(--color-accent)] focus-visible:outline-accent'
                  : 'flex h-full w-full cursor-pointer flex-col gap-6 rounded-card border border-subtle bg-surface p-6 text-left hover:border-strong hover:bg-surface-hover focus-visible:outline-accent'
              }
            >
              <div className="flex flex-col gap-1">
                <span className="text-item-title">{plan.name}</span>
                <span className="text-title">
                  {plan.price}
                  <span className="ml-1 text-caption font-normal text-tertiary">{plan.period}</span>
                </span>
              </div>

              <dl className="space-y-2 text-item-body text-secondary">
                <div className="flex items-baseline justify-between gap-4">
                  <dt>{articlesLabel}</dt>
                  <dd className="font-medium text-primary">{plan.articles}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-4">
                  <dt>{projectsLabel}</dt>
                  <dd className="font-medium text-primary">{plan.projects}</dd>
                </div>
              </dl>

              {/* CTA ведёт в следующий шаг: регистрация или кабинет; сам checkout появится вместе с биллингом (M5). */}
              <Link
                href={`${planBase}?plan=${planSlug(plan.name)}`}
                className={
                  isSelected
                    ? 'mt-auto inline-flex min-h-11 items-center justify-center rounded-card bg-accent px-4 text-control text-accent-contrast hover:bg-accent-hover focus-visible:outline-accent'
                    : 'mt-auto inline-flex min-h-11 items-center justify-center rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent'
                }
              >
                {plan.cta}
              </Link>
            </div>

            {/* Кастомный тултип: виден при hover или keyboard focus карточки. */}
            <div
              id={tooltipId}
              role="tooltip"
              className={
                showTooltip
                  ? 'pointer-events-none absolute -top-2 left-1/2 z-50 w-64 -translate-x-1/2 -translate-y-full rounded-card border border-subtle bg-surface px-4 py-3 text-item-body text-secondary shadow-overlay'
                  : 'pointer-events-none absolute -top-2 left-1/2 z-50 hidden w-64 -translate-x-1/2 -translate-y-full rounded-card border border-subtle bg-surface px-4 py-3 text-item-body text-secondary shadow-overlay'
              }
            >
              {plan.tooltip}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
