import type { Metadata } from 'next';

import { and, customTools, eq, getDb } from '@seobot/db';
import { getLocale } from '@/lib/i18n';
import { getToolStudioCopy } from '@/lib/tool-copy';
import { requireActor } from '@/lib/session';

import { ToolsStudioClient } from './tools-studio-client';

/** Строки custom_tools для передачи в клиент. */
interface Row {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly kind: string;
  readonly config: unknown;
  readonly isPublic: boolean;
  readonly createdAt: string;
}

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale();
  return { title: getToolStudioCopy(locale).heading };
}

// Список зависит от состояния БД — за каждый запрос.

export const instant = false;

export default async function ToolsStudioPage(): Promise<React.ReactNode> {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getToolStudioCopy(locale);

  const rows = await getDb()
    .select()
    .from(customTools)
    .where(and(eq(customTools.accountId, actor.account.id)))
    .orderBy(customTools.createdAt);

  const tools: Row[] = rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    description: r.description,
    kind: r.kind,
    config: r.config,
    isPublic: r.isPublic,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
  }));

  return <ToolsStudioClient initial={tools} copy={copy} />;;
}
