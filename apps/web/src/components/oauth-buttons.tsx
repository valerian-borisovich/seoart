import type { ReactNode } from 'react';
import type { OAuthProvider } from '@seoart/auth';
import type { Dictionary } from '@/lib/i18n';

/**
 * Кнопки входа через Google и GitHub над формой email/пароля на /login и
 * /register. Server Component: только ссылки на эндпоинты
 * /api/auth/oauth/google и /api/auth/oauth/github, возврат после входа
 * (включая ?next=) обрабатывает сервер.
 */

/**
 * Ссылка на старт потока. `next` передаём как есть, только кодируя: проверять
 * его — дело ручки (`safeNext`), странице достаточно не сломать URL.
 */
function oauthHref(provider: OAuthProvider, next: string | undefined): string {
  const base = `/api/auth/oauth/${provider}`;
  if (next === undefined || next === '') {
    return base;
  }
  return `${base}?next=${encodeURIComponent(next)}`;
}

/** Общие классы кнопки: токены дизайн-системы, минимум высоты 44px. */
const buttonClass =
  'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-card border border-strong bg-surface px-4 text-control text-primary hover:bg-surface-hover focus-visible:outline-accent';

/** Марка Google в монохроме currentColor, декоративная. */
function GoogleIcon(): ReactNode {
  return (
    <span aria-hidden="true" className="shrink-0">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M21.35 11.1H12v3.2h5.4c-.5 2.4-2.6 3.9-5.4 3.9a5.9 5.9 0 1 1 0-11.8c1.5 0 2.9.5 4 1.5l2.4-2.4A9.2 9.2 0 1 0 12 21.2c5.3 0 8.9-3.7 8.9-8.9 0-.4 0-.8-.1-1.2Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

/** Марка GitHub в монохроме currentColor, декоративная. */
function GitHubIcon(): ReactNode {
  return (
    <span aria-hidden="true" className="shrink-0">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path
          d="M12 1.5A10.5 10.5 0 0 0 8.68 21.9c.53.1.72-.23.72-.5v-1.96c-2.93.64-3.55-1.25-3.55-1.25-.48-1.22-1.17-1.54-1.17-1.54-.96-.65.07-.64.07-.64 1.06.08 1.62 1.09 1.62 1.09.94 1.62 2.47 1.15 3.07.88.1-.69.37-1.15.67-1.42-2.35-.27-4.81-1.18-4.81-5.24 0-1.15.41-2.1 1.09-2.84-.11-.27-.47-1.34.1-2.8 0 0 .89-.29 2.9 1.08a10 10 0 0 1 5.24 0c2-1.37 2.89-1.08 2.89-1.08.58 1.46.22 2.53.11 2.8.68.74 1.09 1.69 1.09 2.84 0 4.07-2.47 4.96-4.83 5.22.38.33.72.98.72 1.98V21.4c0 .28.19.6.72.5A10.5 10.5 0 0 0 12 1.5Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

export function OAuthButtons({
  dictionary,
  next,
}: {
  readonly dictionary: Dictionary;
  /** Куда вернуть человека после входа; страница приносит его из `?next=`. */
  readonly next?: string;
}) {
  const copy = dictionary.auth.login;
  return (
    <div className="space-y-2">
      <a href={oauthHref('google', next)} className={buttonClass}>
        <GoogleIcon />
        <span>{copy.continueWithGoogle}</span>
      </a>
      <a href={oauthHref('github', next)} className={buttonClass}>
        <GitHubIcon />
        <span>{copy.continueWithGithub}</span>
      </a>

      <div className="flex items-center gap-3 py-2 text-caption text-secondary">
        <span aria-hidden="true" className="h-px flex-1 bg-subtle" />
        <span>{copy.orDivider}</span>
        <span aria-hidden="true" className="h-px flex-1 bg-subtle" />
      </div>
    </div>
  );
}
