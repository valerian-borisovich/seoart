/**
 * POST /api/projects/[id]/generate — «Generate now».
 *
 * Кнопка НЕ ставит задачу в очередь напрямую: планировщик воркера тикает сам
 * (в dev каждые 15 минут или чаще по SCHEDULER_TICK_MS), и ближайший тик сам
 * подхватит проект, у которого next_run_at ≤ now(), и решит, пора ли создавать
 * статью. Здесь только сдвигаем плановый запуск на «сейчас».
 *
 * Ответы — 303-редиректы, потому что кнопка — обычная HTML-форма: браузер
 * делает POST и умеет только открыть Location, JSON он показывал бы голым.
 *   /app/projects/:id?started=1              — next_run_at обновлён, тик подхватит
 *   /login?error=unauthorized                — нет сессии
 *   /app/projects/:id?error=insufficient_credits — кредитов нет
 *   /app?error=project_not_found             — проект не найден или чужой
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';

/** 303: браузер после POST обязан открыть новый URL, а не кэшированный GET. */
function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location } });
}

/** Чужой/несуществующий проект: не раскрываем детали, ведём на список сайтов. */
function projectNotFound(): Response {
  return redirect('/app?error=project_not_found');
}

/** Нет сессии: вход, и страница логина сама покажет ошибку по коду. */
function unauthorized(): Response {
  return redirect('/login?error=unauthorized');
}

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return unauthorized();
  }

  const { id } = await context.params;

  const db = getDb();
  // Один запрос закрывает и «проект существует?», и «он наш?»: условие
  // account_id делает чужой проект неотличимым от несуществующего — 404 оба.
  const rows: Array<{ id: string; credits: string }> = await db.$client`
    SELECT p.id, a.credits
    FROM projects p
    JOIN accounts a ON a.id = p.account_id
    WHERE p.id = ${id} AND p.account_id = ${actor.account.id}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return projectNotFound();
  }

  const credits = Number(row.credits);
  if (credits <= 0) {
    return redirect(`/app/projects/${id}?error=insufficient_credits`);
  }

  // next_run_at = «сейчас»: ближайший тик планировщика увидит проект и сам
  // решит, создавать ли статью. status='ready' — сайт уже прошёл подготовку,
  // повторное нажатие безвредно: тик увидит проект и проверит, не пора ли.
  await db.$client`
    UPDATE projects
    SET next_run_at = NOW(), status = 'ready'
    WHERE id = ${id} AND account_id = ${actor.account.id}
  `;

  return redirect(`/app/projects/${id}?started=1`);
}
