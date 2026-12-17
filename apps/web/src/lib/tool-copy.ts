/**
 * Тексты конструктора /app/tools-studio и публичной страницы кастомного
 * инструмента. Не вешаем в `i18n/ru.ts`/`en.ts` — как и `tools-copy.ts`,
 * чтобы не конфликтовать с параллельными правками (P5 реферальная).
 */

export type Locale = 'en' | 'ru';

export interface ToolStudioCopy {
  readonly heading: string;
  readonly lead: string;
  readonly createTitle: string;
  readonly nameLabel: string;
  readonly namePlaceholder: string;
  readonly descLabel: string;
  readonly descPlaceholder: string;
  readonly kindLabel: string;
  readonly kindText: string;
  readonly kindNumber: string;
  readonly kindCalculator: string;
  readonly fieldsTitle: string;
  readonly fieldAdd: string;
  readonly fieldRemove: string;
  readonly fieldPlaceholder: string;
  readonly fieldNameAria: string;
  readonly fieldLabelAria: string;
  readonly fieldTypeAria: string;
  readonly fieldLabelPlaceholder: string;
  readonly fieldTypePlaceholder: string;
  readonly formulaLabel: string;
  readonly formulaPlaceholder: string;
  readonly templateLabel: string;
  readonly templatePlaceholder: string;
  readonly createCta: string;
  readonly creatingCta: string;
  readonly publicBadge: string;
  readonly privateBadge: string;
  readonly publishCta: string;
  readonly unpublishCta: string;
  readonly deleteCta: string;
  readonly emptyList: string;
  readonly listTitle: string;
  readonly publicLinkLabel: string;
  readonly errors: Record<string, string>;
  /** Публичная страница кастомного инструмента. */
  readonly publicToolHeading: string;
  readonly publicToolLead: string;
  readonly runLabel: string;
  readonly resultLabel: string;
}

export const toolStudioCopy: Record<Locale, ToolStudioCopy> = {
  en: {
    heading: 'Tools Studio',
    lead: 'Build a small SEO tool from a template or formula and publish it at /tools/<slug>.',
    createTitle: 'New tool',
    nameLabel: 'Title',
    namePlaceholder: 'e.g. Ad Rank Estimator',
    descLabel: 'Description',
    descPlaceholder: 'One–two lines about what this tool does.',
    kindLabel: 'Result type',
    kindText: 'Text (template)',
    kindNumber: 'Number',
    kindCalculator: 'Calculator',
    fieldsTitle: 'Input fields',
    fieldAdd: 'Add field',
    fieldRemove: 'Remove',
    fieldPlaceholder: 'name (a–z, 0–9, _)',
    fieldNameAria: 'Field name',
    fieldLabelAria: 'Field label',
    fieldTypeAria: 'Field type',
    fieldLabelPlaceholder: 'Label shown to the user',
    fieldTypePlaceholder: 'type',
    formulaLabel: 'Formula',
    formulaPlaceholder: 'e.g. (clicks / impressions) * 100',
    templateLabel: 'Template',
    templatePlaceholder: 'e.g. Title: {title} | Brand: {brand}',
    createCta: 'Create tool',
    creatingCta: 'Creating…',
    publicBadge: 'Public',
    privateBadge: 'Private',
    publishCta: 'Publish',
    unpublishCta: 'Unpublish',
    deleteCta: 'Delete',
    emptyList: 'No tools yet. Create the first one above.',
    listTitle: 'Tools',
    publicLinkLabel: 'Public page',
    errors: {
      unauthorized: 'Sign in to continue.',
      notFound: 'Tool not found.',
      name: 'Title is required (1–120 chars).',
      kind: 'Result type is required.',
      fields: '1–8 input fields, unique names, valid types.',
      field_name: 'Field names must match [a-zA-Z][a-zA-Z0-9_]*.',
      field_dup: 'Field names must be unique.',
      field_type: 'Field type must be text or number.',
      too_many_fields: 'At most 8 fields.',
      formula_required: 'Formula is required for number/calculator.',
      formula_chars: 'Formula can only use digits, + - * / ( ) and field names.',
      formula_unbalanced: 'Formula has unbalanced parentheses.',
      template_required: 'Template is required for text.',
      field_not_number: 'Expected a number.',
      division_by_zero: 'Division by zero.',
      unknown_field: 'The formula uses an unknown field.',
      syntax: 'Formula syntax error.',
      bad_value: 'Expected a number.',
      overflow: 'The result is too large.',
      generic: 'Could not calculate the result.',
      slug_taken: 'This slug is already taken by another account.',
    },
    publicToolHeading: 'Custom tool',
    publicToolLead: 'Shared tool, built with Tools Studio.',
    runLabel: 'Run',
    resultLabel: 'Result',
  },
  ru: {
    heading: 'Конструктор инструментов',
    lead: 'Соберите мини-инструмент по шаблону или формуле и опубликуйте на /tools/<slug>.',
    createTitle: 'Новый инструмент',
    nameLabel: 'Название',
    namePlaceholder: 'напр. Оценка Ad Rank',
    descLabel: 'Описание',
    descPlaceholder: '1–2 строки о том, что делает инструмент.',
    kindLabel: 'Тип результата',
    kindText: 'Текст (шаблон)',
    kindNumber: 'Число',
    kindCalculator: 'Калькулятор',
    fieldsTitle: 'Входные поля',
    fieldAdd: 'Добавить поле',
    fieldRemove: 'Убрать',
    fieldPlaceholder: 'имя (a–z, 0–9, _)',
    fieldNameAria: 'Имя поля',
    fieldLabelAria: 'Подпись поля',
    fieldTypeAria: 'Тип поля',
    fieldLabelPlaceholder: 'Метка для пользователя',
    fieldTypePlaceholder: 'тип',
    formulaLabel: 'Формула',
    formulaPlaceholder: 'напр. (clicks / impressions) * 100',
    templateLabel: 'Шаблон',
    templatePlaceholder: 'напр. Title: {title} | Brand: {brand}',
    createCta: 'Создать инструмент',
    creatingCta: 'Создание…',
    publicBadge: 'Публичный',
    privateBadge: 'Приватный',
    publishCta: 'Опубликовать',
    unpublishCta: 'Скрыть',
    deleteCta: 'Удалить',
    emptyList: 'Инструментов пока нет. Создайте первый выше.',
    listTitle: 'Инструменты',
    publicLinkLabel: 'Публичная страница',
    errors: {
      unauthorized: 'Войдите, чтобы продолжить.',
      notFound: 'Инструмент не найден.',
      name: 'Название обязательно (1–120 символов).',
      kind: 'Тип результата обязателен.',
      fields: '1–8 полей, уникальные имена, допустимые типы.',
      field_name: 'Имя поля: [a-zA-Z][a-zA-Z0-9_]*.',
      field_dup: 'Имена полей должны быть уникальны.',
      field_type: 'Тип поля: text или number.',
      too_many_fields: 'Не больше 8 полей.',
      formula_required: 'Для числа/калькулятора нужна формула.',
      formula_chars: 'Формула: только цифры, + - * / ( ) и имена полей.',
      formula_unbalanced: 'Формула: скобки не сходятся.',
      template_required: 'Для текста нужен шаблон.',
      field_not_number: 'Ожидалось число.',
      division_by_zero: 'Деление на ноль.',
      unknown_field: 'Формула ссылается на неизвестное поле.',
      syntax: 'Ошибка в формуле.',
      bad_value: 'Ожидалось число.',
      overflow: 'Результат слишком велик.',
      generic: 'Не удалось рассчитать результат.',
      slug_taken: 'Этот slug уже занят другим аккаунтом.',
    },
    publicToolHeading: 'Инструмент пользователя',
    publicToolLead: 'Поделится инструментом, собранным в конструкторе.',
    runLabel: 'Рассчитать',
    resultLabel: 'Результат',
  },
};

/**
 * Переводит код ошибки расчёта `renderResult` (например
 * `field_not_number:rate`) в текст словаря; неизвестный код → `generic`.
 */
export function customToolErrorText(errors: Readonly<Record<string, string>>, code: string): string {
  const base = code.split(':', 1)[0] ?? code;
  return errors[base] ?? errors['generic'] ?? '';
}

export function getToolStudioCopy(locale: Locale): ToolStudioCopy {
  return toolStudioCopy[locale];
}
