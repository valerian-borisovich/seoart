import type { Metadata } from 'next';
import Link from 'next/link';

import { PASSWORD_MIN_LENGTH } from '@seoart/shared';
import {
  Alert,
  AuthForm,
  AuthShell,
  Field,
  HiddenField,
  SubmitButton,
} from '@/components/auth-form';
import { authErrorText, getDictionary, type Dictionary } from '@/lib/i18n';
import { param, type SearchParams } from '@/lib/search-params';

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return { title: `${dictionary.auth.reset.requestHeading} · ${dictionary.product.name}` };
}

// Режим страницы (просить email или новый пароль) диктует `?token=`.
export const instant = false;

/** Ссылка на вход — одна на оба режима страницы. */
function BackToLogin({ dictionary }: { readonly dictionary: Dictionary }) {
  return (
    <p className="text-item-body text-tertiary">
      <Link href="/login" className="font-medium text-primary underline">
        {dictionary.auth.reset.backToLogin}
      </Link>
    </p>
  );
}

/**
 * Один экран и два его состояния: с `?token=` просим новый пароль, без него —
 * email. Формулировка ответа намеренно одна и та же: «письмо отправлено» по
 * любому адресу, иначе страница стала бы проверкой «есть такой аккаунт».
 */
export default async function ResetPasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const dictionary = await getDictionary(query);
  const token = param(query.token);
  const error = authErrorText(dictionary, param(query.error));

  if (token !== undefined) {
    return (
      <AuthShell title={dictionary.auth.reset.confirmHeading} lead={dictionary.auth.reset.confirmLead}>
        {error === null ? null : <Alert tone="error">{error}</Alert>}

        <AuthForm action="/api/auth/reset-confirm">
          <HiddenField name="token" value={token} />
          <Field
            name="password"
            type="password"
            label={dictionary.auth.reset.newPasswordLabel}
            hint={dictionary.auth.reset.passwordHint}
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
          />
          <SubmitButton label={dictionary.auth.reset.submitConfirm} />
        </AuthForm>

        <p className="text-item-body text-secondary">{dictionary.auth.reset.sentBody}</p>
        <BackToLogin dictionary={dictionary} />
      </AuthShell>
    );
  }

  if (param(query.sent) === '1') {
    return (
      <AuthShell title={dictionary.auth.reset.sentTitle} lead={dictionary.auth.reset.sentBody}>
        <Alert tone="success">{dictionary.auth.reset.sentBody}</Alert>
        <BackToLogin dictionary={dictionary} />
      </AuthShell>
    );
  }

  return (
    <AuthShell title={dictionary.auth.reset.requestHeading} lead={dictionary.auth.reset.requestLead}>
      {error === null ? null : <Alert tone="error">{error}</Alert>}

      <AuthForm action="/api/auth/reset-request">
        <Field
          name="email"
          type="email"
          label={dictionary.auth.reset.emailLabel}
          placeholder={dictionary.auth.register.emailPlaceholder}
          autoComplete="email"
        />
        <SubmitButton label={dictionary.auth.reset.submit} />
      </AuthForm>

      <p className="text-item-body text-secondary">{dictionary.auth.reset.sentBody}</p>
      <BackToLogin dictionary={dictionary} />
    </AuthShell>
  );
}
