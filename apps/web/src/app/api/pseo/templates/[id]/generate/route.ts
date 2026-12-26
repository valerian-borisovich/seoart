/**
 * POST /api/pseo/templates/[id]/generate — сгенерировать страницы по шаблону.
 *
 * Каждая строка данных → статья проекта: `is_manual = true`, `status = 'ready'`,
 * версия 1 с отрендеренным (эскированным) текстом, slug — из первого
 * плейсхолдера, уникальный в проекте. Возвращает счётчик созданных.
 *
 *   200 { created } · 400 { error: 'too_many_pages' } · 401 · 404 · 500
 */

import { getDb } from '@seoart/db';
import { isUuid } from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';
import { getCurrentActor } from '@/lib/session';
import { generatePages } from '@/lib/pseo';

export async function POST(
  _request: Request,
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

  try {
    const created = await generatePages(sqlOf(getDb()), {
      accountId: actor.account.id,
      templateId: id,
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
    return Response.json({ error: 'server_error' }, { status: 500 });
  }
}
