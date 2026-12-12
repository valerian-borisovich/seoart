/**
 * Тесты notifyArticleApproved / notifyArticleDeclined.
 *
 * Транспорт SMTP мокнет: `getMailTransport` из @seoart/agents возвращает
 * объект с sendMail. БД мокнет через fake `db.$client` — тегами SQL-запросов
 * мы не парсим, а просто проверяем, какой массив строк возвращается.
 */

import { describe, expect, it, vi } from 'vitest';
import * as agents from '@seoart/agents';
import type { Db } from '@seoart/db';

import { notifyArticleApproved, notifyArticleDeclined } from './notifications';

const SITE_URL = 'http://localhost:3000';

/**
 * Строит fake db: каждый запрос возвращает следующий элемент очереди.
 * Порядок запросов в notifyArticleApproved:
 *   1. findOwnerEmail → [{ email }]
 *   2. article slug/title → [{ slug, title }]
 *   3. project id → [{ id }]
 */
function fakeDb(
  responses: Array<Array<Record<string, unknown>>>,
): { db: Db; sendMail: ReturnType<typeof vi.fn> } {
  let callIndex = 0;
  const sendMail = vi.fn().mockResolvedValue(undefined);
  const db = {
    $client: (
      _strings: TemplateStringsArray,
      ..._values: unknown[]
    ) => {
      const rows = responses[callIndex] ?? [];
      callIndex += 1;
      return Promise.resolve(rows);
    },
  } as unknown as Db;

  vi.spyOn(agents, 'getMailTransport').mockReturnValue({
    sendMail,
  } as unknown as ReturnType<typeof agents.getMailTransport>);

  return { db, sendMail };
}

function ownerDb() {
  return fakeDb([
    [{ email: 'owner@example.com' }],
    [{ slug: 'my-article', title: 'My Article Title' }],
    [{ id: 'proj-123' }],
  ]);
}

function noOwnerDb() {
  return fakeDb([[]]); // findOwnerEmail → []
}

describe('notifyArticleApproved', () => {
  it('отправляет письмо с slug и ссылкой на статью', async () => {
    const { db, sendMail } = ownerDb();
    await notifyArticleApproved(db, 'art-1', SITE_URL);

    expect(sendMail).toHaveBeenCalledTimes(1);
    const args = (sendMail.mock.calls[0]![0]) as { to: string; subject: string; text: string };
    expect(args.to).toBe('owner@example.com');
    expect(args.subject).toContain('My Article Title');
    expect(args.text).toContain('my-article');
    expect(args.text).toContain('/app/projects/proj-123/articles/art-1');
  });

  it('не бросает при отсутствии владельца', async () => {
    const { db, sendMail } = noOwnerDb();
    await expect(notifyArticleApproved(db, 'art-1', SITE_URL)).resolves.toBeUndefined();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('не бросает при ошибке SMTP', async () => {
    const { db } = ownerDb();
    // Переподменяем sendMail чтобы он кидал
    vi.spyOn(agents, 'getMailTransport').mockReturnValue({
      sendMail: vi.fn().mockRejectedValue(new Error('SMTP connection refused')),
    } as unknown as ReturnType<typeof agents.getMailTransport>);

    await expect(notifyArticleApproved(db, 'art-1', SITE_URL)).resolves.toBeUndefined();
  });

  it('в теме письма есть заголовок', async () => {
    const { db, sendMail } = ownerDb();
    await notifyArticleApproved(db, 'art-1', SITE_URL);
    const args = (sendMail.mock.calls[0]![0]) as { subject: string };
    expect(args.subject).toBe('Article approved: My Article Title');
  });
});

describe('notifyArticleDeclined', () => {
  it('отправляет письмо с причиной и ссылкой', async () => {
    const { db, sendMail } = fakeDb([
      [{ email: 'owner@example.com' }],
      [{ slug: 'bad-article', title: 'Bad Article' }],
      [{ id: 'proj-456' }],
    ]);
    await notifyArticleDeclined(db, 'art-2', 'Content is off-topic', SITE_URL);

    expect(sendMail).toHaveBeenCalledTimes(1);
    const args = (sendMail.mock.calls[0]![0]) as { to: string; subject: string; text: string };
    expect(args.to).toBe('owner@example.com');
    expect(args.subject).toBe('Article declined: Bad Article');
    expect(args.text).toContain('bad-article');
    expect(args.text).toContain('Content is off-topic');
    expect(args.text).toContain('/app/projects/proj-456/articles/art-2');
  });

  it('не бросает при отсутствии владельца', async () => {
    const { db, sendMail } = noOwnerDb();
    await expect(notifyArticleDeclined(db, 'art-2', 'reason', SITE_URL)).resolves.toBeUndefined();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('не бросает при ошибке SMTP', async () => {
    const { db } = fakeDb([
      [{ email: 'owner@example.com' }],
      [{ slug: 's', title: 'T' }],
      [{ id: 'p' }],
    ]);
    vi.spyOn(agents, 'getMailTransport').mockReturnValue({
      sendMail: vi.fn().mockRejectedValue(new Error('SMTP down')),
    } as unknown as ReturnType<typeof agents.getMailTransport>);

    await expect(notifyArticleDeclined(db, 'art-2', 'reason', SITE_URL)).resolves.toBeUndefined();
  });

  it('в тексте есть причина отклонения', async () => {
    const { db, sendMail } = fakeDb([
      [{ email: 'o@x.com' }],
      [{ slug: 'sl', title: 'Ti' }],
      [{ id: 'pr' }],
    ]);
    await notifyArticleDeclined(db, 'art-3', 'Duplicate content', SITE_URL);
    const args = (sendMail.mock.calls[0]![0]) as { text: string };
    expect(args.text).toContain('Duplicate content');
  });
});

describe('templates', () => {
  it('articleApprovedEmail содержит slug и link', () => {
    const { articleApprovedEmail } = agents;
    const msg = articleApprovedEmail({
      articleSlug: 'test-slug',
      articleTitle: 'Test Title',
      link: 'http://localhost:3000/app/projects/1/articles/2',
    });
    expect(msg.subject).toContain('Test Title');
    expect(msg.text).toContain('test-slug');
    expect(msg.text).toContain('http://localhost:3000/app/projects/1/articles/2');
  });

  it('articleDeclinedEmail содержит reason и link', () => {
    const { articleDeclinedEmail } = agents;
    const msg = articleDeclinedEmail({
      articleSlug: 'sl',
      articleTitle: 'Ti',
      reason: 'Too short',
      link: 'http://x/app/projects/1/articles/2',
    });
    expect(msg.subject).toContain('Ti');
    expect(msg.text).toContain('Too short');
    expect(msg.text).toContain('http://x/app/projects/1/articles/2');
  });
});
