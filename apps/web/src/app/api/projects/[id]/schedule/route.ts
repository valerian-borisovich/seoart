/**
 * GET   /api/projects/:id/schedule — расписание публикаций проекта.
 * PATCH /api/projects/:id/schedule — сохранить настройки расписания.
 *
 * Тело PATCH: любое подмножество { postsPerWeek, preferredWeekday,
 * preferredHour, timezone, autoSchedule }. Отсутствующее поле не трогаем.
 *
 * Валидация — `parseScheduleSettings` из `@seoart/shared`;
 * ошибка → 400 с кодом первого невалидного поля.
 * Чужой проект → 404 (как в profile-роуте).
 *
 * После сохранения:
 *   autoSchedule=true  + next_run_at IS NULL  → next_run_at = firstRunAt(settings, now)
 *   autoSchedule=true  + есть слот            → next_run_at = nextRunAt(slotPlanFrom(settings, slotOrigin(current, now)))
 *   autoSchedule=false                        → next_run_at не трогаем
 *
 * Ответ: { ok: true, nextRunAt: string | null, settings: ScheduleSettings }.
 */

import {
  firstRunAt,
  nextRunAt as nextRunAtFn,
  parseScheduleSettings,
  slotOrigin,
  slotPlanFrom,
  type ScheduleSettings,
} from '@seoart/shared';
import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Row {
  id: string;
  next_run_at: string | null;
  posts_per_week: number;
  preferred_weekday: number | null;
  preferred_hour: number | null;
  timezone: string;
  auto_schedule: boolean;
}

function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}

function notFound(): Response {
  return Response.json({ error: 'notFound' }, { status: 404 });
}

function badRequest(code: string, message?: string): Response {
  const body: Record<string, string> = { error: code };
  if (message !== undefined) {
    body.message = message;
  }
  return Response.json(body, { status: 400 });
}

async function loadRow(actorId: string, id: string): Promise<Row | undefined> {
  const rows: Row[] = await getDb().$client`
    SELECT id,
           next_run_at,
           posts_per_week,
           preferred_weekday,
           preferred_hour,
           timezone,
           auto_schedule
    FROM projects
    WHERE id = ${id} AND account_id = ${actorId}
    LIMIT 1
  `;
  return rows[0];
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return unauthorized();
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return notFound();
  }

  const row = await loadRow(actor.account.id, id);
  if (row === undefined) {
    return notFound();
  }

  return Response.json({
    settings: {
      postsPerWeek: row.posts_per_week,
      preferredWeekday: row.preferred_weekday,
      preferredHour: row.preferred_hour,
      timezone: row.timezone,
    },
    autoSchedule: row.auto_schedule,
    nextRunAt: row.next_run_at,
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return unauthorized();
  }

  const { id } = await context.params;
  if (!UUID_RE.test(id)) {
    return notFound();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('body');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return badRequest('body');
  }

  const raw = body as Record<string, unknown>;

  // Определяем, какие поля пришли.
  const hasPostsPerWeek = 'postsPerWeek' in raw;
  const hasWeekday = 'preferredWeekday' in raw;
  const hasHour = 'preferredHour' in raw;
  const hasTimezone = 'timezone' in raw;
  const hasAutoSchedule = 'autoSchedule' in raw;

  if (!hasPostsPerWeek && !hasWeekday && !hasHour && !hasTimezone && !hasAutoSchedule) {
    return badRequest('body');
  }

  const db = getDb();
  const existing = await loadRow(actor.account.id, id);
  if (existing === undefined) {
    return notFound();
  }

  // Собираем итоговые настройки: присланные поля + отсутствующие из БД.
  const merged = {
    postsPerWeek: hasPostsPerWeek ? raw.postsPerWeek : existing.posts_per_week,
    preferredWeekday: hasWeekday ? raw.preferredWeekday ?? null : existing.preferred_weekday,
    preferredHour: hasHour ? raw.preferredHour ?? null : existing.preferred_hour,
    timezone: hasTimezone ? raw.timezone : existing.timezone,
  };

  let settings: ScheduleSettings;
  try {
    settings = parseScheduleSettings(merged);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid schedule settings';
    // Определяем первый невалидный ключ для кода ошибки.
    let code = 'body';
    if (hasPostsPerWeek && (typeof raw.postsPerWeek !== 'number' || !Number.isInteger(raw.postsPerWeek))) {
      code = 'postsPerWeek';
    } else if (hasWeekday && raw.preferredWeekday !== null && (typeof raw.preferredWeekday !== 'number' || !Number.isInteger(raw.preferredWeekday))) {
      code = 'preferredWeekday';
    } else if (hasHour && raw.preferredHour !== null && (typeof raw.preferredHour !== 'number' || !Number.isInteger(raw.preferredHour))) {
      code = 'preferredHour';
    } else if (hasTimezone && (typeof raw.timezone !== 'string' || raw.timezone.length === 0)) {
      code = 'timezone';
    }
    return badRequest(code, message);
  }

  const autoSchedule = hasAutoSchedule ? raw.autoSchedule === true : existing.auto_schedule;

  // Сохраняем настройки и autoSchedule.
  await db.$client`
    UPDATE projects SET
      posts_per_week = ${settings.postsPerWeek},
      preferred_weekday = ${settings.preferredWeekday},
      preferred_hour = ${settings.preferredHour},
      timezone = ${settings.timezone},
      auto_schedule = ${autoSchedule},
      updated_at = NOW()
    WHERE id = ${id}
  `;

  // Пересчитываем next_run_at.
  const now = new Date();
  let nextRunAtValue: string | null;

  if (!autoSchedule) {
    // Ручной режим: next_run_at не трогаем.
    nextRunAtValue = existing.next_run_at;
  } else if (existing.next_run_at === null) {
    // Первый слот: считаем от текущего момента.
    nextRunAtValue = firstRunAt(settings, now).toISOString();
    await db.$client`UPDATE projects SET next_run_at = ${nextRunAtValue} WHERE id = ${id}`;
  } else {
    // Есть слот: пересчитываем от slotOrigin(current, now).
    const current = new Date(existing.next_run_at);
    const origin = slotOrigin(current, now);
    nextRunAtValue = nextRunAtFn(slotPlanFrom(settings, origin)).toISOString();
    await db.$client`UPDATE projects SET next_run_at = ${nextRunAtValue} WHERE id = ${id}`;
  }

  return Response.json({
    ok: true,
    nextRunAt: nextRunAtValue,
    settings,
  });
}
