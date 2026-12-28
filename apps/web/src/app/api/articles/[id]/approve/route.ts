/**
 * POST /api/articles/[id]/approve — модератор одобряет статью в статусе review.
 *
 * Статья переходит в ready и получает published_at: именно ready/published
 * видит публичный API /api/v1/articles, поэтому одобрение — единственный путь
 * из-за «внутренней» стены в наружу. Кредиты не трогаем: списание случилось
 * в момент генерации, а не публикации.
 *
 * Ответы — 303-редиректы, а не JSON: кнопка «Одобрить» на странице проекта —
 * обычная HTML-форма без JS, браузер после POST умеет только открыть Location,
 * а JSON показал бы человеку голую строку `{"id":…}` на весь экран.
 *   /app/projects/:id?approved=1              — одобрена, баннер над проектом
 *   /app/projects/:id?error=approve_conflict  — статус уже не review (409 раньше)
 *   /app?error=project_not_found              — статьи нет или она чужого аккаунта
 *   /login?error=unauthorized                 — нет сессии
 */

import { getDb } from '@seoart/db';
import { notifyArticleApproved } from '@seoart/auth';
import { getCurrentActor } from '@/lib/session';
import { enqueueWebhookDeliveries } from '@/lib/webhook-queue';

/** 303: браузер после POST обязан открыть новый URL, а не кэшированный GET. */
function redirect(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location } });
}

/** Статья или проект недоступны: детали не раскрываем, ведём на список сайтов. */
function projectNotFound(): Response {
  return redirect('/app?error=project_not_found');
}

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

  // Статья + проект в одном запросе: и статус берём, и владение проверяем.
  // Чужая статья неотличима от несуществующей — оба случая уводят на /app.
  // project_id нужен для адреса возврата: после POST человек должен остаться
  // на своей странице проекта, а не искать её заново.
  const rows: Array<{ id: string; status: string; project_id: string }> = await db.$client`
    SELECT a.id, a.status, p.id AS project_id
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    WHERE a.id = ${id} AND p.account_id = ${actor.account.id}
    LIMIT 1
  `;
  const article = rows[0];
  if (article === undefined) {
    return projectNotFound();
  }

  if (article.status !== 'review') {
    return redirect(`/app/projects/${article.project_id}?error=approve_conflict`);
  }

  // published_at = NOW(): готовая статья «опубликована» в публичной модели,
  // публичный API сортирует по ней. WHERE с id + account — защита от TOCTOU:
  // если статус успел смениться между SELECT и UPDATE — 0 строк, идемпотент.
  const updated: Array<{ id: string }> = await db.$client`
    UPDATE articles
    SET status = 'ready', published_at = NOW()
    WHERE id = ${id}
      AND status = 'review'
    RETURNING id
  `;
  if (updated.length === 0) {
    // Статус поменялся параллельно — повторное нажатие увидит тот же баннер.
    return redirect(`/app/projects/${article.project_id}?error=approve_conflict`);
  }

  // Одобрение не ждёт webhook'и: здесь только строки журнала + задачи в очередь,
  // это пара коротких запросов к БД. Долгие ретраи делает воркер из
  // `src/lib/webhook-queue` — держать чужой endpoint в этом запросе нельзя:
  // Next обрывает незавершённую работу сразу после ответа. Сбой Redis тоже не
  // роняет одобрение: статьи уже опубликованы, а непоставленные доставки
  // остаются в журнале с пометкой `enqueue_failed`.
  await enqueueWebhookDeliveries(db, id).catch((err: unknown) => {
    console.error('webhook-enqueue-failed', err instanceof Error ? err.message : err);
  });

  // Письмо владельцу: ошибки SMTP не роняют запрос — notifyArticleApproved
  // сам ловит и логирует.
  await notifyArticleApproved(db, id, process.env.APP_URL ?? 'http://localhost:3000').catch(
    (err: unknown) => {
      console.error('notify-approve-failed', err instanceof Error ? err.message : err);
    },
  );

  return redirect(`/app/projects/${article.project_id}?approved=1`);
}