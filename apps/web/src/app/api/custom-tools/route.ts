/**
 * GET  /api/custom-tools — список инструментов аккаунта.
 * POST /api/custom-tools — создать инструмент.
 *
 * Тело POST: `{ title, description?, kind, fields, formula?, template? }`.
 * `slug` генерируется из `title` и не принимается от клиента: публичный
 * путь /tools/<slug> обязан быть предсказуемым и не конфликтовать.
 *
 * Ответы:
 *   200 { tools: [...] }   — GET
 *   201 { id, slug }       — POST
 *   400 { error: <code> }  — валидация тела
 *   401 { error: 'unauthorized' }
 *   409 { error: 'slug_taken' } — slug занят другим аккаунтом
 *   500
 */

import { customTools, eq, getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { slugify, validateConfig, type ToolConfig, type ToolKind } from '@/lib/tool-builder';

interface CreateBody {
  title: string;
  description?: string;
  kind: ToolKind;
  fields: Array<{ name: string; label: string; type: 'text' | 'number' }>;
  formula?: string;
  template?: string;
}

function parseBody(body: unknown): { ok: true; value: CreateBody } | { ok: false; code: string } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, code: 'name' };
  }
  const b = body as Record<string, unknown>;

  if (typeof b.title !== 'string' || b.title.trim() === '' || b.title.trim().length > 120) {
    return { ok: false, code: 'name' };
  }
  const title = b.title.trim();

  if (b.description !== undefined && typeof b.description !== 'string') {
    return { ok: false, code: 'name' };
  }
  const description = b.description === undefined ? '' : (b.description as string).slice(0, 300);

  if (b.kind !== 'text' && b.kind !== 'number' && b.kind !== 'calculator') {
    return { ok: false, code: 'kind' };
  }
  const kind = b.kind as ToolKind;

  if (typeof b.fields !== 'object' || b.fields === null || !Array.isArray(b.fields)) {
    return { ok: false, code: 'fields' };
  }
  const rawFields = b.fields as unknown[];
  const fields: CreateBody['fields'] = [];
  for (const item of rawFields) {
    if (typeof item !== 'object' || item === null) {
      return { ok: false, code: 'field_name' };
    }
    const f = item as Record<string, unknown>;
    if (typeof f.name !== 'string' || typeof f.label !== 'string') {
      return { ok: false, code: 'field_name' };
    }
    if (f.type !== 'text' && f.type !== 'number') {
      return { ok: false, code: 'field_type' };
    }
    fields.push({ name: f.name, label: f.label, type: f.type });
  }

  const config: ToolConfig = {
    kind,
    fields,
    formula: typeof b.formula === 'string' ? b.formula : undefined,
    template: typeof b.template === 'string' ? b.template : undefined,
  };
  const validation = validateConfig(config);
  if (!validation.ok) {
    return { ok: false, code: validation.field ?? 'fields' };
  }

  return { ok: true, value: { title, description, kind, fields, formula: config.formula, template: config.template } };
}

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const rows = await getDb()
    .select()
    .from(customTools)
    .where(eq(customTools.accountId, actor.account.id))
    .orderBy(customTools.createdAt);
  const tools = rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    kind: row.kind,
    config: row.config as Record<string, unknown>,
    isPublic: row.isPublic,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  }));
  return Response.json({ tools }, { status: 200 });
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
    return Response.json({ error: 'name' }, { status: 400 });
  }

  const parsed = parseBody(body);
  if (!parsed.ok) {
    return Response.json({ error: parsed.code }, { status: 400 });
  }
  const { title, description, kind, fields, formula, template } = parsed.value;

  const slug = slugify(title);
  const config = {
    fields,
    ...(formula !== undefined ? { formula } : {}),
    ...(template !== undefined ? { template } : {}),
  };

  const db = getDb();
  // Свободный ли slug? Если занят другим аккаунтом — 409.
  const existing = await db
    .select({ id: customTools.id })
    .from(customTools)
    .where(eq(customTools.accountId, actor.account.id))
    .limit(1);
  if (existing.length > 0) {
    const ownerId = (existing[0] as unknown as { id: string }).id;
    if (ownerId !== actor.account.id) {
      return Response.json({ error: 'slug_taken' }, { status: 409 });
    }
    // Свой slug: перезаписать нельзя — 409 тоже (у нас нет UPDATE).
    return Response.json({ error: 'slug_taken' }, { status: 409 });
  }

  const inserted = await db
    .insert(customTools)
    .values({
      accountId: actor.account.id,
      slug,
      title,
      description,
      kind,
      config: config as unknown as Record<string, unknown>,
      isPublic: false,
    })
    .returning({ id: customTools.id, slug: customTools.slug });

  const row = inserted[0];
  if (row === undefined) {
    return new Response('insert failed', { status: 500 });
  }
  return Response.json({ id: row.id, slug: row.slug }, { status: 201 });
}
