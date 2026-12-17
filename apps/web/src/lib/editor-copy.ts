/**
 * Тексты редактора статьи и валидация входных данных API (edit/rollback/decline).
 *
 * Валидация чистая (без БД/сети/React): route-хендлеры вызывают эти функции
 * и получают `string | null` — текст ошибки или `null`, если ввод валиден.
 * Это позволяет тестировать правила без моков сессии и базы.
 */

/** Тексты редактора статьи. */
export interface EditorCopy {
  title: string;
  editHeading: string;
  markdownLabel: string;
  markdownPlaceholder: string;
  saveLabel: string;
  savingLabel: string;
  savedLabel: string;
  saveErrorLabel: string;
  unsavedConfirm: string;
  previewHeading: string;
  versionsHeading: string;
  rollbackLabel: string;
  rollbackConfirm: string;
  rolledBackLabel: string;
  rollbackErrorLabel: string;
  declineHeading: string;
  declineLabel: string;
  declinePlaceholder: string;
  declineSubmit: string;
  declinedLabel: string;
  declineErrorLabel: string;
  noVersions: string;
  currentVersionBadge: string;
}

/** Тексты редактора (Russian, единый стиль). */
export const editorCopy: EditorCopy = {
  title: 'Редактор статьи',
  editHeading: 'Правка markdown',
  markdownLabel: 'Markdown',
  markdownPlaceholder: 'Введите markdown статьи…',
  saveLabel: 'Сохранить',
  savingLabel: 'Сохранение…',
  savedLabel: 'Сохранено',
  saveErrorLabel: 'Не удалось сохранить',
  unsavedConfirm: 'Есть несохранённые правки. Уйти со страницы?',
  previewHeading: 'Превью',
  versionsHeading: 'Версии',
  rollbackLabel: 'Откатиться',
  rollbackConfirm: 'Откатиться к этой версии?',
  rolledBackLabel: 'Откат выполнён',
  rollbackErrorLabel: 'Не удалось откатиться',
  declineHeading: 'Отклонить статью',
  declineLabel: 'Причина отказа',
  declinePlaceholder: 'Почему статья отклоняется?',
  declineSubmit: 'Отклонить',
  declinedLabel: 'Статья отклонена',
  declineErrorLabel: 'Не удалось отклонить',
  noVersions: 'Версий нет',
  currentVersionBadge: 'текущая',
};

/** Минимальная длина текста для валидных полей. */
export const MIN_TEXT_LENGTH = 1;
/** Максимальная длина для валидных полей. */
export const MAX_TEXT_LENGTH = 100_000;

/**
 * Валидирует markdown для сохранения: строка, не пустая после trim,
 * не больше MAX_TEXT_LENGTH.
 *
 * Возвращает `null`, если ок, иначе текст ошибки.
 */
export function validateMarkdown(markdown: unknown): string | null {
  if (typeof markdown !== 'string') {
    return 'markdown_must_be_string';
  }
  if (markdown.trim() === '') {
    return 'markdown_empty';
  }
  if (markdown.length > MAX_TEXT_LENGTH) {
    return 'markdown_too_long';
  }
  return null;
}

/**
 * Валидирует version для rollback: целое ≥1.
 *
 * Возвращает `null`, если ок, иначе текст ошибки.
 */
export function validateVersion(version: unknown): string | null {
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    return 'version_must_be_integer';
  }
  if (version < 1) {
    return 'version_must_be_positive';
  }
  return null;
}

/**
 * Валидирует reason для decline: строка, не пустая после trim,
 * не больше MAX_REASON_LENGTH.
 *
 * Возвращает `null`, если ок, иначе текст ошибки.
 */
export const MAX_REASON_LENGTH = 2_000;
export function validateReason(reason: unknown): string | null {
  if (typeof reason !== 'string') {
    return 'reason_must_be_string';
  }
  if (reason.trim() === '') {
    return 'reason_empty';
  }
  if (reason.length > MAX_REASON_LENGTH) {
    return 'reason_too_long';
  }
  return null;
}
