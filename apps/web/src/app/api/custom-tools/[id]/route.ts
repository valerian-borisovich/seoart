/**
 * PATCH /api/custom-tools/[id] — переключить публикацию (is_public) и/или
 *        обновить title/description/kind/config.
 * DELETE /api/custom-tools/[id] — удалить инструмент.
 *
 * Тело PATCH: `{ isPublic?: boolean }` и/или поля как в POST (title, kind, ...).
 *   200 { tool } · 400 { error } · 401 · 404 { error: 'not_found' }
 * DELETE: 200 { ok: true } · 401 · 404
 */

import { and, customTools, eq, getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { validateConfig, type ToolConfig, type ToolKind } from '@/lib/tool-builder';

interface PatchBody {
  isPublic?: boolean;
  title?: string;
  description?: string;
  kind?: ToolKind;
  fields?: Array<{ name: string; label: string; type: 'text' | 'number' }>;
  formula?: string;
  template?: string;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;
  const db = getDb();

  const existing = await db
    .select()
    .from(customTools)
    .where(and(eq(customTools.id, id), eq(customTools.accountId, actor.account.id)))
    .limit(1);

  const current = existing[0];
  if (current === undefined) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'name' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Response.json({ error: 'name' }, { status: 400 });
  }
  const b = body as Record<string, unknown>;
  const patch: PatchBody = {};

  if (b.isPublic !== undefined) {
    if (typeof b.isPublic !== 'boolean') {
      return Response.json({ error: 'kind' }, { status: 400 });
    }
    patch.isPublic = b.isPublic;
  }
  if (b.title !== undefined) {
    if (typeof b.title !== 'string' || b.title.trim() === '' || b.title.trim().length > 120) {
      return Response.json({ error: 'name' }, { status: 400 });
    }
    patch.title = b.title.trim();
  }
  if (b.description !== undefined) {
    if (typeof b.description !== 'string') {
      return Response.json({ error: 'name' }, { status: 400 });
    }
    patch.description = b.description.slice(0, 300);
  }
  if (b.kind !== undefined) {
    if (b.kind !== 'text' && b.kind !== 'number' && b.kind !== 'calculator') {
      return Response.json({ error: 'kind' }, { status: 400 });
    }
    patch.kind = b.kind;
  }
  if (b.fields !== undefined) {
    if (!Array.isArray(b.fields)) {
      return Response.json({ error: 'fields' }, { status: 400 });
    }
    patch.fields = b.fields as PatchBody['fields'];
  }
  if (b.formula !== undefined && typeof b.formula !== 'string') {
    return Response.json({ error: 'formula_required' }, { status: 400 });
  }
  if (b.template !== undefined && typeof b.template !== 'string') {
    return Response.json({ error: 'template_required' }, { status: 400 });
  }

  // Если меняем конфиг целиком — валидируем результат.
  if (patch.fields !== undefined || patch.kind !== undefined || patch.formula !== undefined || patch.template !== undefined) {
    const merged: ToolConfig = {
      kind: patch.kind ?? (current.kind as ToolKind),
      fields: patch.fields ?? (current.config as ToolConfig).fields,
      formula: patch.formula !== undefined ? patch.formula : (current.config as ToolConfig).formula,
      template: patch.template !== undefined ? patch.template : (current.config as ToolConfig).template,
    };
    const validation = validateConfig(merged);
    if (!validation.ok) {
      return Response.json({ error: validation.field ?? 'fields' }, { status: 400 });
    }
  }

  const updates: Record<string, unknown> = {};
  if (patch.isPublic !== undefined) updates.isPublic = patch.isPublic;
  if (patch.title !== undefined) updates.title = patch.title;
  if (patch.description !== undefined) updates.description = patch.description;
  if (patch.kind !== undefined) updates.kind = patch.kind;
  if (patch.fields !== undefined || patch.formula !== undefined || patch.template !== undefined) {
    updates.config = {
      fields: patch.fields ?? (current.config as ToolConfig).fields,
      formula: patch.formula !== undefined ? patch.formula : (current.config as ToolConfig).formula,
      template: patch.template !== undefined ? patch.template : (current.config as ToolConfig).template,
    };
  }

  const updated = await db
    .update(customTools)
    .set(updates as never)
    .where(and(eq(customTools.id, id), eq(customTools.accountId, actor.account.id)))
    .returning();

  const row = updated[0];
  if (row === undefined) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  return Response.json({ tool: serialize(row) }, { status: 200 });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;
  const db = getDb();
  const deleted = await db
    .delete(customTools)
    .where(and(eq(customTools.id, id), eq(customTools.accountId, actor.account.id)))
    .returning({ id: customTools.id });
  if (deleted.length === 0) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  return Response.json({ ok: true }, { status: 200 });
}

function serialize(row: (typeof customTools.$inferSelect)): Record<string, unknown> {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    kind: row.kind,
    config: row.config as Record<string, unknown>,
    isPublic: row.isPublic,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}
