/**
 * SMTP-транспорт — единственный способ отправить письмо из приложения.
 *
 * Это провайдер (как LLM или SERP): он знает про хост, порт и логин, но не
 * знает про домен — какие письма и когда слать, решает вызывающий код.
 * В разработке письма принимает Mailpit, наружу они не уходят.
 */

import { createTransport } from 'nodemailer';
import { getEnv } from '@seoart/shared';

/**
 * Тип транспорта выводим из createTransport, а не импортируем `Transporter`
 * из @types/nodemailer: тот дженерик подстановкой имеет `any`, да и его
 * подтипы лежат по подпутям, которых нет в "exports" nodemailer.
 */
export type MailTransport = ReturnType<typeof createTransport>;

let transport: MailTransport | undefined;

/**
 * Транспорт процесса: создаётся при первом обращении, дальше переиспользуется
 * (nodemailer сам держит пул соединений).
 *
 * `auth` передаём только если задан SMTP_USER: Mailpit аутентификацию не
 * требует вовсе, а боевой SMTP без неё письмо не примет.
 */
export function getMailTransport(): MailTransport {
  if (transport !== undefined) {
    return transport;
  }

  const env = getEnv();
  const auth =
    env.SMTP_USER === undefined
      ? undefined
      : { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? '' };

  transport = createTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT, auth });
  return transport;
}
