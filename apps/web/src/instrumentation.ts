/**
 * Инициализация процесса Next.js (Node.js runtime).
 *
 * Побочный эффект ровно один: запустить воркера доставки webhook'ов. Он обязан
 * жить именно здесь, а не в approve-роуте: у обработчика маршрута нет своей
 * жизни после ответа, а фоновая очередь должна слушать Redis всё время, пока
 * работает процесс.
 *
 * Два ранних выхода:
 *   - не `nodejs` (edge/browser) — там нет ни TCP-сокетов для Redis, ни нужных
 *     нодовых модулей;
 *   - `phase-production-build` — сборка ничего не обслуживает, и коннект к
 *     Redis в `next build` повесил бы сборку на недоступный хост.
 *
 * Импорт динамический: модуль тянет BullMQ и Redis, и в бандл страницы он
 * попадать не должен.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }
  if (process.env.NEXT_PHASE === 'phase-production-build') {
    return;
  }

  const { startWebhookWorker } = await import('./lib/webhook-queue');
  startWebhookWorker();
}
