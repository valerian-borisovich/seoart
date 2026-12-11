'use client';

/**
 * Живой отсчёт до следующего слота статьи и до ближайшего тика планировщика.
 *
 * Две строки, и у них разный источник правды:
 *
 * - слот статьи (`next_run_at`) принадлежит проекту и лежит в его строке;
 * - ближайший тик планировщика (`next_tick_at`) — из `scheduler_state`, куда
 *   планировщик пишет сам на каждом тике. Округлять её до «каждые 15 минут от
 *   загрузки страницы» нельзя: при `SCHEDULER_TICK_MS=60000` и при сдвоенном
 *   тике такая оценка разошлась бы с реальностью.
 *
 * Отсчёт ведётся на клиенте и обновляется раз в минуту. Сервер рендерит строки
 * по `nowIso` из запроса, поэтому первый HTML и первая разметка клиента
 * совпадают (гидратация без расхождений), а уже в эффекте часы берутся
 * браузерные — иначе открытая часами страница считала бы от устаревшего
 * «сейчас».
 */

import { useEffect, useState } from 'react';

import type { CountdownCopy } from '@/lib/countdown-copy';
import {
  formatCountdown,
  formatCountdownText,
  type CountdownView,
} from '@/lib/countdown-view';

/** Раз в минуту — та же точность, что у самого отсчёта (минуты). */
const REFRESH_MS = 60_000;

interface NextRunTimerProps {
  /** `projects.next_run_at` в ISO, или `null` — слота нет. */
  readonly nextRunAt: string | null;
  /** `scheduler_state.next_tick_at` в ISO, или `null` — планировщик молчит. */
  readonly nextTickAt: string | null;
  /** Момент рендера на сервере: стартовая точка отсчёта для гидратации. */
  readonly nowIso: string;
  readonly copy: CountdownCopy;
}

/** Дата в UTC коротко: «2026-12-06 13:31 UTC». */
function utcDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }

  return `${parsed.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Значение одной строки: «2026-12-06 13:31 UTC · через 3 ч. 12 мин».
 *
 * Тексты для состояний «нет данных» и «уже наступило» приходят снаружи, потому
 * что у статьи и у тика они разные: просроченный слот статьи — это «слот
 * наступил, ждём тик», а просроченный тик — «уже в очереди».
 */
function countdownValue(
  targetIso: string | null,
  nowMs: number,
  copy: CountdownCopy,
  texts: { readonly overdue: string; readonly missing: string },
): string {
  if (targetIso === null) {
    return texts.missing;
  }

  const view: CountdownView = formatCountdown(targetIso, nowMs);

  if (view.kind === 'invalid') {
    return texts.missing;
  }

  if (view.kind === 'elapsed') {
    return texts.overdue;
  }

  const rest =
    view.kind === 'lessThanMinute'
      ? copy.lessThanMinute
      : formatCountdownText(view, copy.units);

  return `${utcDateTime(targetIso)} · ${copy.in} ${rest}`;
}

export function NextRunTimer({ nextRunAt, nextTickAt, nowIso, copy }: NextRunTimerProps) {
  // Стартовое «сейчас» — серверное: оно совпадает с уже отрендеренным HTML.
  const [nowMs, setNowMs] = useState<number>(() => Date.parse(nowIso));

  useEffect(() => {
    setNowMs(Date.now());
    const timer = setInterval((): void => {
      setNowMs(Date.now());
    }, REFRESH_MS);

    return (): void => {
      clearInterval(timer);
    };
  }, []);

  const article = countdownValue(nextRunAt, nowMs, copy, {
    overdue: copy.slotArrived,
    missing: copy.notScheduled,
  });
  const tick = countdownValue(nextTickAt, nowMs, copy, {
    overdue: copy.tickOverdue,
    missing: copy.noTickData,
  });

  return (
    <div className="space-y-1" data-testid="next-run-timer">
      <p className="text-body text-primary" data-testid="next-article-line">
        {`${copy.nextArticleLabel}: ${article}`}
      </p>
      <p className="text-caption text-tertiary" data-testid="next-tick-line">
        {`${copy.nextTickLabel}: ${tick}`}
      </p>
    </div>
  );
}
