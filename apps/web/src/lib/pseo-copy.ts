/**
 * Тексты раздела /pseo — отдельно от основного i18n, как /tools:
 * добавляется параллельно с другими фичами и не должен конфликтовать
 * с правками словаря в `i18n/ru.ts`/`en.ts`.
 */

export type PseoLocale = 'en' | 'ru';

export interface PseoCopy {
  readonly heading: string;
  readonly subheading: string;
  readonly newTemplate: string;
  readonly fields: {
    readonly name: string;
    readonly namePlaceholder: string;
    readonly project: string;
    readonly template: string;
    readonly templatePlaceholder: string;
    readonly rows: string;
    readonly rowsPlaceholder: string;
    readonly create: string;
    readonly created: string;
  };
  readonly list: {
    readonly empty: string;
    readonly rows: (count: number) => string;
    readonly kind: string;
    readonly kindArticle: string;
    readonly kindNews: string;
    readonly generate: string;
    readonly delete: string;
    readonly generated: (count: number) => string;
    readonly error: string;
    readonly noCredits: string;
    readonly deleted: string;
  };
  readonly hints: {
    readonly placeholders: string;
    readonly rowsFormat: string;
  };
}

export const pseoCopy: Record<PseoLocale, PseoCopy> = {
  en: {
    heading: 'pSEO pages',
    subheading:
      'Define a page template with {{placeholders}} and paste data rows — every row becomes a draft article in review, published only after you approve it. Each page costs 1 credit.',
    newTemplate: 'New template',
    fields: {
      name: 'Name',
      namePlaceholder: 'e.g. “Best {category} in {city}”',
      project: 'Project',
      template: 'Page template',
      templatePlaceholder: 'Best {{category}} in {{city}} — …',
      rows: 'Data rows',
      rowsPlaceholder: 'city,category\nMoscow,cafes\nBerlin,bakeries',
      create: 'Create template',
      created: 'Template created',
    },
    list: {
      empty: 'No templates yet — create one above.',
      rows: (count) => `${count} rows`,
      kind: 'Type',
      kindArticle: 'Article',
      kindNews: 'News',
      generate: 'Generate pages',
      delete: 'Delete',
      generated: (count) => `${count} page${count === 1 ? '' : 's'} created`,
      error: 'Something went wrong',
      noCredits: 'Not enough credits — each page costs 1 credit.',
      deleted: 'Template deleted',
    },
    hints: {
      placeholders: 'Placeholders: {{name}} — first one becomes the page slug.',
      rowsFormat: 'CSV (header + rows) or key=value lines.',
    },
  },
  ru: {
    heading: 'pSEO-страницы',
    subheading:
      'Определите шаблон страницы с {{плейсхолдерами}} и вставьте строки данных — каждая строка станет черновиком статьи в статусе review, он выйдет на витрину только после одобрения. Каждая страница стоит 1 кредит.',
    newTemplate: 'Новый шаблон',
    fields: {
      name: 'Название',
      namePlaceholder: 'напр. «Лучшие {category} в {city}»',
      project: 'Проект',
      template: 'Шаблон страницы',
      templatePlaceholder: 'Лучшие {{category}} в {{city}} — …',
      rows: 'Строки данных',
      rowsPlaceholder: 'city,category\nMoscow,cafes\nBerlin,bakeries',
      create: 'Создать шаблон',
      created: 'Шаблон создан',
    },
    list: {
      empty: 'Шаблонов пока нет — создайте первый выше.',
      rows: (count) => `строк: ${count}`,
      kind: 'Тип',
      kindArticle: 'Статья',
      kindNews: 'Новость',
      generate: 'Сгенерировать страницы',
      delete: 'Удалить',
      generated: (count) => `создано страниц: ${count}`,
      error: 'Что-то пошло не так',
      noCredits: 'Не хватает кредитов — каждая страница стоит 1 кредит.',
      deleted: 'Шаблон удалён',
    },
    hints: {
      placeholders: 'Плейсхолдеры: {{имя}} — первый становится slug страницы.',
      rowsFormat: 'CSV (заголовки + строки) или пары ключ=значение.',
    },
  },
};
