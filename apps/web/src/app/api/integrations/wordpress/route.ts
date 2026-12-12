/**
 * POST /api/integrations/wordpress — опубликовать статью в WordPress.
 *
 * Тело: `{ articleId: string, credentialId: string, siteUrl: string }`.
 *
 * Статья и credential должны принадлежать аккаунту текущего пользователя;
 * иначе 404. Credential.provider обязан быть `wordpress`, иначе 400.
 * Credential не должен быть revoked, иначе 409.
 *
 * Ответы:
 *   200 { ok: true, remoteId, link }
 *   400 { error: 'bad_provider' | 'url' | 'bad_body' }
 *   401 { error: 'unauthorized' }
 *   404 { error: 'not_found' }
 *   409 { error: 'revoked' }
 *   502 { error: 'wp_auth' | 'timeout' | 'network' | 'wp_http_*' }
 */

import { getDb } from '@seoart/db';
import { getCurrentActor } from '@/lib/session';
import { CredentialError, decryptCredential } from '@/lib/credential-vault';
import { publishToWordPress, validateSiteUrl } from '@/lib/cms-wordpress';

/**
 * Ищем статью + версию (html, meta) аккаунта.
 * Возвращает `null` — статьи нет или не в аккаунте.
 */
async function findArticleForAccount(
  accountId: string,
  articleId: string,
): Promise<{
  slug: string;
  title: string;
  html: string;
  metaDescription: string;
} | null> {
  const db = getDb();
  const rows: Array<{
    a_slug: string;
    a_title: string;
    v_html: string | null;
    v_meta_description: string | null;
  }> = await db.$client`
    SELECT a.slug AS a_slug,
           a.title AS a_title,
           v.html AS v_html,
           v.meta_description AS v_meta_description
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    LEFT JOIN article_versions v ON v.id = a.current_version_id
    WHERE a.id = ${articleId} AND p.account_id = ${accountId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row === undefined) {
    return null;
  }
  return {
    slug: row.a_slug,
    title: row.a_title,
    html: row.v_html ?? '',
    metaDescription: row.v_meta_description ?? '',
  };
}

/**
 * Проверим, что credential с данным id принадлежит аккаунту,
 * не отозван и имеет provider = 'wordpress'.
 * Бросает CredentialError с кодом not_found / revoked / bad_provider.
 */
async function checkCredential(accountId: string, credentialId: string): Promise<void> {
  const db = getDb();
  const rows: Array<{ provider: string; revoked_at: Date | string | null }> =
    await db.$client`
      SELECT provider, revoked_at
      FROM credential_vault
      WHERE id = ${credentialId} AND account_id = ${accountId}
      LIMIT 1
    `;
  const row = rows[0];
  if (row === undefined) {
    throw new CredentialError('not_found', 'credential not found for account');
  }
  if (row.revoked_at !== null) {
    throw new CredentialError('revoked', 'credential is revoked');
  }
  if (row.provider !== 'wordpress') {
    throw new CredentialError(
      'bad_provider',
      `credential provider is '${row.provider}', expected 'wordpress'`,
    );
  }
}

export async function POST(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  if (actor === null) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  // ── Тело ──────────────────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('bad body');
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'bad_body' }, { status: 400 });
  }

  const articleId: unknown = body.articleId;
  const credentialId: unknown = body.credentialId;
  const siteUrl: unknown = body.siteUrl;

  if (
    typeof articleId !== 'string' || articleId === '' ||
    typeof credentialId !== 'string' || credentialId === '' ||
    typeof siteUrl !== 'string' || siteUrl === ''
  ) {
    return Response.json({ error: 'bad_body' }, { status: 400 });
  }

  // ── SSRF: только публичные http(s) ────────────────────────────────────────
  const urlError = validateSiteUrl(siteUrl);
  if (urlError !== null) {
    return Response.json({ error: 'url' }, { status: 400 });
  }

  // ── Статья в аккаунте? ────────────────────────────────────────────────────
  const article = await findArticleForAccount(actor.account.id, articleId);
  if (article === null) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }

  // ── Credential: provider = wordpress, не отозван, в аккаунте ──────────────
  try {
    await checkCredential(actor.account.id, credentialId);
    const token = await decryptCredential(getDb(), actor.account.id, credentialId);

    // ── Публикация ──────────────────────────────────────────────────────────
    const result = await publishToWordPress({
      siteUrl,
      token,
      article,
    });

    if (!result.ok) {
      // Все коды ошибок из publishToWordPress → 502 (Bad Gateway).
      return Response.json({ error: result.code }, { status: 502 });
    }

    return Response.json(
      { ok: true, remoteId: result.remoteId, link: result.link },
      { status: 200 },
    );
  } catch (err) {
    if (err instanceof CredentialError) {
      if (err.code === 'not_found') {
        return Response.json({ error: 'not_found' }, { status: 404 });
      }
      if (err.code === 'revoked') {
        return Response.json({ error: 'revoked' }, { status: 409 });
      }
      if (err.code === 'bad_provider') {
        return Response.json({ error: 'bad_provider' }, { status: 400 });
      }
    }
    throw err;
  }
}
