/**
 * POST /api/pseo/templates/[id]/generate — сгенерировать страницы по шаблону.
 *
 * Тело (необязательное): { kind } — тип страниц, 'article' | 'news'; пустое
 * или битое тело трактуется как 'article', недопустимое значение — 400.
 *
 * Каждая строка данных → статья проекта: `is_manual = true`, `status = 'review'`
 * (черновик, выходит на витрину только после одобрения), `is_news` по `kind`,
 * версия 1 с отрендеренным (эскированным) текстом, slug — из первого
 * плейсхолдера, уникальный в проекте. Возвращает счётчик созданных.
 *
 * Каждая страница стоит 1 кредит: списание идёт в той же транзакции, что и
 * вставки, поэтому при нехватке кредитов откатывается весь пакет — частичной
 * генерации с половиной списаний не бывает (402).
 *
 *   200 { created } · 400 too_many_pages | bad_kind · 401 · 402 · 404 · 500
 */

import { getDb } from '@seoart/db';
import { isUuid } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';
import { generatePages, type PseoPageKind } from '@/lib/pseo';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { id } = await params;
  if (!isUuid(id)) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  // Тело необязательное, поэтому читаем его снисходительно: отсутствие JSON
  // или битый синтаксис — обычный вызов за статьями, а не ошибка клиента.
  const body: unknown = await request.json().catch(() => null);
  const rawKind =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as { kind?: unknown }).kind
      : undefined;
  if (rawKind !== undefined && rawKind !== 'article' && rawKind !== 'news') {
    return Response.json({ error: 'bad_kind' }, { status: 400 });
  }
  const kind: PseoPageKind = rawKind === 'news' ? 'news' : 'article';

  try {
    const created = await generatePages(sqlOf(getDb()), {
      accountId: actor.account.id,
      templateId: id,
      kind,
    });
    return Response.json({ created }, { status: 200 });
  } catch (error) {
    if (error instanceof Error && error.message === 'template_not_found') {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    // Отказ по лимиту страниц — это не поломка сервера, а запрос, который
    // надо разбить на части: отсюда 400 и тот же код, что бросила функция.
    if (error instanceof Error && error.message === 'too_many_pages') {
      return Response.json({ error: 'too_many_pages' }, { status: 400 });
    }
    // Нехватка кредитов — факт о балансе, а не сбой: 402, и UI покажет
    // отдельный текст про пополнение, а не общий «что-то пошло не так».
    if (error instanceof Error && error.message === 'insufficient_credits') {
      return Response.json({ error: 'insufficient_credits' }, { status: 402 });
    }
    return Response.json({ error: 'server_error' }, { status: 500 });
  }
}
