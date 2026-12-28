/**
 * Регистрация: «аккаунт + пользователь-владелец + пробный кредит», плюс
 * реферальная кода — связь с пригласившим, если человек пришёл по чужой ссылке.
 *
 * Правило из раздела 9 дизайна: trial — 1 кредит без карты, но email обязан
 * подтверждаться, поэтому верификационный токен выпускаем сразу в той же
 * транзакции. Письмо отправляем уже после коммита: почта может лежать,
 * а зарегистрированный аккаунт не должен исчезать из-за SMTP.
 *
 * Реферальный бонус при регистрации НЕ начисляется (раздел 6.2 аудита, П9):
 * «зарегистрировал временную почту → получил 5+5 кредитов» делало ферму
 * аккаунтов дешевле тарифа. Регистрация только записывает связь `referredBy`;
 * начисление — в `verifyEmail`, после подтверждения адреса, через общую
 * `grantReferralBonusTx` там же. Исключение — вход через провайдера
 * (`verifiedEmail: true`): адрес подтверждён Google/GitHub, ждать нечего,
 * бонус начисляется в той же транзакции регистрации.
 *
 * Неверный код не мешает зарегистрироваться: человек всё равно
 * становится клиентом, просто без бонуса.
 *
 * Сам себе пригласивший — тоже без бонуса: если код вернулся к хозяину через
 * алиас того же ящика (`+promo`, точки), он выглядит как незнакомый, а не как
 * «собственный» — см. `normalizeEmailForReferral` и `rejectSelfReferral`.
 */

import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { sendVerificationEmail, VERIFICATION_TTL_HOURS } from '@seoart/agents';
import {
  accounts,
  creditTransactions,
  emailTokens,
  users,
  type Db,
} from '@seoart/db';
import { AppError } from '@seoart/shared';
import { verificationLink } from './links';
import { assertPasswordPolicy, hashPassword } from './password';
import { REFERRAL_BONUS_CREDITS, grantReferralBonusTx } from './referral';
import { generateToken, hoursFromNow } from './tokens';
import { emailSchema, parseInput, passwordSchema } from './validation';

/** Пробный кредит без карты (раздел 9 дизайна). */
export const TRIAL_CREDIT = 1;

/** Длина реферального кода, в символах. */
export const REFERRAL_CODE_LENGTH = 8;

/**
 * Алфавит кода: прописные латинские буквы и цифры.
 *
 * Верхний регистр выбран не для красоты: кодовая фраза живёт в URL, в письмах
 * и в сообщениях мессенджеров, где её набирают с телефона, а `I`/`l` и `0`/`O`
 * разных регистров на многих шрифтах неразличимы. Строчный ввод при этом не
 * ошибка — `normalizeReferralCode` приводит его к верхнему, так что человек
 * может набрать код как слышит.
 */
export const REFERRAL_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** Сколько раз подряд просить у генератора свободный код. */
const REFERRAL_CODE_ATTEMPTS = 16;

/** Код в запросе: `[A-Z0-9]` ровно `REFERRAL_CODE_LENGTH` символов. */
const REFERRAL_CODE_RE = new RegExp(`^[${REFERRAL_CODE_ALPHABET}]{${REFERRAL_CODE_LENGTH}}$`);

/** Контекст транзакции drizzle: тот же, что получает колбэк `db.transaction`. */
type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Данные регистрации. `accountName` — отображаемое имя клиента. */
export interface RegisterInput {
  readonly email: string;
  readonly password: string;
  readonly accountName?: string;
  /** Реферальный код из `?ref=` — может быть кривым или чужим. */
  readonly referralCode?: string;
}

/**
 * Что сталося с реферальной кодом.
 *
 * Отдельный тип, а не `boolean`: «кода не было», «код не похож на код» и
 * «такого кода нет» — три разных ответа интерфейсу, и все три не являются
 * ошибкой регистрации.
 *
 * `applied` означает «код принят, связь с пригласившим записана». Про кредиты:
 * `bonusCredits` — размер бонуса, а не факт выдачи. При обычном пароле бонус
 * придёт обоим после подтверждения email (в `verifyEmail`); при входе через
 * провайдера (`verifiedEmail: true`) он уже начислен в этой же транзакции.
 * Интерфейс обязан это различать в тексте, а не обещать «зачислено».
 *
 * В `unknown` попадает и self-referral: код, вернувшийся к хозяину через алиас
 * его же почты, для интерфейса неотличим от несуществующего.
 */
export type ReferralOutcome =
  | { readonly status: 'none' }
  | { readonly status: 'invalid' }
  | { readonly status: 'unknown'; readonly code: string }
  | {
      readonly status: 'applied';
      readonly code: string;
      readonly referrerAccountId: string;
      readonly bonusCredits: number;
    };

/** Итог регистрации: id нужны вызывающему, чтобы поставить cookie или показать следующий шаг. */
export interface RegisteredAccount {
  readonly userId: string;
  readonly accountId: string;
  readonly referral: ReferralOutcome;
}

const registerInputSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  accountName: z.string().min(1, { error: 'имя аккаунта не может быть пустым' }).optional(),
  referralCode: z.string().max(64, { error: 'код слишком длинный' }).optional(),
});

/** Имя аккаунта по умолчанию — домен почты: «acme.ru» для ivan@acme.ru. */
function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) {
    return email;
  }
  return email.slice(at + 1);
}

/** drizzle обязан вернуть ровно одну строку после вставки с returning. */
function insertedId(rows: readonly { readonly id: string }[], what: string): string {
  const row = rows[0];
  if (row === undefined) {
    throw new AppError('internal_error', `Не удалось создать ${what}`);
  }
  return row.id;
}

/**
 * Ошибка Postgres «уникальность нарушена» (SQLSTATE 23505). Приходит и сама,
 * и обёрнутая в cause — смотрим оба варианта.
 */
function uniqueViolations(error: unknown): readonly unknown[] {
  return [error, error instanceof Error ? error.cause : undefined];
}

/** Нарушена ли уникальность; `constraintName` — если нужно различить индексы. */
function isUniqueViolation(error: unknown, constraintName?: string): boolean {
  return uniqueViolations(error).some((candidate) => {
    if (typeof candidate !== 'object' || candidate === null) {
      return false;
    }
    const details = candidate as { code?: unknown; constraint?: unknown };
    if (details.code !== '23505') {
      return false;
    }
    if (constraintName === undefined) {
      return true;
    }
    return typeof details.constraint === 'string' && details.constraint.includes(constraintName);
  });
}

/**
 * Реферальный код: 8 символов из `REFERRAL_CODE_ALPHABET`.
 *
 * Источник случайности — `randomBytes`, а не `Math.random`: код — это ключ на
 * чужие кредиты, и предсказать его не должен уметь никто, даже косвенно
 * (сид от времени в `Math.random` предсказуем).
 *
 * Отбор честный: байт принимаем, только если он меньше 252 — это ближайшее
 * кратное 36. Иначе символы в конце алфавита выпадали бы чуть реже, и коды
 * были бы неровномерными.
 */
export function generateReferralCode(): string {
  const characters: string[] = [];
  while (characters.length < REFERRAL_CODE_LENGTH) {
    for (const byte of randomBytes(REFERRAL_CODE_LENGTH * 2)) {
      if (byte >= 252) {
        continue;
      }
      characters.push(REFERRAL_CODE_ALPHABET.charAt(byte % REFERRAL_CODE_ALPHABET.length));
      if (characters.length === REFERRAL_CODE_LENGTH) {
        break;
      }
    }
  }
  return characters.join('');
}

/**
 * Приводим ввод человека к виду кода: обрезка пробелов и верхний регистр.
 *
 * Строчные буквы — не ошибка: человек мог набрать код с телефона или получить
 * его в письме, где регистр съел шрифт. Всё остальное (дефисы, кириллица,
 * лишняя длина) остаётся как есть — решает `isReferralCode`.
 */
export function normalizeReferralCode(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) {
    return '';
  }
  return raw.trim().toUpperCase();
}

/** Похожа ли строка на код: длина и алфавит. Пустая строка — не код. */
export function isReferralCode(raw: string | null | undefined): boolean {
  return REFERRAL_CODE_RE.test(normalizeReferralCode(raw));
}

/**
 * Нормализация почты для сравнения «это тот же ящик?».
 *
 * Одна и та же почта регулярно приходит в разных видах: почтовые сервисы
 * считают ящиком `ivan@`, `ivan.petrov@` и `ivan+promo@` одно и то же, а регистр
 * и пробелы — дело браузера, который autofill подставил что увидел. Для
 * реферального бонуса «другой аккаунт» — это другой ящик, а не другой набор
 * символов, иначе один человек плодит себе бонусы временными алиасами.
 *
 * Правила держим консервативными: `+` и точки убираем только в локальной части,
 * домен не трогаем (кроме регистра) — этого хватает против типового
 * self-referral, и разные адреса на одном домене не схлопываются в один.
 *
 * Строку без `@` или с пустой локальной частью просто приводим к нижнему
 * регистру: корректность проверяет zod, а сравнивать приходится и то, что уже
 * лежит в базе, — исключений тут бросать некому.
 */
export function normalizeEmailForReferral(email: string): string {
  const lowered = email.trim().toLowerCase();
  const at = lowered.lastIndexOf('@');
  if (at <= 0) {
    return lowered;
  }

  const local = lowered.slice(0, at);
  const plus = local.indexOf('+');
  const localBase = plus === -1 ? local : local.slice(0, plus);
  return `${localBase.replace(/\./g, '')}@${lowered.slice(at + 1)}`;
}

/**
 * Чем читают код: подключение или уже открытая транзакция. Запрос один и тот
 * же, а типы drizzle у них разные, поэтому в параметре оставляем только
 * `select` — единственное, чем пользуетесь.
 */
type CodeReader = Pick<Transaction, 'select'>;

/** Строка «аккаунт с таким кодом» или пустой список. Код уже проверен форматом. */
function findAccountByCode(
  reader: CodeReader,
  code: string,
): Promise<readonly { readonly id: string }[]> {
  return reader
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.referralCode, code))
    .limit(1);
}

/**
 * Судьба кода для интерфейса: `none` | `invalid` | `unknown` | `applied`.
 *
 * Читает базу, но ничего не пишет — этой же функцией пользуется страница
 * `/register`, чтобы сказать «код незнаком» до отправки формы, а не после.
 */
export async function resolveReferralCode(
  db: Db,
  raw: string | null | undefined,
): Promise<ReferralOutcome> {
  const prepared = prepareReferralCode(raw);
  if ('outcome' in prepared) {
    return prepared.outcome;
  }

  const rows = await findAccountByCode(db, prepared.code);
  return outcomeFromRows(rows, prepared.code);
}

/**
 * Тот же разбор, но внутри чужой транзакции — так регистрация видит
 * пригласившего в том же снимке базы, в котором записывает с ним связь.
 */
async function resolveReferralCodeTx(
  tx: Transaction,
  raw: string | null | undefined,
): Promise<ReferralOutcome> {
  const prepared = prepareReferralCode(raw);
  if ('outcome' in prepared) {
    return prepared.outcome;
  }

  const rows = await findAccountByCode(tx, prepared.code);
  return outcomeFromRows(rows, prepared.code);
}

/**
 * Вердикт по одной строке запроса «аккаунт с таким кодом».
 * `code` — уже нормализованный и проверенный по формату.
 */
function outcomeFromRows(
  rows: readonly { readonly id: string }[],
  code: string,
): ReferralOutcome {
  const referrer = rows[0];
  if (referrer === undefined) {
    return { status: 'unknown', code };
  }
  return {
    status: 'applied',
    code,
    referrerAccountId: referrer.id,
    bonusCredits: REFERRAL_BONUS_CREDITS,
  };
}

/**
 * Почта владельца пригласившего аккаунта — нужна, чтобы распознать
 * self-referral. Берём первую строку `users` этого аккаунта: владелец заводился
 * вместе с аккаунтом, а бонус и так принадлежит аккаунту — сравнивать с более
 * поздними участниками команды смысла нет.
 */
async function referrerEmailTx(
  tx: Transaction,
  referrerAccountId: string,
): Promise<string | undefined> {
  const rows = await tx
    .select({ email: users.email })
    .from(users)
    .where(eq(users.accountId, referrerAccountId))
    .limit(1);
  return rows[0]?.email;
}

/**
 * Self-referral приравнивается к незнакомому коду.
 *
 * Один ящик — один бонус: «пригласить себя» через `+promo` или точки в адресе
 * дешевле тарифа, а ловить такие аккаунты постфактум дороже. Ответ отдаём тот
 * же, что для кода, которого нет, — не подсказываем человеку, что «его код
 * существует, но мы его не засчитали»: подсказка учит лишь варьировать алиасы.
 *
 * Чтение почты пригласившего — только при `applied`: при `none`/`invalid`
 * пригласившего нет вовсе, при `unknown` его тоже нет, и каждый лишний запрос
 * внутри транзакции регистрации — это лишняя блокировка строки.
 *
 * Если почты пригласившего не нашли (испорченные данные), оставляем `applied`:
 * догадываться о self-referral по отсутствующей строке опаснее, чем обидеть
 * легитимного пригласившего.
 */
async function rejectSelfReferral(
  tx: Transaction,
  outcome: ReferralOutcome,
  email: string,
): Promise<ReferralOutcome> {
  if (outcome.status !== 'applied') {
    return outcome;
  }

  const referrerEmail = await referrerEmailTx(tx, outcome.referrerAccountId);
  if (referrerEmail === undefined) {
    return outcome;
  }
  if (normalizeEmailForReferral(referrerEmail) !== normalizeEmailForReferral(email)) {
    return outcome;
  }
  return { status: 'unknown', code: outcome.code };
}

/**
 * Разбор ввода до обращения к базе: пустая строка и «не формат» решаются без
 * запроса. Одновременно это единственный путь, которым код попадает в
 * запрос — параметром `like`/`eq` идёт только то, что прошло `isReferralCode`.
 */
function prepareReferralCode(
  raw: string | null | undefined,
): { readonly code: string } | { readonly outcome: ReferralOutcome } {
  const code = normalizeReferralCode(raw);
  if (code === '') {
    return { outcome: { status: 'none' } };
  }
  if (!isReferralCode(code)) {
    return { outcome: { status: 'invalid' } };
  }
  return { code };
}

/**
 * Свободный код для нового аккаунта.
 *
 * Проверка «занято ли» внутри той же транзакции, что и вставка: отдельный
 * индекс `accounts_referral_code_unique` всё равно остаётся последней
 * инстанцией на случай гонки двух регистраций с одним и тем же случайным
 * кодом.
 */
async function pickReferralCode(tx: Transaction): Promise<string> {
  for (let attempt = 0; attempt < REFERRAL_CODE_ATTEMPTS; attempt += 1) {
    const candidate = generateReferralCode();
    const taken = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.referralCode, candidate))
      .limit(1);
    if (taken[0] === undefined) {
      return candidate;
    }
  }

  throw new AppError('internal_error', 'Не удалось выдать реферальный код');
}

/** Необязательные детали регистрации. */
export interface RegisterOptions {
  /**
   * Адрес подтверждён за нас: так работает вход через провайдера (Google и
   * GitHub отдают только проверенные ими почты), поэтому письмо не нужно.
   *
   * `true` — `users.email_verified_at` заполняется сразу, верификационный
   * токен не создаётся и письмо не уходит. Всё остальное (пробный кредит,
   * реферальный код и бонус) работает как обычно: провайдер входа не отменяет,
   * что человек стал клиентом.
   *
   * По умолчанию `false`: обычный путь по паролю, где почту ещё никто не
   * подтверждал.
   */
  readonly verifiedEmail?: boolean;
}

/**
 * Создаёт аккаунт, пользователя-владельца и пробный кредит; если код признан —
 * записывает связь `accounts.referredBy`, но бонус при обычной регистрации
 * НЕ начисляет: он ждёт подтверждения email (`verifyEmail`, раздел 6.2 аудита).
 *
 * Всё в одной транзакции: `referredBy` без аккаунта (или наоборот) — висячая
 * ссылка, по которой потом «забыли» начислить бонус.
 *
 * С `options.verifiedEmail === true` адрес считается подтверждённым извне
 * (вход через Google/GitHub): письмо не создаётся и не отправляется, а
 * реферальный бонус начисляется сразу в этой же транзакции — подтверждать
 * нечего, откладывать выдачу не за чем.
 *
 * @throws AppError('validation_error') — кривой email или короткий пароль.
 * @throws AppError('conflict') — email уже занят.
 * @throws AppError('external_service_error') — письмо не ушло.
 */
export async function registerAccount(
  db: Db,
  input: RegisterInput,
  options: RegisterOptions = {},
): Promise<RegisteredAccount> {
  const data = parseInput(registerInputSchema, input);
  assertPasswordPolicy(data.password);

  const email = data.email;
  const trimmedName = data.accountName?.trim() ?? '';
  const accountName = trimmedName === '' ? emailDomain(email) : trimmedName;
  const emailVerifiedAt = options.verifiedEmail === true ? new Date() : null;

  // bcrypt считается ~250 мс: хешируем до транзакции, чтобы не держать её открытой.
  const passwordHash = await hashPassword(data.password);
  // Токен письма нужен, только если почту ещё надо подтверждать: адрес,
  // подтверждённый провайдером, письма не получает.
  const verification =
    emailVerifiedAt === null
      ? { token: generateToken(), expiresAt: hoursFromNow(VERIFICATION_TTL_HOURS) }
      : null;

  const created = await db
    .transaction(async (tx) => {
      const clash = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (clash[0] !== undefined) {
        throw new AppError('conflict', 'Аккаунт с таким email уже существует');
      }

      // Самому себе бонус не начисляем: сравнение почт — в этом же снимке
      // транзакции, чтение почты пригласившего происходит только при `applied`.
      const referral = await rejectSelfReferral(
        tx,
        await resolveReferralCodeTx(tx, data.referralCode),
        email,
      );
      const referrerAccountId = referral.status === 'applied' ? referral.referrerAccountId : null;
      const referralCode = await pickReferralCode(tx);

      const accountRow = await tx
        .insert(accounts)
        .values({
          name: accountName,
          credits: TRIAL_CREDIT,
          referralCode,
          referredBy: referrerAccountId,
        })
        .returning({ id: accounts.id });
      const accountId = insertedId(accountRow, 'аккаунт');

      const userRow = await tx
        .insert(users)
        .values({ accountId, email, passwordHash, role: 'owner', emailVerifiedAt })
        .returning({ id: users.id });
      const userId = insertedId(userRow, 'пользователя');

      await tx
        .insert(creditTransactions)
        .values({ accountId, delta: TRIAL_CREDIT, reason: 'grant' });

      if (verification !== null) {
        await tx.insert(emailTokens).values({
          userId,
          kind: 'verify',
          tokenHash: verification.token.hash,
          expiresAt: verification.expiresAt,
        });
      } else if (referrerAccountId !== null) {
        // Адрес подтверждён провайдером: `verifyEmail` для такого аккаунта не
        // будет, и бонус надо выдать здесь — той же общей функцией, включая
        // лимит на пригласившего.
        await grantReferralBonusTx(tx, { accountId, referrerAccountId });
      }

      return { userId, accountId, referral };
    })
    .catch((error: unknown) => {
      // Коллизия случайного кода — не «email занят»: человек не должен видеть
      // ошибку про ящик, который он только что придумал.
      if (isUniqueViolation(error, 'referral_code')) {
        throw new AppError('internal_error', 'Не удалось выдать реферальный код');
      }
      if (isUniqueViolation(error)) {
        throw new AppError('conflict', 'Аккаунт с таким email уже существует');
      }
      throw error;
    });

  if (verification === null) {
    // Адрес подтверждён извне (провайдер входа): письма нет и токена тоже.
    return created;
  }

  await sendVerificationEmail({
    to: email,
    link: verificationLink(verification.token.token),
  });
  return created;
}
