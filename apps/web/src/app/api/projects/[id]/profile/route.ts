/**
 * GET   /api/projects/[id]/profile — профиль сайта: шесть полей, из которых
 *                                       агент формирует темы и заголовки.
 * PATCH /api/projects/[id]/profile — сохранить поля формы настроек.
 *
 * Проект всегда проверяется по account_id: чужой проект неотличим от
 * несуществующего — оба дают 404, детали не раскрываем. Идентификатор из пути
 * сначала проверяется на форму uuid: иначе Postgres упал бы на
 * «invalid input syntax» и вернул 500 вместо честного 404.
 *
 * GET ответы:
 *   200 { profile }   — значения полей, пустые — null
 *   401 { error }     — нет сессии
 *   404 { error }     — проекта нет или он чужой
 *
 * PATCH ответы:
 *   200 { profile }   — актуальные значения после записи
 *   400 { error }     — body | <поле>_too_long | <поле>_invalid
 *   401 { error }     — нет сессии
 *   404 { error }     — проекта нет или он чужой
 *
 * Тело PATCH: любое подмножество шести полей строками (или null). Пустая
 * строка очищает поле, отсутствующий ключ остаётся как было. Разбор и лимиты
 * — в `parseProfileFields`, там же тесты без БД.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import {
  PROFILE_FIELD_KEYS,
  parseProfileFields,
  type ProfileValues,
} from '@/lib/profile-copy';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Строка таблицы projects глазами роута: колонки переименованы в aliase'ах. */
interface Row extends ProfileValues {
  id: string;
}

function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}

function notFound(): Response {
  return Response.json({ error: 'notFound' }, { status: 404 });
}

function badRequest(code: string): Response {
  return Response.json({ error: code }, { status: 400 });
}

/** Значение профиля для клиента: id в ответ не отдаём, он и так в URL. */
function profilePayload(row: Row): ProfileValues {
  const values: Record<string, string | null> = {};
  for (const key of PROFILE_FIELD_KEYS) {
    values[key] = row[key];
  }
  return values as ProfileValues;
}

/** Профиль проекта этого аккаунта — или `undefined`, если проект чужой. */
async function loadProfile(actorId: string, id: string): Promise<Row | undefined> {
  // Aliase'ы обязательны: без них postgres.js вернул бы ключи profile_summary
  // и т. п., а `Row` обещает camelCase — молчаливые undefined в JSON-ответе
  // было бы нечем поймать.
  const rows: Row[] = await getDb().$client`
    SELECT id,
           profile_summary AS "summary",
           blog_theme AS "blogTheme",
           key_features AS "keyFeatures",
           pricing_notes AS "pricingNotes",
           faq_notes AS "faqNotes",
           target_audience AS "targetAudience"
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

  const row = await loadProfile(actor.account.id, id);
  if (row === undefined) {
    return notFound();
  }

  return Response.json({ profile: profilePayload(row) });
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

  const parsed = parseProfileFields(body as Record<string, unknown>);
  if (!parsed.ok) {
    return badRequest(parsed.error);
  }

  const db = getDb();
  const existing = await loadProfile(actor.account.id, id);
  if (existing === undefined) {
    return notFound();
  }

  const patch = parsed.patch;
  const hasChanges = PROFILE_FIELD_KEYS.some((key) => key in patch);
  if (hasChanges) {
    // Одно предложение вместо шести: «не присылали» выражено условием CASE,
    // поэтому отсутствующее поле остаётся прежним, а null его очищает. Имена
    // колонок статические — пользовательские данные идут только в параметры.
    // updated_at правим руками: триггера в базе нет, а drizzle-овский
    // $onUpdate работает лишь через query API, который тут не используется.
    await db.$client`
      UPDATE projects SET
        profile_summary = CASE WHEN ${'summary' in patch}::boolean THEN ${patch.summary ?? null} ELSE profile_summary END,
        blog_theme = CASE WHEN ${'blogTheme' in patch}::boolean THEN ${patch.blogTheme ?? null} ELSE blog_theme END,
        key_features = CASE WHEN ${'keyFeatures' in patch}::boolean THEN ${patch.keyFeatures ?? null} ELSE key_features END,
        pricing_notes = CASE WHEN ${'pricingNotes' in patch}::boolean THEN ${patch.pricingNotes ?? null} ELSE pricing_notes END,
        faq_notes = CASE WHEN ${'faqNotes' in patch}::boolean THEN ${patch.faqNotes ?? null} ELSE faq_notes END,
        target_audience = CASE WHEN ${'targetAudience' in patch}::boolean THEN ${patch.targetAudience ?? null} ELSE target_audience END,
        updated_at = NOW()
      WHERE id = ${id}
    `;
  }

  const row = await loadProfile(actor.account.id, id);
  if (row === undefined) {
    return notFound();
  }

  return Response.json({ profile: profilePayload(row) });
}
