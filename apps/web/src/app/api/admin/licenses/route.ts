/**
 * GET /api/admin/licenses — список лицензий.
 *
 * Права и коды — как у `POST /api/admin/licenses`: роль `admin`, иначе 401/403.
 * Ответ: 200 `{ licenses: LicenseView[] }`.
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import {
  errorBodyOf,
  issueLicense,
  loadLicensesForAdmin,
  parseLicenseCommand,
} from '@/lib/admin-data';
import { sqlOf } from '@/lib/billing';

export async function GET(): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (actor.user.role !== 'admin') {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }

  const licenses = await loadLicensesForAdmin(sqlOf(getDb()));
  return Response.json({ licenses }, { status: 200 });
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (actor.user.role !== 'admin') {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'body' }, { status: 400 });
  }

  const parsed = parseLicenseCommand(body);
  if (!parsed.ok) {
    return Response.json(errorBodyOf(parsed), { status: 400 });
  }

  const result = await issueLicense(sqlOf(getDb()), parsed.value, actor.user.id);

  if (result.kind === 'noAccount') {
    return Response.json({ error: 'notFound', field: 'accountId' }, { status: 404 });
  }
  if (result.kind === 'planNotFound') {
    return Response.json({ error: 'notFound', field: 'planId' }, { status: 404 });
  }
  if (result.kind === 'duplicate') {
    return Response.json(
      { error: 'duplicate', providerRef: result.providerRef },
      { status: 409 },
    );
  }

  return Response.json(
    {
      license: result.subscription,
      transaction: result.transaction,
      credits: result.credits,
      balance: result.balance,
    },
    { status: 200 },
  );
}
