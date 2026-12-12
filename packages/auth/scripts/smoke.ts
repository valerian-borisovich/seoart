/**
 * Ручная сквозная проверка пакета auth против реальной базы и Mailpit:
 * регистрация → письмо → верификация → сессии → сброс пароля → уборка.
 *
 *   docker compose -f docker-compose.dev.yml run --rm --no-deps \
 *     -e DATABASE_URL=postgres://seobot:seobot_dev_password@postgres:5432/seobot_scratch \
 *     web pnpm --filter @seoart/auth exec tsx scripts/smoke.ts
 *
 * С `-e SMOKE_KEEP_DATA=1` скрипт ничего не удаляет и оставляет живую сессию:
 * удобно смотреть результат руками через psql.
 *
 * База должна быть тестовой: скрипт удаляет за собой созданный аккаунт, но
 * чужие данные ему трогать незачем. Вывод — по одной строке на шаг a–h.
 */

import { eq, sql, type Column, type SQL } from 'drizzle-orm';
import {
  accounts,
  createDb,
  creditTransactions,
  emailTokens,
  sessions,
  users,
  type Db,
} from '@seoart/db';
import { getEnv, isAppError, SESSION_TTL_DAYS, type AppErrorCode } from '@seoart/shared';
import {
  confirmPasswordReset,
  createSession,
  getSessionUser,
  registerAccount,
  requestPasswordReset,
  revokeSession,
  TRIAL_CREDIT,
  verifyEmail,
  verifyPassword,
} from '../src/index';

/** HTTP API Mailpit: внутри docker-сети это имя сервиса. */
const MAILPIT_API = process.env.MAILPIT_API_URL ?? 'http://mailpit:8025';

/** Почта прогона: одна и та же, чтобы следующий запуск подчистил остатки прошлого. */
const EMAIL = 'smoke-check@seobot.test';
const PASSWORD = 'correct-horse-battery';
const NEW_PASSWORD = 'another-correct-horse';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

let failures = 0;

/** Проверка с фактом для печати: `credits=1`. */
interface Fact {
  readonly label: string;
  readonly value: string | number | boolean;
  readonly pass: boolean;
}

function fact(label: string, value: string | number | boolean, pass: boolean): Fact {
  return { label, value, pass };
}

/** Шаг печатается одной строкой: OK, только если сошлись все проверки шага. */
function report(step: string, facts: readonly Fact[]): void {
  const summary = facts.map((item) => `${item.label}=${item.value}`).join(' ');
  if (facts.every((item) => item.pass)) {
    console.log(`OK   ${step}: ${summary}`);
    return;
  }
  failures += 1;
  console.log(`FAIL ${step}: ${summary}`);
}

/** Ошибку, которую ждём, возвращаем значением: так удобно проверять её код. */
async function grabError(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => undefined, (error: unknown) => error);
}

function hasCode(error: unknown, code: AppErrorCode): boolean {
  return isAppError(error) && error.code === code;
}

function codeOf(error: unknown): string {
  return isAppError(error) ? error.code : 'ошибки нет';
}

/** Текст доменной ошибки — печатаем, чтобы видеть, что она понятная. */
function messageOf(error: unknown): string {
  return isAppError(error) ? error.message : '';
}

// --- Mailpit ---------------------------------------------------------------

interface MailpitList {
  readonly total: number;
  readonly messages?: readonly { readonly ID: string }[];
}

interface MailpitMessage {
  readonly Subject: string;
  readonly To?: readonly { readonly Address: string }[];
  readonly Text?: string | null;
  readonly HTML?: string | null;
}

async function mailpitDeleteAll(): Promise<void> {
  const response = await fetch(`${MAILPIT_API}/api/v1/messages`, { method: 'DELETE' });
  if (!response.ok) {
    throw new Error(`Mailpit: не удалось очистить ящик (HTTP ${response.status})`);
  }
}

async function mailpitList(): Promise<MailpitList> {
  const response = await fetch(`${MAILPIT_API}/api/v1/messages`);
  if (!response.ok) {
    throw new Error(`Mailpit: список писем (HTTP ${response.status})`);
  }
  return (await response.json()) as MailpitList;
}

/**
 * Ищет письмо с нужной ссылкой и вытаскивает из него токен.
 * Порядок выдачи писем Mailpit не обещает, поэтому ищем по содержимому.
 */
async function mailpitFindLink(
  needle: string,
): Promise<{ subject: string; to: string; token: string } | null> {
  // Ищем подстроку, а не паттерн: «?» и «.» из ссылки иначе развалили бы регэксп.
  const escapedNeedle = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const linkPattern = new RegExp(`${escapedNeedle}([A-Za-z0-9_-]{16,})`);
  const list = await mailpitList();

  for (const summary of list.messages ?? []) {
    const response = await fetch(`${MAILPIT_API}/api/v1/message/${summary.ID}`);
    if (!response.ok) {
      throw new Error(`Mailpit: письмо ${summary.ID} (HTTP ${response.status})`);
    }
    const message = (await response.json()) as MailpitMessage;
    const body = `${message.Text ?? ''}\n${message.HTML ?? ''}`;
    const token = linkPattern.exec(body)?.[1];
    if (token === undefined) {
      continue;
    }
    return { subject: message.Subject, to: message.To?.[0]?.Address ?? '', token };
  }

  return null;
}

// --- Запросы для сверки ----------------------------------------------------

function isHex64(column: Column): SQL<boolean> {
  return sql`${column} ~ '^[0-9a-f]{64}$'`;
}

/** Сколько строк таблицы хранят токен как 64-символьный hex. */
interface HashAudit {
  readonly hex64: number;
  readonly total: number;
}

/** В базе не должно быть открытых токенов: проверяем форму `token_hash`. */
async function auditHashes(db: Db): Promise<{ sessions: HashAudit; emailTokens: HashAudit }> {
  const [sessionRow] = await db
    .select({
      total: sql<number>`count(*)::int`,
      hex64: sql<number>`count(*) filter (where ${isHex64(sessions.tokenHash)})::int`,
    })
    .from(sessions);
  const [tokenRow] = await db
    .select({
      total: sql<number>`count(*)::int`,
      hex64: sql<number>`count(*) filter (where ${isHex64(emailTokens.tokenHash)})::int`,
    })
    .from(emailTokens);

  return {
    sessions: { hex64: sessionRow?.hex64 ?? 0, total: sessionRow?.total ?? 0 },
    emailTokens: { hex64: tokenRow?.hex64 ?? 0, total: tokenRow?.total ?? 0 },
  };
}

async function countUsers(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users);
  return row?.n ?? -1;
}

async function countAccounts(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(accounts);
  return row?.n ?? -1;
}

/** Догоняем остатки прошлых прогонов: удаляем аккаунты вокруг нашего email. */
async function deleteLeftovers(db: Db): Promise<number> {
  const existing = await db
    .select({ accountId: users.accountId })
    .from(users)
    .where(eq(users.email, EMAIL));

  for (const row of existing) {
    await db.delete(accounts).where(eq(accounts.id, row.accountId));
  }
  return existing.length;
}

// --- Прогон ----------------------------------------------------------------

async function main(db: Db): Promise<void> {
  await mailpitDeleteAll();
  const leftovers = await deleteLeftovers(db);
  const mailboxBefore = (await mailpitList()).total;
  console.log(`подготовка: удалено остатков=${leftovers}, писем в ящике=${mailboxBefore}`);

  // a. Регистрация: аккаунт, владелец, trial-кредит, токен, письмо.
  //    Email заведомо грязный — проверяем нормализацию регистра и пробелов.
  const registered = await registerAccount(db, {
    email: `  ${EMAIL.toUpperCase()}  `,
    password: PASSWORD,
  });

  const [account] = await db.select().from(accounts).where(eq(accounts.id, registered.accountId));
  const [user] = await db.select().from(users).where(eq(users.id, registered.userId));
  const creditRows = await db
    .select({ delta: creditTransactions.delta, reason: creditTransactions.reason })
    .from(creditTransactions)
    .where(eq(creditTransactions.accountId, registered.accountId));
  const [verifyTokenRow] = await db
    .select({
      kind: emailTokens.kind,
      usedAt: emailTokens.usedAt,
      expiresAt: emailTokens.expiresAt,
      hex64: isHex64(emailTokens.tokenHash),
    })
    .from(emailTokens)
    .where(eq(emailTokens.userId, registered.userId));
  const verifyMail = await mailpitFindLink('/verify?token=');
  const mailboxAfterRegister = (await mailpitList()).total;
  const issuedInHours =
    verifyTokenRow === undefined ? 0 : (verifyTokenRow.expiresAt.getTime() - Date.now()) / HOUR_MS;
  const emailVerifiedAt = user?.emailVerifiedAt ?? null;
  const hashPrefix = user?.passwordHash.slice(0, 7) ?? 'нет';
  const verifyTokenSummary =
    `${verifyTokenRow?.kind ?? 'нет'} used=${verifyTokenRow?.usedAt === null ? 'null' : 'есть'}` +
    ` hex64=${verifyTokenRow?.hex64 ?? false} срок=${issuedInHours.toFixed(1)}ч`;
  const verifyMailSummary =
    `в ящике=${mailboxAfterRegister}, to=${verifyMail?.to ?? 'нет'}, ` +
    `тема="${verifyMail?.subject ?? 'нет'}"`;

  // Отказ в той же шапке: девять символов и «не email» не должны доходить до базы.
  const shortPassword = await grabError(
    registerAccount(db, { email: 'shorty@seobot.test', password: '123456789' }),
  );
  const brokenEmail = await grabError(
    registerAccount(db, { email: 'this is not an email', password: PASSWORD }),
  );

  report('a регистрация', [
    fact('account', account?.name ?? 'нет', account?.name === 'seobot.test'),
    fact('email', user?.email ?? 'нет', user?.email === EMAIL),
    fact('role', user?.role ?? 'нет', user?.role === 'owner'),
    fact('email_verified_at', String(emailVerifiedAt), emailVerifiedAt === null),
    fact('hash', hashPrefix, hashPrefix === '$2b$12$'),
    fact('credits', account?.credits ?? -1, account?.credits === TRIAL_CREDIT),
    fact(
      'credit_tx',
      `${creditRows.length}×(${creditRows[0]?.reason ?? ''},${creditRows[0]?.delta ?? 0})`,
      creditRows.length === 1 && creditRows[0]?.reason === 'grant' && creditRows[0]?.delta === 1,
    ),
    fact(
      'email_token',
      verifyTokenSummary,
      verifyTokenRow?.kind === 'verify' &&
        verifyTokenRow.usedAt === null &&
        verifyTokenRow.hex64 === true &&
        issuedInHours > 23.9 &&
        issuedInHours < 24.1,
    ),
    fact(
      'письмо',
      verifyMailSummary,
      mailboxAfterRegister === 1 && verifyMail?.to === EMAIL,
    ),
    fact('короткий пароль', codeOf(shortPassword), hasCode(shortPassword, 'validation_error')),
    fact('кривой email', codeOf(brokenEmail), hasCode(brokenEmail, 'validation_error')),
  ]);

  const verifyToken = verifyMail?.token;
  if (verifyToken === undefined) {
    report('b верификация', [fact('токен в письме', 'не найден', false)]);
    return;
  }

  // b. Подтверждение email по токену из письма.
  const verified = await verifyEmail(db, verifyToken);
  const [verifiedUser] = await db
    .select({ emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, registered.userId));
  const [usedVerifyToken] = await db
    .select({ usedAt: emailTokens.usedAt })
    .from(emailTokens)
    .where(eq(emailTokens.userId, registered.userId));

  const sameUserId = verified.userId === registered.userId;
  const emailVerifiedNow = verifiedUser?.emailVerifiedAt instanceof Date;
  const verifyTokenUsed = usedVerifyToken?.usedAt instanceof Date;

  report('b верификация', [
    fact('userId', sameUserId ? 'тот же' : 'чужой', sameUserId),
    fact('email_verified_at', emailVerifiedNow, emailVerifiedNow),
    fact('used_at', verifyTokenUsed, verifyTokenUsed),
  ]);

  // c. Второй проход по той же ссылке обязан отказать.
  const repeatVerify = await grabError(verifyEmail(db, verifyToken));
  report('c повторный verify', [
    fact('код', codeOf(repeatVerify), hasCode(repeatVerify, 'validation_error')),
    fact('текст', messageOf(repeatVerify), messageOf(repeatVerify) !== ''),
  ]);

  // d. Сессии: выдача, чтение, битый токен, отзыв.
  const session = await createSession(db, registered.userId);
  const actor = await getSessionUser(db, session.token);
  const sessionDays = (session.expiresAt.getTime() - Date.now()) / DAY_MS;
  const brokenToken = await getSessionUser(db, `${session.token}x`);
  const emptyToken = await getSessionUser(db, '');
  const [sessionHash] = await db
    .select({ hex64: isHex64(sessions.tokenHash) })
    .from(sessions)
    .where(eq(sessions.userId, registered.userId));
  await revokeSession(db, session.token);
  const afterRevoke = await getSessionUser(db, session.token);

  const sessionDaysOk = sessionDays > SESSION_TTL_DAYS - 0.1 && sessionDays <= SESSION_TTL_DAYS;

  report('d сессии', [
    fact('user', actor?.user.email ?? 'null', actor?.user.email === EMAIL),
    fact('account', actor?.account.name ?? 'null', actor?.account.name === 'seobot.test'),
    fact('срок', `${sessionDays.toFixed(1)}д`, sessionDaysOk),
    fact('token_hash hex64', sessionHash?.hex64 ?? false, sessionHash?.hex64 === true),
    fact('битый токен', brokenToken === null, brokenToken === null),
    fact('пустой токен', emptyToken === null, emptyToken === null),
    fact('после revoke', afterRevoke === null, afterRevoke === null),
  ]);

  // e. Проверка пароля bcrypt.
  const [stored] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, registered.userId));
  const passwordHash = stored?.passwordHash ?? '';
  const goodPassword = await verifyPassword(PASSWORD, passwordHash);
  const badPassword = await verifyPassword('wrong-password-here', passwordHash);

  report('e verifyPassword', [
    fact('верный', goodPassword, goodPassword === true),
    fact('неверный', badPassword, badPassword === false),
  ]);

  // f. Повторная регистрация того же email — в нормальном написании.
  const duplicate = await grabError(registerAccount(db, { email: EMAIL, password: PASSWORD }));
  const sameEmail = await db.select({ id: users.id }).from(users).where(eq(users.email, EMAIL));

  report('f повторная регистрация', [
    fact('код', codeOf(duplicate), hasCode(duplicate, 'conflict')),
    fact('текст', messageOf(duplicate), messageOf(duplicate) !== ''),
    fact('строк с email', sameEmail.length, sameEmail.length === 1),
  ]);

  // g. Сброс пароля: письмо, смена, отзыв всех сессий.
  const liveSession = await createSession(db, registered.userId);
  await requestPasswordReset(db, EMAIL);
  const resetMail = await mailpitFindLink('/reset-password?token=');
  const mailboxAfterReset = (await mailpitList()).total;

  if (resetMail?.token === undefined) {
    report('g сброс пароля', [
      fact('письмо со ссылкой', `в ящике=${mailboxAfterReset}, ссылка не найдена`, false),
    ]);
    return;
  }

  // Короткий пароль — отказ; токен при этом не сгорает, им можно воспользоваться.
  const shortReset = await grabError(confirmPasswordReset(db, resetMail.token, '123456789'));
  await confirmPasswordReset(db, resetMail.token, NEW_PASSWORD);
  const [afterReset] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, registered.userId));
  const resetHash = afterReset?.passwordHash ?? '';
  const oldWorks = await verifyPassword(PASSWORD, resetHash);
  const newWorks = await verifyPassword(NEW_PASSWORD, resetHash);
  const liveStillWorks = await getSessionUser(db, liveSession.token);
  const sessionsLeft = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.userId, registered.userId));

  report('g сброс пароля', [
    fact(
      'письмо',
      `в ящике=${mailboxAfterReset}, to=${resetMail.to}, тема="${resetMail.subject}"`,
      resetMail.to === EMAIL,
    ),
    fact('короткий новый пароль', codeOf(shortReset), hasCode(shortReset, 'validation_error')),
    fact('старый пароль', oldWorks ? 'принят' : 'отклонён', oldWorks === false),
    fact('новый пароль', newWorks ? 'принят' : 'отклонён', newWorks === true),
    fact('сессий осталось', sessionsLeft.length, sessionsLeft.length === 0),
    fact('живая сессия', liveStillWorks === null, liveStillWorks === null),
  ]);

  // h. Аудит хешей и уборка: удаляем аккаунт, каскадом уходят user, токены,
  //    сессии и кредитные транзакции. Сессии к этому шагу отозваны своим же
  //    кодом, поэтому с SMOKE_KEEP_DATA=1 выпускаем ещё одну и ничего не
  //    удаляем — так результат видно из psql.
  const keepData = process.env.SMOKE_KEEP_DATA === '1';
  if (keepData) {
    await createSession(db, registered.userId);
  }

  const audit = await auditHashes(db);
  const facts: Fact[] = [
    fact(
      'sessions hex64',
      `${audit.sessions.hex64}/${audit.sessions.total}`,
      audit.sessions.hex64 === audit.sessions.total,
    ),
    fact(
      'email_tokens hex64',
      `${audit.emailTokens.hex64}/${audit.emailTokens.total}`,
      audit.emailTokens.hex64 === audit.emailTokens.total && audit.emailTokens.total >= 2,
    ),
  ];

  if (keepData) {
    report('h уборка', [...facts, fact('данные', 'SMOKE_KEEP_DATA=1 — оставили для psql', true)]);
    return;
  }

  await db.delete(accounts).where(eq(accounts.id, registered.accountId));
  const tokensLeft = await db
    .select({ id: emailTokens.id })
    .from(emailTokens)
    .where(eq(emailTokens.userId, registered.userId));
  const usersTotal = await countUsers(db);
  const accountsTotal = await countAccounts(db);

  report('h уборка', [
    ...facts,
    fact('токенов после удаления', tokensLeft.length, tokensLeft.length === 0),
    fact('users всего', usersTotal, usersTotal === 0),
    fact('accounts всего', accountsTotal, accountsTotal === 0),
  ]);
}

async function run(): Promise<void> {
  const env = getEnv();
  const db = createDb(env.DATABASE_URL);
  console.log(`база: ${env.DATABASE_URL.replace(/:[^:@/]*@/, ':***@')}`);

  try {
    await main(db);
  } finally {
    await db.$client.end();
  }

  if (failures > 0) {
    console.log(`\nПРОВАЛЕНО ШАГОВ: ${failures}`);
    process.exitCode = 1;
    return;
  }
  console.log('\nВсе шаги a–h прошли.');
}

await run();
