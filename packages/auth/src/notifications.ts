/**
 * Уведомления владельцу проекта о статусе статьи (одобрение / отклонение).
 *
 * Письмо не роняет запрос: любые ошибки SMTP и «нет владельца» логируются
 * и заглатываются — статус статьи уже записан, уведомление — «приятно иметь».
 */

import type { Db } from '@seoart/db';
import { articleApprovedEmail, articleDeclinedEmail } from '@seoart/agents';

/**
 * Находит email владельца проекта, к которому относится статья.
 * Владелец — user с role='owner' в том же account, что и проект.
 * Возвращает null, если владельца нет (нормальная ситуация: проект без owner).
 */
async function findOwnerEmail(db: Db, articleId: string): Promise<string | null> {
  const rows = (await db.$client`
    SELECT u.email
    FROM articles a
    JOIN projects p ON p.id = a.project_id
    JOIN accounts acc ON acc.id = p.account_id
    JOIN users u ON u.account_id = acc.id
    WHERE a.id = ${articleId}
      AND u.role = 'owner'
    LIMIT 1
  `) as unknown as Array<{ email: string }>;

  return rows[0]?.email ?? null;
}

/**
 * Отправляет письмо «статья одобрена» владельцу проекта.
 * Не бросает исключений: SMTP-ошибки и «нет владельца» логируются.
 *
 * @param db — подключение к БД.
 * @param articleId — id одобренной статьи.
 * @param siteUrl — базовый URL приложения (для ссылки на статью).
 */
export async function notifyArticleApproved(
  db: Db,
  articleId: string,
  siteUrl: string,
): Promise<void> {
  try {
    const email = await findOwnerEmail(db, articleId);
    if (email === null) {
      return; // нет владельца — тихо
    }

    const articleRows = (await db.$client`
      SELECT a.slug, a.title
      FROM articles a WHERE a.id = ${articleId}
    `) as unknown as Array<{ slug: string; title: string }>;
    const article = articleRows[0];
    if (article === undefined) {
      return; // статьи нет (должно быть невозможно, но не бросаем)
    }

    const projectRows = (await db.$client`
      SELECT p.id FROM projects p
      JOIN articles a ON a.project_id = p.id WHERE a.id = ${articleId}
    `) as unknown as Array<{ id: string }>;
    const projectId = projectRows[0]?.id;
    if (projectId === undefined) {
      return;
    }

    const link = `${siteUrl.replace(/\/$/, '')}/app/projects/${projectId}/articles/${articleId}`;

    // Отправляет письмо; транспорт сам знает MAIL_FROM из env.
    await sendMailSafe(email, articleApprovedEmail({
      articleSlug: article.slug,
      articleTitle: article.title,
      link,
    }));
  } catch (err) {
    console.error('notify-article-approved failed', err instanceof Error ? err.message : err);
  }
}

/**
 * Отправляет письмо «статья отклонена» владельцу проекта.
 * Не бросает исключений.
 *
 * @param db — подключение к БД.
 * @param articleId — id отклонённой статьи.
 * @param reason — причина отклонения (показывается в письме).
 * @param siteUrl — базовый URL приложения.
 */
export async function notifyArticleDeclined(
  db: Db,
  articleId: string,
  reason: string,
  siteUrl: string,
): Promise<void> {
  try {
    const email = await findOwnerEmail(db, articleId);
    if (email === null) {
      return;
    }

    const articleRows = (await db.$client`
      SELECT a.slug, a.title
      FROM articles a WHERE a.id = ${articleId}
    `) as unknown as Array<{ slug: string; title: string }>;
    const article = articleRows[0];
    if (article === undefined) {
      return;
    }

    const projectRows = (await db.$client`
      SELECT p.id FROM projects p
      JOIN articles a ON a.project_id = p.id WHERE a.id = ${articleId}
    `) as unknown as Array<{ id: string }>;
    const projectId = projectRows[0]?.id;
    if (projectId === undefined) {
      return;
    }

    const link = `${siteUrl.replace(/\/$/, '')}/app/projects/${projectId}/articles/${articleId}`;

    await sendMailSafe(email, articleDeclinedEmail({
      articleSlug: article.slug,
      articleTitle: article.title,
      reason,
      link,
    }));
  } catch (err) {
    console.error('notify-article-declined failed', err instanceof Error ? err.message : err);
  }
}

// ─── Внутренние helpers ────────────────────────────────────────────────────────

/**
 * Отправляет письмо, перехватывая любые ошибки транспорта.
 * Вынесено в отдельную функцию, чтобы тесты могли подменить её.
 */
async function sendMailSafe(
  to: string,
  template: { readonly subject: string; readonly text: string; readonly html: string },
): Promise<void> {
  // Используем getMailTransport напрямую — это единственный способ отправить
  // произвольный шаблон (send.ts имеет только фиксированные шаблонные функции).
  const { getMailTransport } = await import('@seoart/agents');
  const { getEnv } = await import('@seoart/shared');
  await getMailTransport().sendMail({
    from: getEnv().MAIL_FROM,
    to,
    ...template,
  });
}
