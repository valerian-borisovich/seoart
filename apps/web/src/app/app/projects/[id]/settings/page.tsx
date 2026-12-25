import type { Metadata } from 'next';
import Link from 'next/link';

import { getDb } from '@seoart/db';
import { getLocale } from '@/lib/i18n';
import { getProfileCopy, type ProfileValues } from '@/lib/profile-copy';
import { getScheduleCopy } from '@/lib/schedule-copy';
import { getCurrentActor, requireActor } from '@/lib/session';

import { ProfileClient } from './profile-client';
import { ScheduleClient } from './schedule-client';

/** Строка таблицы projects: в SELECT колонки переименованы алиасами в camelCase. */
interface Row extends ProfileValues {
  id: string;
  name: string;
  url: string;
  posts_per_week: number;
  preferred_weekday: number | null;
  preferred_hour: number | null;
  timezone: string;
  auto_schedule: boolean;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const locale = await getLocale();
  const copy = getProfileCopy(locale);
  const { id } = await params;
  // Тот же контроль доступа, что у самой страницы: актор + `account_id`.
  // Иначе `<title>` страницы настроек выдавал название чужого проекта любому,
  // у кого есть id, — имя утекало наружу даже при «не найденном» проекте на
  // самой странице. Чужому и анониму — общий заголовок без имени: `requireActor`
  // здесь не годится, он уронил бы metadata редиректом на /login (редирект
  // делает сама страница).
  const actor = await getCurrentActor();
  const rows: Array<{ name: string }> =
    actor === null
      ? []
      : await getDb().$client`
    SELECT name FROM projects WHERE id = ${id} AND account_id = ${actor.account.id} LIMIT 1
  `;
  const name = rows[0]?.name;
  return { title: (name ? `${name} · ` : '') + copy.heading };
}

// Данные зависят от cookie и от состояния БД — страница за каждый запрос.
export const instant = false;

/**
 * Настройки одного проекта: профиль сайта (Summary, Blog Theme, Key Features,
 * Pricing, FAQ, Target Audience). Из этих полей шаг ideation берёт темы и углы
 * подачи, поэтому страница и существует — дать агенту то, что краулер с сайта
 * не вытащит.
 *
 * Значения приходят с сервера (первое заполнение формы без запроса к API),
 * дальше клиент работает только через PATCH `/api/projects/:id/profile`.
 */
export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const actor = await requireActor();
  const locale = await getLocale();
  const copy = getProfileCopy(locale);
  const { id } = await params;

  const rows: Row[] = await getDb().$client`
    SELECT id,
           name,
           url,
           profile_summary AS "summary",
           blog_theme AS "blogTheme",
           key_features AS "keyFeatures",
           pricing_notes AS "pricingNotes",
           faq_notes AS "faqNotes",
           target_audience AS "targetAudience",
           posts_per_week,
           preferred_weekday,
           preferred_hour,
           timezone,
           auto_schedule
    FROM projects
    WHERE id = ${id} AND account_id = ${actor.account.id}
    LIMIT 1
  `;
  const project = rows[0];

  if (project === undefined) {
    return (
      <div className="space-y-4">
        <p className="text-secondary">{copy.projectNotFound}</p>
        <Link href="/app" className="text-control text-secondary underline hover:text-primary">
          {copy.backCta}
        </Link>
      </div>
    );
  }

  const initial: ProfileValues = {
    summary: project.summary,
    blogTheme: project.blogTheme,
    keyFeatures: project.keyFeatures,
    pricingNotes: project.pricingNotes,
    faqNotes: project.faqNotes,
    targetAudience: project.targetAudience,
  };

  const scheduleCopy = getScheduleCopy(locale);
  const scheduleInitial = {
    postsPerWeek: project.posts_per_week,
    preferredWeekday: project.preferred_weekday,
    preferredHour: project.preferred_hour,
    timezone: project.timezone,
    autoSchedule: project.auto_schedule,
  };

  return (
    <>
      <div>
        <Link
          href={`/app/projects/${project.id}`}
          className="text-control text-secondary underline hover:text-primary"
        >
          {copy.backCta}
        </Link>
      </div>

      <header className="space-y-3">
        <h1 className="text-title">
          {copy.heading}: <span className="text-tertiary">{project.name}</span>
        </h1>
        <p className="max-w-(--measure) text-body text-secondary">{project.url}</p>
        <p className="max-w-(--measure) text-caption text-secondary">{copy.lead}</p>
      </header>

      <ProfileClient projectId={project.id} copy={copy} initial={initial} />

      <section className="space-y-4 border-t border-subtle pt-8">
        <h2 className="text-item-title">
          {scheduleCopy.heading}
        </h2>
        <p className="max-w-(--measure) text-caption text-secondary">{scheduleCopy.lead}</p>
        <ScheduleClient
          projectId={project.id}
          copy={scheduleCopy}
          initial={scheduleInitial}
          locale={locale}
        />
      </section>
    </>
  );
}
