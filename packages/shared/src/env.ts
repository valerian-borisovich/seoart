/**
 * Строгая валидация переменных окружения (полный список — в .env.example).
 *
 * Логика одна: приложение не стартует с кривым окружением. Ошибку бросаем на
 * старте с перечнем проблем по каждой переменной, а не получаем `undefined`
 * в случайном месте через час работы воркера.
 */

import { z } from 'zod';

import { DEFAULT_CLIENT_MARKUP_PERCENT, isFreeModel } from './client-pricing';

type EnvIssue = z.ZodError['issues'][number];

/**
 * Пустая строка в `.env` (например `SMTP_USER=`) означает «не задано»,
 * а не «значение — пустая строка». Приводим к undefined, чтобы сработали
 * default'ы и `.optional()`.
 */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Порт приходит строкой из env; наружу отдаём целое число. */
const portFromEnv = (fallback: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ error: 'ожидалось число, например 3000' })
      .int({ error: 'ожидалось целое число' })
      .min(1, { error: 'порт должен быть больше 0' })
      .max(65535, { error: 'порт должен быть меньше 65536' })
      .default(fallback),
  );

/**
 * Булев флаг из env: наружу приходит `true`/`false`, а не строка.
 *
 * `z.coerce.boolean()` тут не годится: в JS `Boolean('false')` — это `true`,
 * поэтому выключенный флаг оказался бы включённым. Принимаем строго строки
 * `'true'` и `'false'`; пустая строка — «не задано» (общее соглашение `.env`),
 * то есть default. Всё остальное (`yes`, `1`, `вкл`) — ошибка валидации на
 * старте: опечатка в флаге должна быть видна сразу, а не молча означать
 * «выключено».
 *
 * `fallback` — строка, а не boolean: default прогоняется через внутреннюю
 * схему, то есть должен быть допустимым значением перечисления.
 */
const boolFromEnv = (fallback: 'true' | 'false') =>
  z.preprocess(
    emptyToUndefined,
    z
      .enum(['true', 'false'], { error: 'допустимы только true | false' })
      .default(fallback)
      .transform((value) => value === 'true'),
  );

const envSchemaBase = z.object({
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(['development', 'test', 'production'], {
      error: 'допустимы development | test | production',
    }).default('development'),
  ),
  LOG_LEVEL: z.preprocess(
    emptyToUndefined,
    z.enum(['debug', 'info', 'warn', 'error'], {
      error: 'допустимы debug | info | warn | error',
    }).default('info'),
  ),
  DATABASE_URL: z.url({ error: 'ожидался URL, например postgres://user:pass@host:5432/db' }),
  /**
   * Redis нужен воркеру (BullMQ-очереди) и планировщику; web очереди не
   * использует и обязан стартовать без `REDIS_URL` (например, при проверке
   * сайта без поднимания redis). Пустая строка/отсутствие — `undefined`,
   * кривой непустой URL — ошибка валидации на старте.
   */
  REDIS_URL: z.preprocess(
    emptyToUndefined,
    z.url({ error: 'ожидался URL, например redis://host:6379' }).optional(),
  ),
  SMTP_HOST: z.string().min(1, { error: 'ожидалось непустое значение хоста' }),
  SMTP_PORT: portFromEnv(1025),
  SMTP_USER: z.preprocess(emptyToUndefined, z.string().optional()),
  SMTP_PASSWORD: z.preprocess(emptyToUndefined, z.string().optional()),
  MAIL_FROM: z.email({ error: 'ожидался email, например no-reply@example.com' }),
  APP_URL: z.url({ error: 'ожидался URL, например http://localhost:3000' }),
  /**
   * Приоритетный публичный адрес для ссылок в письмах (подтверждение email,
   * сброс пароля). Пустая строка — «не задано»: тогда берётся хост самого
   * запроса (x-forwarded-host / host), а в самом последнем случае — APP_URL.
   * Для ngrok можно задать вручную: https://e9c2-xxxx.ngrok-free.app
   */
  PUBLIC_URL: z.preprocess(
    emptyToUndefined,
    z
      .url({ error: 'ожидался URL, например https://e9c2-xxxx.ngrok-free.app' })
      .optional(),
  ),
  /**
   * UUID аккаунта витрины — чьи статьи показывают публичные `/blog` и `/news`.
   * Витрина показывает статьи проектов одного аккаунта (нашего SEOArt), а не
   * всех клиентов: `articles.project_id → projects.account_id`.
   *
   * Пустая строка/отсутствие — `undefined`: витрина пуста (fail closed), а не
   * «показывает всех». Кривое значение — ошибка старта: опечатка в UUID
   * означала бы пустой блог без объяснения причины.
   */
  SHOWCASE_ACCOUNT_ID: z.preprocess(
    emptyToUndefined,
    z.uuid({ error: 'ожидался UUID аккаунта витрины' }).optional(),
  ),
  SESSION_SECRET: z.string().min(32, {
    error: 'нужно не менее 32 символов, сгенерировать: openssl rand -hex 32',
  }),
  /**
   * Ключ шифрования сохранённых секретов клиентов в `credentials` (64 hex-символа,
   * 32 байта). В продакшене обязателен: без него `credential-vault` выводит ключ
   * из `SESSION_SECRET` (`sha256(SESSION_SECRET)`), и смена `SESSION_SECRET` делает
   * уже сохранённые секреты нечитаемыми. Потеря или смена ключа = потеря секретов,
   * поэтому копию ключа хранят вместе с бэкапами, вне VPS.
   *
   * Пустая строка/отсутствие — «не задано» (dev-режим с fallback на
   * SESSION_SECRET). В production отсутствие уже не разрешено: см. `superRefine`
   * ниже по файлу.
   */
  CREDENTIAL_ENCRYPTION_KEY: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, {
        error:
          'ожидалось 64 hex-символа, сгенерировать: openssl rand -hex 32',
      })
      .optional(),
  ),
  WEB_PORT: portFromEnv(3000),

  // --- Флаги интерфейса ---
  /**
   * Переключатель языка (EN/RU) в шапке. По умолчанию выключен: интерфейс
   * всегда английский, `?lang=` и cookie `seoart_locale` игнорируются, а
   * `/api/locale` не выставляет cookie. Включается строго `'true'` —
   * `true` | `false`, всё остальное отклоняется на старте.
   *
   * ru-словарь и тесты паритета при выключенном флаге остаются в коде:
   * флаг убирает только вход в другой язык, а не сам перевод.
   */
  LOCALE_SWITCHER_ENABLED: boolFromEnv('false'),

  // --- Вход через внешних провайдеров: Google и GitHub ---
  /**
   * Четыре ключи — `.optional()` так же, как ключи LLM: приложение обязано
   * запускаться без них. Проверяет «ключ задан» не окружение, а ручка входа
   * (`/api/auth/oauth/[provider]`): без ключа она отвечает redirect на
   * `/login?oauth_error=not_configured`, а не роняет старт и не отвечает 500.
   *
   * Секреты в репозиторий и в `.env` не пишут: передают на время команды
   *   docker compose -f docker-compose.dev.yml run --rm web \
   *     -e GOOGLE_CLIENT_ID=... -e GOOGLE_CLIENT_SECRET=... <команда>
   * Redirect URI, который регистрируют у провайдера (обязательно один в один
   * с `APP_URL`): http://localhost:3000/api/auth/oauth/<provider>/callback
   */
  GOOGLE_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  GOOGLE_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  GITHUB_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  GITHUB_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),

  // --- Языковые модели через OpenRouter ---
  /**
   * Имя провайдера LLM зафиксировано явно: пайплайн умеет говорить только с
   * OpenRouter (шлюз к нескольким вендорам одним API). Значение вне списка —
   * ошибка на старте, а не молчаливый запрос в неизвестный шлюз.
   */
  LLM_PROVIDER: z.preprocess(
    emptyToUndefined,
    z.enum(['openrouter'], {
      error: 'пока поддерживается только openrouter',
    }).default('openrouter'),
  ),
  /**
   * Ключи провайдеров — `.optional()`: тесты и dev-контейнер должны
   * запускаться без них. Проверка «ключ задан» живёт в самом провайдере
   * (`@seoart/agents`, llm/images), где реально уходит запрос: там ошибка
   * типизирована `AppError` и попадает в журнал Run, а не роняет старт.
   */
  OPENROUTER_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /** Шлюз OpenRouter; для тестов и прокси можно указать свой. */
  OPENROUTER_BASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .url({ error: 'ожидался URL, например https://openrouter.ai/api/v1' })
      .default('https://openrouter.ai/api/v1'),
  ),
  /**
   * Модель для «сильных» шагов (write, fact-check). Значение — id OpenRouter.
   * Рабочая бесплатная модель (`baidu/ernie-5.5-flash-preview:free`) зафиксирована
   * в `.env.example`/`.env`; запасная — `recursive/flint-v1.0:free`.
   */
  OPENROUTER_MODEL_STRONG: z.preprocess(emptyToUndefined, z.string().optional()),
  /**
   * Модель для «дешёвых» шагов (crawl, research, meta, internal-links).
   * Рабочая бесплатная модель (`particle-ai/particle-1:free`) зафиксирована
   * в `.env.example`/`.env`; запасная — `nvidia/nemotron-3.5-super-vl:free`.
   */
  OPENROUTER_MODEL_FAST: z.preprocess(emptyToUndefined, z.string().optional()),
  /**
   * Запасные модели при отказе основной (429, пустой ответ, таймаут, 5xx): список через
   * запятую, пустые элементы отбрасываются. Цепочка повторных попыток начинается
   * с запрошенной модели, дальше эти идут по порядку. Пустая строка — «не задано»,
   * то есть дефолтный список проверенных бесплатных моделей. Замыкает цепочку
   * платный запасной — `OPENROUTER_PAID_FALLBACK` (в `freeOnly` его нет).
   */
  OPENROUTER_MODEL_FALLBACKS: z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() !== ''
        ? value.split(',').map((item) => item.trim()).filter((item) => item !== '')
        : undefined,
    z
      .array(z.string().min(1))
      .default(['recursive/flint-v1.0:free', 'nvidia/nemotron-3.5-super-vl:free']),
  ),
  /**
   * Платный запасной (последняя попытка цепочки моделей): одно id OpenRouter.
   * Бесплатный пул провайдера делит лимит на всех, и когда он закрыт 429-м
   * у основной и обеих бесплатных запасных, дешёвая платная модель стоит
   * доли цента и спасает прогон вместо возврата кредита.
   *
   * id публичный, секретом не является и лежит в `.env.example` открыто.
   * Используется ТОЛЬКО в обычном режиме (`budget_decision = 'normal'`, то
   * есть деньги на тарифе ещё есть): в режиме `freeOnly` цепочка собирается
   * только из `:free`-моделей, и этот id в неё не попадает ни при каких
   * настройках (проверено тестом).
   */
  OPENROUTER_PAID_FALLBACK: z.preprocess(
    emptyToUndefined,
    z.string().min(1, { error: 'ожидался id модели, например deepseek/deepseek-v4.1-flash-1017' })
      .default('deepseek/deepseek-v4.1-flash-1017'),
  ),

  // --- Биллинг: наценка и переход на бесплатные модели ---
  /**
   * Наценка к реальной стоимости LLM, процентов **сверху**: 20 — это
   * real $1 → client $1.20 (правило — `clientCostUsd` в `@seoart/shared`).
   * Целое 0..100: 0 — работаем по себестоимости, 100 — не дороже двойной
   * себестоимости. Значение фиксируется на каждой строке `llm_calls`
   * (`markup_percent`), поэтому правка переменной не переписывает историю.
   */
  CLIENT_MARKUP_PERCENT: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ error: 'ожидалось целое число процентов, например 20' })
      .int({ error: 'ожидалось целое число процентов, например 20' })
      .min(0, { error: 'наценка не может быть отрицательной' })
      .max(100, { error: 'наценка не может быть больше 100 процентов' })
      .default(DEFAULT_CLIENT_MARKUP_PERCENT),
  ),
  /**
   * Бесплатная модель для «сильных» шагов: на неё уходит прогон, когда денежный
   * бюджет тарифа исчерпан (`accounts.budget_policy = 'free'`). Значение —
   * публичный id OpenRouter с суффиксом `:free`, секретом не является и лежит
   * в `.env.example` открыто. Суффикс проверяется: платная модель под именем
   * «бесплатной» означала бы молчаливый расход бюджета после его исчерпания.
   */
  FREE_MODEL_STRONG: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .min(1)
      .refine(isFreeModel, { error: 'ожидался id бесплатной модели с суффиксом :free' })
      .default('baidu/ernie-5.5-flash-preview:free'),
  ),
  /** Бесплатная модель для «дешёвых» шагов при исчерпанном бюджете. */
  FREE_MODEL_FAST: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .min(1)
      .refine(isFreeModel, { error: 'ожидался id бесплатной модели с суффиксом :free' })
      .default('particle-ai/particle-1:free'),
  ),

  // --- Генерация изображений (обложки) ---
  OPENAI_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  /** Модель Images API; не задана — провайдер берёт свою DEFAULT_IMAGE_MODEL. */
  OPENAI_IMAGE_MODEL: z.preprocess(emptyToUndefined, z.string().optional()),

  // --- Хранилище файлов (обложки, загрузки) ---
  /**
   * Каталог внутри контейнера. `.env` его не создаёт и в git он не попадает:
   * для дев-машины лучше завести на него volume, иначе файлы лягут в bind-mount
   * репозитория. Значение absolute, чтобы путь не зависел от cwd процесса.
   */
  STORAGE_DIR: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .min(1, { error: 'ожидался путь, например /app/.storage' })
      .default('/app/.storage'),
  ),
});

/**
 * Кросс-правила, которые нельзя выразить одной схемой поля.
 *
 * `CREDENTIAL_ENCRYPTION_KEY` в production обязателен. Без него
 * `credential-vault` выводит ключ из `SESSION_SECRET`, и смена `SESSION_SECRET`
 * (обычная операция при утечке) делает уже сохранённые секреты клиентов
 * нечитаемыми — то есть молча теряет их. В dev и тесте ключ по-прежнему
 * опционален: там секреты не боевые, а падать на каждом клоне репозитория
 * окружение не должно.
 *
 * Проверка в схеме окружения, а не внутри `credential-vault`: она относится ко
 * всем процессам приложения сразу и не зависит от того, сохранён ли уже хоть
 * один клиентский секрет.
 */
const envSchema = envSchemaBase.superRefine((env, ctx) => {
  if (env.NODE_ENV !== 'production' || env.CREDENTIAL_ENCRYPTION_KEY !== undefined) {
    return;
  }
  ctx.addIssue({
    code: 'custom',
    path: ['CREDENTIAL_ENCRYPTION_KEY'],
    message: 'в production ключ обязателен, сгенерировать: openssl rand -hex 32',
    input: env.CREDENTIAL_ENCRYPTION_KEY,
  });
});

/** Валидированный набор переменных окружения. */
export type Env = z.infer<typeof envSchema>;

/** Источник значений: process.env или то, что передал вызывающий код. */
export type EnvSource = Record<string, string | undefined>;

/**
 * Переменная не задана — то её вовсе нет, то пришла пустой строкой.
 * Смотрим в исходник, потому что по самой zod-issue отличить «нет значения»
 * от «значение не подошло» нельзя: payload почти одинаков.
 * Вложенных полей в схеме нет, поэтому путь из одного сегмента — это имя
 * переменной; для остальных путей причину отдаём текстом zod.
 *
 * `custom`-issue (кросс-правила вроде «ключ обязателен в production») текст
 * несёт сама и он содержательнее, чем «не задана», — не подменяем его.
 */
function isNotSet(issue: EnvIssue, source: EnvSource): boolean {
  if (issue.code === 'custom' || issue.path.length !== 1) {
    return false;
  }
  const raw = source[issue.path.map(String).join('.')];
  return raw === undefined || raw.trim() === '';
}

function formatIssue(issue: EnvIssue, source: EnvSource): string {
  const path = issue.path.map(String).join('.');
  const label = path === '' ? 'окружение' : path;
  const reason = isNotSet(issue, source) ? 'переменная не задана' : issue.message;
  return `  - ${label}: ${reason}`;
}

/**
 * Проверить окружение и вернуть типизованный объект.
 * Чистая функция: источник передаётся аргументом, process.env только по умолчанию.
 *
 * @throws Error со списком невалидных или отсутствующих переменных.
 */
export function parseEnv(source: EnvSource = process.env): Env {
  const result = envSchema.safeParse(source);
  if (result.success) {
    return result.data;
  }
  const problems = result.error.issues.map((issue) => formatIssue(issue, source)).join('\n');
  throw new Error(
    `Окружение не прошло проверку:\n${problems}\n` +
      'Полный список переменных и примеры — в .env.example',
  );
}

let cached: Env | undefined;

/**
 * Окружение процесса: расшифровывается один раз при первом обращении
 * и дальше переиспользуется. Бросает ту же ошибку, что и `parseEnv`.
 */
export function getEnv(): Env {
  if (cached !== undefined) {
    return cached;
  }
  cached = parseEnv();
  return cached;
}
