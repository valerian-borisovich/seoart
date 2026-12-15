/**
 * Тексты страницы /app/credentials (en/ru) и валидация форм.
 *
 * Валидация живёт в `credential-vault.ts` (`parseCredentialCreateBody`):
 * здесь только строки и чистая проверка «строка непустая после trim».
 */

export interface CredentialCopy {
  readonly heading: string;
  readonly lead: string;
  readonly addTitle: string;
  readonly providerLabel: string;
  readonly providerPlaceholder: string;
  readonly nameLabel: string;
  readonly namePlaceholder: string;
  readonly secretLabel: string;
  readonly secretPlaceholder: string;
  readonly scopesLabel: string;
  readonly scopesPlaceholder: string;
  readonly scopesHint: string;
  readonly addCta: string;
  readonly addingCta: string;
  readonly revokeCta: string;
  /**
   * Текст подтверждения отзыва. Формулировка взята из существующего словаря
   * (`i18n` → `keys.revokeConfirm`), новой строки интерфейса нет.
   */
  readonly revokeConfirm: string;
  /** Кнопка «Отмена» в диалоге подтверждения: та же формулировка, что в `article-list-copy`. */
  readonly cancelCta: string;
  readonly revokedBadge: string;
  readonly activeBadge: string;
  readonly emptyList: string;
  readonly errorBanner: string;
  readonly errors: {
    readonly provider: string;
    readonly name: string;
    readonly secret: string;
    readonly unauthorized: string;
    readonly notFound: string;
    readonly alreadyRevoked: string;
  };
}

const en: CredentialCopy = {
  heading: 'Credentials',
  lead: 'Integration secrets for CMS, Google Search Console and other providers. Stored encrypted; the list shows metadata only.',
  addTitle: 'New credential',
  providerLabel: 'Provider',
  providerPlaceholder: 'cms, gsc, …',
  nameLabel: 'Name',
  namePlaceholder: 'production, staging',
  secretLabel: 'Secret',
  secretPlaceholder: '••••••••',
  scopesLabel: 'Scopes (optional)',
  scopesPlaceholder: 'comma-separated',
  scopesHint: 'One scope per line or comma; e.g. read, write, publish.',
  addCta: 'Add credential',
  addingCta: 'Adding…',
  revokeCta: 'Revoke',
  revokeConfirm: 'Revoke this key? Calls to the public API with it will stop working.',
  cancelCta: 'Cancel',
  revokedBadge: 'Revoked',
  activeBadge: 'Active',
  emptyList: 'No credentials yet. Add the first one above.',
  errorBanner: 'Request failed.',
  errors: {
    provider: 'Provider must be a non-empty string.',
    name: 'Name must be a non-empty string.',
    secret: 'Secret must not be empty.',
    unauthorized: 'Sign in again.',
    notFound: 'This credential is not in your account.',
    alreadyRevoked: 'This credential is already revoked.',
  },
};

const ru: CredentialCopy = {
  heading: 'Секреты интеграций',
  lead: 'Секреты CMS, Google Search Console и других провайдеров. Хранятся зашифрованными; в списке — только метаданные.',
  addTitle: 'Новый секрет',
  providerLabel: 'Провайдер',
  providerPlaceholder: 'cms, gsc, …',
  nameLabel: 'Название',
  namePlaceholder: 'production, staging',
  secretLabel: 'Секрет',
  secretPlaceholder: '••••••••',
  scopesLabel: 'Скоупы (необязательно)',
  scopesPlaceholder: 'через запятую',
  scopesHint: 'Каждый скоуп с новой строки или через запятую; например: read, write, publish.',
  addCta: 'Добавить',
  addingCta: 'Добавляем…',
  revokeCta: 'Отозвать',
  revokeConfirm: 'Отозвать этот ключ? Обращения к публичному API с ним перестанут работать.',
  cancelCta: 'Отмена',
  revokedBadge: 'Отозван',
  activeBadge: 'Активен',
  emptyList: 'Секретов пока нет. Добавьте первый сверху.',
  errorBanner: 'Запрос не выполнен.',
  errors: {
    provider: 'Провайдер — непустая строка.',
    name: 'Название — непустая строка.',
    secret: 'Секрет не может быть пустым.',
    unauthorized: 'Войдите снова.',
    notFound: 'Этот секрет не в вашем аккаунте.',
    alreadyRevoked: 'Этот секрет уже отозван.',
  },
};

export function getCredentialCopy(locale: 'en' | 'ru'): CredentialCopy {
  return locale === 'ru' ? ru : en;
}
