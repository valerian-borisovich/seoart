import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';

import { Alert, AuthForm, AuthShell, Field, SubmitButton } from '@/components/auth-form';
import { OAuthButtons } from '@/components/oauth-buttons';
import { authErrorText, getDictionary, type Dictionary } from '@/lib/i18n';
import { oauthError as oauthErrorCode } from '@/lib/oauth-flow';
import { param, type SearchParams } from '@/lib/search-params';

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return { title: `${dictionary.auth.login.heading} · ${dictionary.product.name}` };
}

// Баннеры собираются из `?error=`, `?oauth_error=` и флагов письма: ответ
// зависит от запроса.
export const instant = false;

/**
 * Плашки над формой входа. Отвечаем только на наши флаги: `?verified=1`,
 * `?registered=1`, `?reset=1` ставят route handler'ы, `?error=<code>` — отказ
 * формы, `?oauth_error=<причина>` — отказ входа через провайдера.
 */
function banners(dictionary: Dictionary, query: Awaited<SearchParams>): ReactNode[] {
  const items: ReactNode[] = [];

  if (param(query.verified) === '1') {
    items.push(
      <Alert key="verified" tone="success">
        {dictionary.auth.login.verifiedBanner}
      </Alert>,
    );
  }
  if (param(query.registered) === '1') {
    items.push(
      <Alert key="registered" tone="success">
        {dictionary.auth.login.registeredBanner}
      </Alert>,
    );
  }
  if (param(query.reset) === '1') {
    items.push(
      <Alert key="reset" tone="success">
        {dictionary.auth.login.resetBanner}
      </Alert>,
    );
  }

  const error = authErrorText(dictionary, param(query.error));
  if (error !== null) {
    items.push(
      <Alert key="error" tone="error">
        {error}
      </Alert>,
    );
  }

  // Отказ OAuth говорит своей причиной: «подтвердите адрес письмом» нельзя
  // заменить общим «что-то не так», иначе человек пойдёт кругом по форме.
  const oauthReason = param(query.oauth_error);
  if (oauthReason !== undefined) {
    items.push(
      <Alert key="oauth_error" tone="error">
        {dictionary.auth.login.oauthErrors[oauthErrorCode(oauthReason)]}
      </Alert>,
    );
  }

  return items;
}

export default async function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const dictionary = await getDictionary(query);
  const messages = banners(dictionary, query);

  return (
    <AuthShell title={dictionary.auth.login.heading} lead={dictionary.auth.login.lead}>
      {messages.length === 0 ? null : <div className="space-y-3">{messages}</div>}

      <OAuthButtons dictionary={dictionary} next={param(query.next)} />

      <AuthForm action="/api/auth/login">
        <Field
          name="email"
          type="email"
          label={dictionary.auth.login.emailLabel}
          placeholder={dictionary.auth.register.emailPlaceholder}
          autoComplete="email"
        />
        <Field
          name="password"
          type="password"
          label={dictionary.auth.login.passwordLabel}
          autoComplete="current-password"
        />
        <SubmitButton label={dictionary.auth.login.submit} />
      </AuthForm>

      <div className="space-y-2 text-item-body text-tertiary">
        <p>
          <Link href="/reset-password" className="font-medium text-primary underline">
            {dictionary.auth.login.forgot}
          </Link>
        </p>
        <p>
          <Link href="/register" className="font-medium text-primary underline">
            {dictionary.auth.login.signUp}
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
