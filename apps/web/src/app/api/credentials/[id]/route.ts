/**
 * DELETE /api/credentials/[id] — отозвать credential.
 *
 * Мягкий отзыв: `revoked_at = NOW()`, строка не удаляется.
 * Аудит `revoked` пишется внутри `revokeCredential`.
 *
 * Ответы:
 *   200 { id }                            — отозван
 *   401 { error: 'unauthorized' }         — нет сессии
 *   404 { error: 'not_found' }            — нет такого id в аккаунте
 *   409 { error: 'already_revoked' }      — уже отозван
 *   500 — БД/другое
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { revokeCredential, CredentialError } from '@/lib/credential-vault';

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;

  try {
    await revokeCredential(getDb(), actor.account.id, id);
    return Response.json({ id }, { status: 200 });
  } catch (err) {
    if (err instanceof CredentialError && err.code === 'not_found') {
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (err instanceof CredentialError && err.code === 'already_revoked') {
      return Response.json({ error: 'already_revoked' }, { status: 409 });
    }
    throw err;
  }
}
