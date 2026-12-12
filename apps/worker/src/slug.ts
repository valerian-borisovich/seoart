/**
 * Slug статьи: читаемая часть URL (`/blog/kak-vybrat-kofemolku`).
 *
 * Правила (CONTEXT.md, «Article»): slug создаётся один раз при появлении
 * статьи и больше не меняется — перегенерация даёт новую `article_version`
 * с тем же адресом. Поэтому slug строим из заголовка идеи, проверяем по
 * `SLUG_PATTERN` и сверяем с уже занятыми адресами этого проекта.
 *
 * Транслитерацию и санитайз берём у `slugify` из `@seoart/agents` — тот же
 * алгоритм, что у имён файлов обложек: два разных slug'а из одного заголовка
 * («в адресе» и «в хранилище») были бы сюрпризом для клиента.
 */

import { slugify } from '@seoart/agents';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '@seoart/shared';

/** Запасной slug: заголовок без латиницы и цифр («???») даёт пустую строку. */
export const SLUG_FALLBACK = 'article';

/** Сколько вариантов уникальности перебрать, прежде чем сдаться. */
const UNIQUE_SLUG_ATTEMPTS = 1000;

/**
 * Заголовок → slug: транслит, строчные, дефисы. Пустой результат заменяется
 * на `SLUG_FALLBACK`, чтобы в UNIQUE-индекс `articles (project_id, slug)`
 * не попадала пустая строка.
 */
export function slugifyTitle(title: string, maxLength: number = SLUG_MAX_LENGTH): string {
  const budget = Number.isFinite(maxLength) ? Math.max(3, Math.trunc(maxLength)) : SLUG_MAX_LENGTH;
  const base = slugify(title, budget);
  return base === '' ? SLUG_FALLBACK : base;
}

/**
 * Свободный slug: к занятому основанию добавляется счётчик (`-2`, `-3`, …).
 *
 * Уникальность считается в рамках проекта (уникален индекс, а не строка),
 * поэтому список занятых передаёт вызывающий код. Длина готового значения
 * не превышает `maxLength`: счётчик режет основание, а не наоборот.
 */
export function uniqueSlug(
  base: string,
  taken: Iterable<string>,
  maxLength: number = SLUG_MAX_LENGTH,
): string {
  const occupied = new Set(taken);
  const normalized = slugifyTitle(base, maxLength);
  if (!occupied.has(normalized)) {
    return normalized;
  }

  for (let suffix = 2; suffix <= UNIQUE_SLUG_ATTEMPTS + 1; suffix += 1) {
    const label = `-${suffix}`;
    const stem = normalized.slice(0, Math.max(0, maxLength - label.length));
    const candidate = `${stem}${label}`;
    if (SLUG_PATTERN.test(candidate) && !occupied.has(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Не удалось построить уникальный slug для «${base}»`);
}

/**
 * Путь статьи на сайте клиента: `blogBasePath` + slug. Нужен шагу
 * `internal-links`, чтобы он не поставил ссылку на саму себя.
 */
export function articlePath(slug: string, blogBasePath: string): string {
  const base = blogBasePath.replace(/\/+$/, '');
  const trimmed = slug.replace(/^\/+/, '');
  return `/${base}/${trimmed}`.replace(/\/{2,}/g, '/');
}
