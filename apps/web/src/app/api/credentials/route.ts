/**
 * GET  /api/credentials — список credential'ов аккаунта, только метаданные.
 *
 * Ответ содержит: id, provider, name, scopes, revokedAt, createdAt.
 * `secret` не возвращается никогда — и в SQL его нет.
 *
 * POST /api/credentials — создать credential.
 *
 * Тело: `{ provider: string, name: string, secret: string, scopes?: string[] }`.
 * Секрет шифруется AES-256-GCM и уходит в БД; наружу — только `id`.
 *
 * Ответы:
 *   200 { credentials: [...] } — GET
 *   201 { id }                 — POST
 *   400 { error: 'provider' | 'name' | 'secret' } — битое тело POST
 *   401 { error: 'unauthorized' } — нет сессии
 *   500 — БД/другое
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import {
  addCredential,
  listCredentials,
  parseCredentialCreateBody,
} from '@/lib/credential-vault';

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const credentials = await listCredentials(getDb(), actor.account.id);
  return Response.json({ credentials }, { status: 200 });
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
    return Response.json({ error: 'provider' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Response.json({ error: 'provider' }, { status: 400 });
  }

  const parsed = parseCredentialCreateBody(body as Record<string, unknown>);
  if (!parsed.ok) {
    return Response.json({ error: parsed.field }, { status: 400 });
  }

  const { id } = await addCredential(getDb(), actor.account.id, body as Record<string, unknown>);
  return Response.json({ id }, { status: 201 });
}
