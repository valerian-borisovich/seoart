import type { Metadata } from 'next';
import Link from 'next/link';

import { normalizeReferralCode, resolveReferralCode } from '@seoart/auth';
import { getDb } from '@seoart/db';
import { PASSWORD_MIN_LENGTH } from '@seoart/shared';
import { Alert, AuthForm, AuthShell, Field, SubmitButton } from '@/components/auth-form';
import { OAuthButtons } from '@/components/oauth-buttons';
import { authErrorText, getDictionary } from '@/lib/i18n';
import { referralNotice } from '@/lib/referral';
import { param, type SearchParams } from '@/lib/search-params';

export async function generateMetadata({
  searchParams,
}: {
  readonly searchParams: SearchParams;
}): Promise<Metadata> {
  const dictionary = await getDictionary(await searchParams);
  return { title: `${dictionary.auth.register.heading} · ${dictionary.product.name}` };
}

// Отказ route handler'а приходит сюда как `?error=<code>`, чужой реферальный
// код — как `?ref=`; оба читаются из запроса, поэтому страница отдаётся на
// каждый запрос, иначе подпись ошибки и код в поле не появятся вовсе.
export const instant = false;

/** Плашка про код: зелёная — «всё сошлось», янтарная — «регистрируемся без бонуса». */
function noticeClass(applied: boolean): string {
  return applied
    ? 'rounded-card border border-success-border bg-success-bg px-4 py-3 text-item-body text-success'
    : 'rounded-card border border-warning-border bg-warning-bg px-4 py-3 text-item-body text-warning';
}

export default async function RegisterPage({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const dictionary = await getDictionary(query);
  const error = authErrorText(dictionary, param(query.error));
  const registerCopy = dictionary.referral.register;

  // Пришли по чужой ссылке: код из `?ref=` попадает в поле и проверяется
  // сразу. Проверка только читает: незнакомый код не блокирует регистрацию,
  // он честно означает «никому ничего не начислим».
  const code = normalizeReferralCode(param(query.ref));
  const outcome = await resolveReferralCode(getDb(), code);
  const notice = referralNotice(registerCopy, outcome.status, code);

  return (
    <AuthShell title={dictionary.auth.register.heading} lead={dictionary.auth.register.lead}>
      {error === null ? null : <Alert tone="error">{error}</Alert>}

      <OAuthButtons dictionary={dictionary} next={param(query.next)} />

      <AuthForm action="/api/auth/register">
        <Field
          name="email"
          type="email"
          label={dictionary.auth.register.emailLabel}
          placeholder={dictionary.auth.register.emailPlaceholder}
          autoComplete="email"
        />
        <Field
          name="password"
          type="password"
          label={dictionary.auth.register.passwordLabel}
          hint={dictionary.auth.register.passwordHint}
          autoComplete="new-password"
          minLength={PASSWORD_MIN_LENGTH}
        />
        <Field
          name="referralCode"
          type="text"
          label={registerCopy.label}
          hint={registerCopy.hint}
          autoComplete="off"
          defaultValue={code}
          required={false}
        />
        {notice === null ? null : (
          <p role="status" aria-live="polite" className={noticeClass(outcome.status === 'applied')}>
            {notice}
          </p>
        )}
        <SubmitButton label={dictionary.auth.register.submit} />
      </AuthForm>

      <p className="text-caption text-secondary">{dictionary.auth.register.mailHint}</p>

      <p className="text-caption text-secondary">
        {dictionary.auth.register.trouble}{' '}
        <Link href="/login" className="font-medium text-primary underline decoration-strong underline-offset-2 hover:text-secondary">
          {dictionary.auth.register.signIn}
        </Link>
      </p>
    </AuthShell>
  );
}
