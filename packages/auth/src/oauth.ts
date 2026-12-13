/**
 * Вход через внешнего провайдера: Google и GitHub (этап 4, первая волна).
 *
 * HTTP-слоя здесь нет (ADR 0006): route handler сам делает редирект, проверяет
 * `state` и PKCE (proof key for code exchange, одноразовый секрет против
 * перехвата кода), меняет код на токен и читает профиль. Сюда приходит уже
 * разобранный ответ провайдера — «какой у него id, какой email и подтверждён ли
 * он», — а отсюда выходит наш пользователь. Сессию выпускает вызывающий через
 * `createSession`: у входа по паролю и у входа через провайдера она одна.
 *
 * Единственное доменное решение — каким нашим пользователем является этот
 * внешний id. Порядок фиксированный, первое совпадение выигрывает:
 *
 *   `reuse`  — внешний id уже привязан: это тот же человек, ничего не пишем;
 *   `link`   — пользователь с таким адресом есть и адрес подтверждён нами:
 *              привязываем идентификатор к нему (этап 4.3);
 *   `reject` — пользователь есть, но адрес не подтверждён: привязав его, мы
 *              отдали бы аккаунт тому, кто просто завёл почту у провайдера;
 *   `create` — адреса у нас нет: заводим аккаунт тем же `registerAccount`,
 *              чтобы не потерять пробный кредит и реферальный код (этап 4.4).
 *
 * Привязку между пользователями не переносим никогда: вход у провайдера
 * доказывает контроль над аккаунтом у провайдера, а не над адресом почты,
 * поэтому `reuse` важнее совпадения по email.
 */

import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { userIdentities, users, type Db } from '@seoart/db';
import { AppError } from '@seoart/shared';
import { registerAccount } from './register';
import { emailSchema, parseInput } from './validation';

/** Провайдеры первой волны. Apple — отдельной задачей: у него свой client secret. */
export const OAUTH_PROVIDERS = ['google', 'github'] as const;

/** Провайдер внешнего входа — тот же список, что и enum `auth_provider` в базе. */
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

/**
 * Проверка провайдера из URL (`/api/auth/oauth/[provider]/...`). Строго по
 * списку: `apple` или пустая строка должны получить `validation_error` здесь,
 * а не `check constraint` от Postgres в глубине транзакции.
 */
export const oauthProviderSchema = z.enum(OAUTH_PROVIDERS, {
  error: 'неизвестный провайдер входа',
});

/** Провайдер из строки запроса или `null`/`undefined` → `OAuthProvider`. */
export function parseOAuthProvider(raw: string | null | undefined): OAuthProvider {
  return parseInput(oauthProviderSchema, raw);
}

/**
 * Длинный криптостойкий пароль для аккаунта, созданного провайдером: колонка
 * `users.password_hash` обязана быть заполнена (у человека может быть и
 * пароль, и провайдер), но знать этот пароль никто не должен.
 *
 * 24 крипто-байта в base64url — 32 символа: проходит `assertPasswordPolicy`
 * (минимум `PASSWORD_MIN_LENGTH`), не перебирается и не упирается в лимит
 * bcrypt в 72 байта. Захочет войти по паролю — восстановит его обычным
 * письмом, и хеш заменится на выбранный человеком.
 */
export function generateProviderPassword(): string {
  return randomBytes(24).toString('base64url');
}

/** Аккаунт с адресом, на который претендует провайдер: только нужные поля. */
export interface OAuthEmailOwner {
  readonly id: string;
  /**
   * Подтверждён ли адрес у нас (письмо из `verify.ts`). Подтверждение
   * провайдера — отдельный вопрос: доверять мы можем только своему, иначе
   * привязка превращается в угон.
   */
  readonly emailVerifiedAt: Date | null;
}

/** Всё, что знает о базе чистое решение `resolveOAuthIdentity`. */
export interface OAuthIdentityState {
  /** Пользователь, к которому привязан внешний id; `null` — связки нет. */
  readonly identityUserId: string | null;
  /** Аккаунт с тем же адресом; `null` — такого адреса у нас нет. */
  readonly existingUser: OAuthEmailOwner | null;
}

/** Вердикт: чем для нас является ответ провайдера. */
export type OAuthDecision =
  | { readonly outcome: 'reuse'; readonly userId: string }
  | { readonly outcome: 'link'; readonly userId: string }
  | { readonly outcome: 'create' }
  | { readonly outcome: 'reject' };

/** Исход связки: `reject` сюда не попадает — он ошибка, а не состояние. */
export type OAuthBinding = Exclude<OAuthDecision['outcome'], 'reject'>;

/** Что возвращаем вызывающему: сессию он выпустит сам, по `userId`. */
export interface OAuthIdentityResult {
  readonly userId: string;
  readonly accountId: string;
  readonly outcome: OAuthBinding;
}

/** Ответ провайдера, разобранный HTTP-слоем. */
export interface OAuthIdentityArgs {
  /** Строка из URL: проверяется `oauthProviderSchema`, а не принимается на веру. */
  readonly provider: string;
  /** `sub` у Google, числовой `id` у GitHub. */
  readonly providerUserId: string;
  /** Email из профиля провайдера. */
  readonly email: string;
  /** Заявил ли провайдер, что проверил этот адрес (`email_verified`). */
  readonly emailVerified: boolean;
  /** Отображаемое имя: у `registerAccount` по умолчанию — домен почты. */
  readonly accountName?: string;
  /** Реферальный код из `?ref=` — тот же, что и при регистрации по паролю. */
  readonly referralCode?: string;
}

/** Пара «провайдер + чужой id»: она же уникальный индекс в базе. */
interface IdentityKey {
  readonly provider: OAuthProvider;
  readonly providerUserId: string;
}

/**
 * Граница домена: разбираем то, на что опираемся сами.
 *
 * `accountName` и `referralCode` здесь не проверяются — их проверяет
 * `registerAccount`, и дублировать правила в двух местах значило бы разъезжаться
 * в сообщениях об ошибках. Email нормализуем именно тут: в `users.email` лежит
 * нижний регистр, и искать по нему надо так же.
 */
const identityArgsSchema = z.object({
  provider: oauthProviderSchema,
  providerUserId: z
    .string()
    .trim()
    .min(1, { error: 'нужен id пользователя у провайдера' })
    .max(255, { error: 'слишком длинный id пользователя у провайдера' }),
  email: emailSchema,
  emailVerified: z.boolean(),
});

/** Контекст транзакции drizzle: тот же, что получает колбэк `db.transaction`. */
type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Каким нашим пользователем является ответ провайдера. Чистая функция: ни базы,
 * ни часов, ни побочных эффектов — все четыре ветки видно и тестируется словами.
 *
 * Порядок важен: связка важнее адреса, потому что её создал наш вход, а адрес
 * провайдер сообщает каждый раз заново.
 */
export function resolveOAuthIdentity(state: OAuthIdentityState): OAuthDecision {
  const boundUserId = state.identityUserId;
  if (boundUserId !== null) {
    return { outcome: 'reuse', userId: boundUserId };
  }

  const existingUser = state.existingUser;
  if (existingUser === null) {
    return { outcome: 'create' };
  }

  if (existingUser.emailVerifiedAt !== null) {
    return { outcome: 'link', userId: existingUser.id };
  }

  return { outcome: 'reject' };
}

/**
 * Находит пользователя, к которому уже привязана эта пара «провайдер + id».
 * `null` — связки нет: вход у провайдера впервые.
 */
async function findBoundUserId(db: Db, identity: IdentityKey): Promise<string | null> {
  const rows = await db
    .select({ userId: userIdentities.userId })
    .from(userIdentities)
    .where(
      and(
        eq(userIdentities.provider, identity.provider),
        eq(userIdentities.providerUserId, identity.providerUserId),
      ),
    )
    .limit(1);

  const row = rows[0];
  return row === undefined ? null : row.userId;
}

/** Аккаунт с этим адресом или `null`. Адрес уже нормализован схемой. */
async function findEmailOwner(db: Db, email: string): Promise<OAuthEmailOwner | null> {
  const rows = await db
    .select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  const row = rows[0];
  return row === undefined ? null : row;
}

/**
 * Собирает ответ наружу: `accountId` нужен вызывающему, чтобы показать кабинет
 * и выпустить сессию тем же `createSession`.
 */
async function ownedBy(db: Db, userId: string, outcome: OAuthBinding): Promise<OAuthIdentityResult> {
  const rows = await db
    .select({ accountId: users.accountId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    throw new AppError('not_found', 'Пользователь не найден', { details: { userId } });
  }
  return { userId, accountId: row.accountId, outcome };
}

/**
 * SQLSTATE ошибки Postgres: её присылают и сама ошибка, и обёртка в `cause`.
 * `null` — это не ответ базы (например, наша же `AppError`).
 */
function sqlStateOf(error: unknown): string | null {
  for (const candidate of [error, error instanceof Error ? error.cause : undefined]) {
    if (typeof candidate !== 'object' || candidate === null) {
      continue;
    }
    const code = (candidate as { code?: unknown }).code;
    if (typeof code === 'string') {
      return code;
    }
  }
  return null;
}

/**
 * Транзакция вместо подключения: `registerAccount` принимает `Db`, а пользуется
 * из него только `transaction` (для транзакции это savepoint внутри нашей) да
 * запросы `select`/`insert`/`update`, которые у транзакции те же.
 *
 * Каст нужен из-за `$client` — ручки пула соединений, которой у транзакции нет.
 * Если `registerAccount` когда-нибудь потянется к `$client`, это сломается здесь,
 * и только здесь.
 */
function asConnection(tx: Transaction): Db {
  return tx as unknown as Db;
}

/** Записывает связку. Отдельно от решения: одна строка — одно намерение. */
async function insertIdentity(tx: Transaction, userId: string, identity: IdentityKey): Promise<void> {
  await tx.insert(userIdentities).values({ userId, ...identity });
}

/**
 * Отказ: адрес есть у нас, но не подтверждён.
 *
 * Код выбран `forbidden` (403), а не `unauthorized` и не `conflict`, и вот почему:
 * `unauthorized` (401) сказал бы «ты не вошёл», хотя провайдер как раз подтвердил
 * личность, — браузер отправил бы человека на повторный вход по кругу; `conflict`
 * (409) в этом пакете уже значит «email занят» для формы регистрации, а тут суть
 * в запрете правила: к неподтверждённому адресу провайдера не привязываем.
 */
function unverifiedEmailError(provider: OAuthProvider): AppError {
  return new AppError(
    'forbidden',
    'Этот email уже зарегистрирован, но ещё не подтверждён: подтвердите адрес письмом, затем входите через провайдера',
    { details: { provider, reason: 'email_not_verified' } },
  );
}

/**
 * Ответ провайдера не подтверждён им самим — не во что упереться.
 *
 * Google отдаёт `email_verified`, GitHub — только подтверждённый основной адрес,
 * поэтому на практике ветка почти недостижима. Она стоит здесь как правило:
 * адрес, за который провайдер не поручился, не становится нашим адресом — иначе
 * `verifiedEmail: true` в регистрации было бы просто обещанием.
 */
function providerUnverifiedError(provider: OAuthProvider): AppError {
  return new AppError(
    'forbidden',
    'Провайдер не подтвердил этот email: войдите по паролю или выберите другой способ входа',
    { details: { provider, reason: 'provider_email_unverified' } },
  );
}

/**
 * Привязывает внешний id к пользователю и отдаёт, кто это получился.
 *
 * Читает два быстрых запроса (связка, затем владелец адреса) вне транзакции, а
 * пишет в одной: для `create` это `accounts` + `users` + журнал кредитов +
 * `user_identities` целиком, чтобы не остался аккаунт без привязки или привязка
 * без аккаунта.
 *
 * Порядок: сначала связка (её создал прошлый вход, email на неё не влияет),
 * затем подтверждение адреса от провайдера, и только потом решение `link`/`create`.
 *
 * Гонку двух одинаковых входов решает уникальный индекс
 * `user_identities_provider_user_id_key`: проигравший видит SQLSTATE 23505, его
 * транзакция откатана (лишний аккаунт не создан), и он перечитывает связку —
 * оттуда выходит `reuse`, а не ошибка.
 *
 * @throws AppError('forbidden') — адрес не подтверждён нами или провайдером.
 * @throws AppError('validation_error') — неизвестный провайдер, пустой id, кривой email.
 * @throws AppError('conflict') — адрес успели зарегистрировать параллельно.
 * @throws AppError('not_found') — пользователь исчез между чтением и записью.
 */
export async function linkOAuthIdentity(
  db: Db,
  args: OAuthIdentityArgs,
): Promise<OAuthIdentityResult> {
  const input = parseInput(identityArgsSchema, args);
  const identity: IdentityKey = {
    provider: input.provider,
    providerUserId: input.providerUserId,
  };

  // Связка проверяется первой и важнее адреса: её создал наш прошлый вход,
  // и она не зависит от того, что провайдер сообщает про почту сегодня.
  const boundUserId = await findBoundUserId(db, identity);
  if (boundUserId !== null) {
    return ownedBy(db, boundUserId, 'reuse');
  }

  // Дальше адрес становится основанием для решения — значит провайдер обязан
  // за него поручиться.
  if (!input.emailVerified) {
    throw providerUnverifiedError(input.provider);
  }

  const decision = resolveOAuthIdentity({
    identityUserId: null,
    existingUser: await findEmailOwner(db, input.email),
  });
  if (decision.outcome === 'reject') {
    throw unverifiedEmailError(input.provider);
  }

  try {
    const binding = await db.transaction(
      async (tx): Promise<{ readonly userId: string; readonly outcome: OAuthBinding }> => {
        if (decision.outcome === 'link') {
          await insertIdentity(tx, decision.userId, identity);
          return { userId: decision.userId, outcome: 'link' };
        }

        const registered = await registerAccount(
          asConnection(tx),
          {
            email: input.email,
            // Пароль никто не знает: он нужен только потому, что колонка
            // обязательна. Вход — через провайдера, пароль — по сбросу на почту.
            password: generateProviderPassword(),
            // Проверяет `registerAccount`: его схема и сообщения — единственные.
            accountName: args.accountName,
            referralCode: args.referralCode,
          },
          { verifiedEmail: true },
        );
        await insertIdentity(tx, registered.userId, identity);
        return { userId: registered.userId, outcome: 'create' };
      },
    );

    return ownedBy(db, binding.userId, binding.outcome);
  } catch (error) {
    if (sqlStateOf(error) !== '23505') {
      throw error;
    }

    const racedUserId = await findBoundUserId(db, identity);
    if (racedUserId === null) {
      throw new AppError('internal_error', 'Не удалось привязать провайдера', {
        cause: String(error),
      });
    }
    return ownedBy(db, racedUserId, 'reuse');
  }
}
