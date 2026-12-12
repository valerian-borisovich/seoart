import Link from 'next/link';

import { getDictionary } from '@/lib/i18n';

/**
 * Экран отказа по роли: его рисует Next, когда серверный компонент зовёт
 * `forbidden()`. Ответ уходит со статусом 403.
 *
 * Локаль читаем из той же cookie: отказ тоже читает человек, а не машина.
 */
export default async function Forbidden() {
  const dictionary = await getDictionary();

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-6">
      <section className="space-y-3">
        <h1 className="text-title font-semibold tracking-tight">
          {dictionary.auth.admin.forbiddenTitle}
        </h1>
        <p className="text-secondary">{dictionary.auth.admin.forbiddenBody}</p>
      </section>

      <p className="text-item-body text-tertiary">
        <Link href="/app" className="font-medium text-primary underline">
          {dictionary.auth.admin.backToApp}
        </Link>
      </p>
    </div>
  );
}
