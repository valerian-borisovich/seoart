/**
 * Тексты страницы /app/integrations/wordpress (en/ru).
 */

export interface CmsCopy {
  readonly heading: string;
  readonly lead: string;
  readonly articleLabel: string;
  readonly articlePlaceholder: string;
  readonly credentialLabel: string;
  readonly credentialPlaceholder: string;
  readonly siteUrlLabel: string;
  readonly publishCta: string;
  readonly publishingCta: string;
  readonly successTitle: string;
  readonly successLinkLabel: string;
  readonly errorBanner: string;
  readonly errors: {
    readonly unauthorized: string;
    readonly notFound: string;
    readonly revoked: string;
    readonly badProvider: string;
    readonly url: string;
    readonly wp_auth: string;
    readonly timeout: string;
    readonly network: string;
    readonly other: string;
  };
}

const en: CmsCopy = {
  heading: 'Publish to WordPress',
  lead: 'Push an approved article to a WordPress site via REST API. The token is read from your encrypted credential store and never leaves the server.',
  articleLabel: 'Article',
  articlePlaceholder: 'Choose an article',
  credentialLabel: 'WordPress credential',
  credentialPlaceholder: 'Choose a credential',
  siteUrlLabel: 'Site URL',
  publishCta: 'Publish',
  publishingCta: 'Publishing…',
  successTitle: 'Published',
  successLinkLabel: 'Post on WordPress',
  errorBanner: 'Publish failed.',
  errors: {
    unauthorized: 'Sign in again.',
    notFound: 'Article or credential not found in your account.',
    revoked: 'This credential is revoked.',
    badProvider: 'Credential provider must be "wordpress".',
    url: 'Site URL must be a public http(s) address.',
    wp_auth: 'WordPress rejected the token (401/403).',
    timeout: 'WordPress did not respond in 10 s.',
    network: 'Network error: site unreachable.',
    other: 'Unexpected error. Try again.',
  },
};

const ru: CmsCopy = {
  heading: 'Публикация в WordPress',
  lead: 'Отправьте готовую статью на WordPress через REST API. Токен берётся из зашифрованного хранилища и не покидает сервер.',
  articleLabel: 'Статья',
  articlePlaceholder: 'Выберите статью',
  credentialLabel: 'Секрет WordPress',
  credentialPlaceholder: 'Выберите секрет',
  siteUrlLabel: 'Адрес сайта',
  publishCta: 'Опубликовать',
  publishingCta: 'Публикуем…',
  successTitle: 'Опубликовано',
  successLinkLabel: 'Пост в WordPress',
  errorBanner: 'Не удалось опубликовать.',
  errors: {
    unauthorized: 'Войдите снова.',
    notFound: 'Статья или секрет не найдены в вашем аккаунте.',
    revoked: 'Этот секрет отозван.',
    badProvider: 'Провайдер секрета должен быть "wordpress".',
    url: 'URL сайта — публичный http(s)-адрес.',
    wp_auth: 'WordPress отклонил токен (401/403).',
    timeout: 'WordPress не ответил за 10 с.',
    network: 'Сетевая ошибка: сайт недоступен.',
    other: 'Неожиданная ошибка. Попробуйте ещё раз.',
  },
};

export function getCmsCopy(locale: 'en' | 'ru'): CmsCopy {
  return locale === 'ru' ? ru : en;
}
