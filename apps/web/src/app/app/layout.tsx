import type { ReactNode } from 'react';

/**
 * Каркас кабинета: одна ширина и один ритм на все 20 страниц.
 * `<main>` в корневом layout уже даёт горизонтальные поля (--wrap-pad),
 * поэтому здесь только ограничение ширины и вертикальный зазор между блоками
 * (32 px по §4.4 — плотная шкала кабинета, а не секционные 12rem витрины).
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return <div className="mx-auto w-full max-w-5xl space-y-8">{children}</div>;
}
