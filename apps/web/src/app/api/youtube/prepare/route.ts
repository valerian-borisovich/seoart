/**
 * POST /api/youtube/prepare
 *
 * Тело: `{ projectId: string, videoUrl: string }`.
 *
 * 1. Только свой проект: чужой → 404 (как в `/api/headlines`).
 * 2. Разобрать URL: не youtube → 400 `video_url`.
 * 3. Отобрать метаданные (oEmbed) + наличие субтитров (timedtext, best effort).
 *    Внешний сервис не отвечает / таймаут / битый JSON → 502 `youtube_upstream`.
 * 4. Создать headline: `source='api'` (НЕ 'generated' — иначе generated
 *    headlines помечаются `is_news=true` и видео превратится в новость),
 *    `status='planned'`, `scheduled_for=now`.
 *
 * Ответы:
 *   201 { id, title, hasTranscript }
 *   400 { error: 'video_url' | 'project' | 'title_empty' | 'title_short' | 'title_long' }
 *   401 { error: 'unauthorized' }
 *   404 { error: 'notFound' }
 *   502 { error: 'youtube_upstream' }
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { isUuid, validateTitle } from '@/lib/headlines';
import { buildAngle, fetchVideoInfo, parseYoutubeUrl, YoutubeFetchError } from '@/lib/youtube';

interface InsertResult {
  id: string;
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'video_url' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return Response.json({ error: 'video_url' }, { status: 400 });
  }
  const fields = body as Record<string, unknown>;

  const projectId = typeof fields.projectId === 'string' ? fields.projectId.trim() : '';
  if (!isUuid(projectId)) {
    return Response.json({ error: 'project' }, { status: 400 });
  }

  const videoUrl = typeof fields.videoUrl === 'string' ? fields.videoUrl : '';
  const parsed = parseYoutubeUrl(videoUrl);
  if (parsed.ok === false) {
    return Response.json({ error: 'video_url' }, { status: 400 });
  }

  const db = getDb();
  const projectRows: Array<{ id: string }> = await db.$client`
    SELECT id FROM projects WHERE id = ${projectId} AND account_id = ${actor.account.id}
    LIMIT 1
  `;
  if (projectRows[0] === undefined) {
    return Response.json({ error: 'notFound' }, { status: 404 });
  }

  let info;
  try {
    info = await fetchVideoInfo(parsed.videoId);
  } catch (err) {
    if (err instanceof YoutubeFetchError) {
      return Response.json({ error: 'youtube_upstream' }, { status: 502 });
    }
    throw err;
  }

  const titleVerdict = validateTitle(info.title);
  if (titleVerdict.ok === false) {
    return Response.json({ error: titleVerdict.error }, { status: 400 });
  }

  const angle = buildAngle({ videoUrl: videoUrl.trim(), hasTranscript: info.hasTranscript, author: info.author });
  const now = new Date();

  const inserted: InsertResult[] = await db.$client`
    INSERT INTO headlines (project_id, title, angle, source, scheduled_for, status)
    VALUES (${projectId}, ${titleVerdict.value}, ${angle}, 'api', ${now.toISOString()}, 'planned')
    RETURNING id
  `;
  const id = inserted[0]?.id;
  if (id === undefined) {
    return Response.json({ error: 'title_empty' }, { status: 500 });
  }

  return Response.json(
    { id, title: titleVerdict.value, hasTranscript: info.hasTranscript },
    { status: 201 },
  );
}
