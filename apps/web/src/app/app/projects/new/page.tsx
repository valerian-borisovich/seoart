import type { Metadata } from 'next';

import { getDictionary } from '@/lib/i18n';
import { requireActor } from '@/lib/session';
import { ProjectForm } from '@/components/project-form';

export async function generateMetadata(): Promise<Metadata> {
  const dictionary = await getDictionary();
  return {
    title: `${dictionary.auth.projects.formHeading} · ${dictionary.product.name}`,
  };
}

// Страница живёт на каждый запрос: контент зависит от cookie, заготавливать
// на сборке нечего.
export const instant = false;

/**
 * Форма «добавить сайт». Страница — серверная: заголовок и подводку берёт из
 * словаря, сам `ProjectForm` — клиентский (fetch + роутер).
 */
export default async function NewProjectPage() {
  // requireActor: без сессии — редирект на /login.
  await requireActor();
  const dictionary = await getDictionary();

  return (
    <>
      <section className="space-y-3">
        <h1 className="text-title">{dictionary.auth.projects.formHeading}</h1>
        <p className="max-w-(--measure) text-body text-secondary">{dictionary.auth.projects.formLead}</p>
      </section>

      {/* Колонка формы уже каркаса: три поля на всю ширину 1024 px читаются
          плохо, поэтому узкая колонка остаётся — как в `AuthShell`. */}
      <div className="max-w-md">
        <ProjectForm dictionary={dictionary} />
      </div>
    </>
  );
}
