/**
 * Отправка писем: шаблон + адрес. Отдельных функций на каждый шаблон не
 * дублируем — общая `send` подставляет `from` и прячет сбои SMTP за AppError.
 */

import { AppError, getEnv } from '@seoart/shared';
import { getMailTransport } from './transport';
import { passwordResetEmail, verificationEmail, type EmailMessage } from './templates';

/** Кому слать и какая ссылка в письме. */
export interface MailRecipient {
  readonly to: string;
  readonly link: string;
}

/**
 * Отправляет письмо через транспорт процесса. Ошибку транспорта не отдаём как
 * есть: в ней хост, порт и иногда логин — наружу отдаём только код
 * `external_service_error`.
 */
async function send(template: EmailMessage, to: string): Promise<void> {
  try {
    await getMailTransport().sendMail({ from: getEnv().MAIL_FROM, to, ...template });
  } catch (cause) {
    const reason = cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause);
    throw new AppError('external_service_error', 'Не удалось отправить письмо', { cause: reason });
  }
}

/** Письмо «подтвердите email». */
export async function sendVerificationEmail({ to, link }: MailRecipient): Promise<void> {
  await send(verificationEmail({ link }), to);
}

/** Письмо «сбросить пароль». */
export async function sendPasswordResetEmail({ to, link }: MailRecipient): Promise<void> {
  await send(passwordResetEmail({ link }), to);
}
