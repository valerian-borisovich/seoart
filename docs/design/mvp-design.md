# Дизайн MVP: AI-агент для SEO-блога (аналог SEObot)

Документ для разработчика. Фиксирует договорённости, границы, схему данных и порядок работ.
Термины — в [`CONTEXT.md`](../../CONTEXT.md), решения — в [`docs/adr/`](../adr/).

- Статус: дизайн согласован, реализация не начата
- Дата: 2026-11-16

## 1. Что строим

SaaS-продукт: клиент вводит URL своего сайта — продукт сам исследует сайт, собирает идеи и ключевые слова, строит контент-план и генерирует SEO-статьи, которые клиент забирает через REST API и публикует у себя.

Референс — seobotai.com. Что у него в ядре: краул сайта → исследование аудитории и ключевиков → контент-план → статья 2000–4000 слов с внутренними и внешними ссылками, обложкой, таблицами и списками → публикация; вокруг ядра — news-генератор, programmatic SEO, YouTube→статья, backlinks, интерактивные мини-инструменты, 50+ языков, интеграции с CMS.

Продукт коммерческий: англоязычный рынок, регистрация, тарифы, лимиты, оплата.

## 2. Принятые решения

| Решение | Выбор | ADR |
|---|---|---|
| Стек | TypeScript-монорепо: Next.js + BullMQ + PostgreSQL + Redis | [0001](../adr/0001-typescript-monorepo.md) |
| Публикация | Pull: REST API + webhook, клиент забирает сам | [0002](../adr/0002-pull-api-publication.md) |
| Генерация | Пайплайн именованных шагов с журналом запусков | [0003](../adr/0003-step-based-pipeline.md) |
| Лимиты | Кредиты: 1 статья = 1 кредит, возврат при провале | [0004](../adr/0004-credit-based-limits.md) |
| Деньги | `BillingProvider` за интерфейсом, Stripe test + ручные кредиты | [0005](../adr/0005-billing-behind-interface.md) |
| LLM | OpenRouter как единый шлюз, модель выбирается на шаг | — |
| Почта | Обычный SMTP (nodemailer), в dev — Mailpit | — |
| Модерация | Режим `review` по умолчанию, `autopilot` — опция проекта | — |
| SEO-данные | MVP: DuckDuckGo, Google Suggest, sitemap; Google-скрапер за флагом | — |
| Картинки | Одна сгенерированная обложка на статью, вставок нет | — |
| Порядок | Сначала сквозной тонкий срез, потом утолщение | — |

## 3. Границы

### В MVP

1. Регистрация по email с верификацией, вход/выход, сессии.
2. Account с одним owner-User; много Project внутри Account.
3. Создание Project по URL, автоматический краул, черновик бренд-профиля.
4. Идеи и ключевые слова из бесплатных источников, контент-план очередью.
5. Генерация статьи шагами: исследование, план, текст, фактчек, внутренние ссылки, обложка, метаданные.
6. Версии статьи, редактирование markdown в UI, одобрение (review).
7. Публичный REST API + webhook + пример клиента.
8. Кредиты, тарифы, Stripe в тестовом режиме, админка себестоимости.
9. Лендинг, страница тарифов, юридические страницы.
10. Расписание генерации и автопилот.

### Не в MVP (следующие итерации)

News-генератор, programmatic SEO, YouTube→статья, backlinks, интерактивные мини-инструменты, push-адаптеры CMS (WordPress первым), команды и роли, полная локализация контента (каркас i18n с локалями en/ru уже стоит, см. M0), Google OAuth (если не понадобится в M0), пул прокси, платные SEO-API, вставки стоковых картинок.

## 4. Архитектура

Процессы:

- `web` — Next.js: публичный сайт, приложение, REST API, приём webhook от платёжного провайдера.
- `worker` — BullMQ-воркер: выполняет шаги пайплайна, ретраи.
- `scheduler` — тикер: раз в 15 минут ставит в очередь статьи, у которых наступил слот.
- `postgres`, `redis`, `mailpit` (только dev).

Поток генерации:

```
scheduler → queue article.generate → worker
  crawl → research → outline → write → fact-check → internal-links → cover-image → meta
  каждая статья: status → review | ready → (approve) → published + webhook
```

Всё состояние — в Postgres. Очередь переносит только идентификаторы (`articleId`, `step`), не полезную нагрузку: перезапуск воркера не теряет данные.

## 5. Окружения и зависимости

**Dev.** Всё запускается в контейнерах; на хост не ставится ничего — запрещено `npm i -g`, `pnpm install` на хосте и появление `node_modules` на хостовой файловой системе. `docker-compose.dev.yml` поднимает инфраструктуру (`postgres`, `redis`, `mailpit`) и сервисы приложения (`web`, `worker`, `scheduler`) из одного dev-образа. Исходники монтируются с хоста (hot reload), а `node_modules` и кэш Next.js лежат в именованных docker volume. Версия pnpm зафиксирована в `docker/dev.Dockerfile`. Команды выполнения — `docker compose -f docker-compose.dev.yml run --rm web pnpm ...` (или корневые pnpm-скрипты `up`, `down`, `logs`, `ps`, `setup`, `typecheck`, `lint`, `test`).

**Prod.** Всё в Docker: образы `web`, `worker`, `scheduler` собираются из одного монорепо, зависимости ставятся внутрь образа (`pnpm install --frozen-lockfile`), исходники не монтируются, миграции применяются при старте, есть healthcheck. `docker-compose.yml` описывает прод-стек.

**Хранилище файлов.** В dev в compose нет MinIO/S3: обложки и артефакты — локальный storage внутри контейнера (провайдер `storage` в `packages/agents`). Смена на внешний хранилище в проде — настройка env, не код.

Порты dev: web `3000`, postgres `5432`, redis `6379`, mailpit UI `8025`, mailpit SMTP `1025`.

## 6. Структура репозитория

```
apps/
  web/          Next.js: лендинг, приложение, REST API, webhook-приёмник биллинга
  worker/       BullMQ-воркер пайплайна + планировщик (два entrypoint)
packages/
  db/           схема Drizzle, миграции, клиент
  agents/       шаги пайплайна, провайдеры (LLM, SERP, storage, mail)
  shared/       типы, zod-схемы, константы, ошибки
docs/
  adr/          решения
  design/       этот документ
CONTEXT.md      глоссарий
docker-compose.yml       прод
docker-compose.dev.yml   инфраструктура для разработки
```

## 7. Модель данных

Все таблицы с `id uuid`, `created_at`, `updated_at`. Везде, где есть данные клиента, присутствует `account_id` — права проверяются по нему.

**accounts** — `name`, `plan_id`, `credits`, `trial_used_at`.
**users** — `account_id`, `email` (unique), `password_hash`, `role` (`owner`|`admin`), `email_verified_at`.
**sessions** — `user_id`, `token_hash`, `expires_at`.
**email_tokens** — `user_id`, `kind` (`verify`|`reset`), `token_hash`, `expires_at`, `used_at`.
**projects** — `account_id`, `name`, `url`, `language`, `brand_summary`, `mode` (`review`|`autopilot`), `posts_per_week`, `preferred_weekday`, `preferred_hour`, `timezone`, `status` (`new`|`crawling`|`ready`|`error`), `last_crawl_at`, `next_run_at`.
**project_pages** — `project_id`, `url`, `path`, `title`, `description`, `summary`, `is_key`. Уникально `(project_id, path)`.
**keywords** — `project_id`, `phrase`, `intent`, `source`, `priority`, `volume`, `difficulty`. Уникально `(project_id, phrase)`.
**ideas** — `project_id`, `keyword_id`, `title`, `angle`, `priority`, `not_before`, `status` (`planned`|`used`|`skipped`).
**articles** — `project_id`, `idea_id`, `slug`, `title`, `status` (`planned`|`generating`|`review`|`ready`|`published`|`failed`), `current_version_id`, `cover_path`, `published_at`, `error`. Уникально `(project_id, slug)` и `(project_id, idea_id)`.
**article_versions** — `article_id`, `version`, `markdown`, `html`, `outline` (jsonb), `meta_title`, `meta_description`, `meta_keywords`, `reading_time`.
**step_runs** — `article_id`, `step`, `attempt`, `status`, `error`, `started_at`, `finished_at`. Уникально `(article_id, step, attempt)`.
**llm_calls** — `account_id`, `project_id`, `article_id`, `step`, `model`, `prompt_tokens`, `completion_tokens`, `cost_usd`.
**credit_transactions** — `account_id`, `delta`, `reason` (`grant`|`spend`|`refund`|`adjust`), `article_id`.
**plans** — `id` (slug), `name`, `price_usd`, `credits_per_period`, `max_projects`, `is_active`.
**subscriptions** — `account_id`, `provider`, `provider_ref`, `plan_id`, `status`, `current_period_end`, `credits_snapshot`.
**api_keys** — `account_id`, `name`, `prefix`, `hash`, `last_used_at`, `revoked_at`.
**webhooks** — `project_id`, `url`, `secret`, `events` (jsonb), `is_active`.

Инварианты:

- Slug статьи не меняется после создания; перегенерация — новая `article_version`, slug тот же.
- Списание кредита, создание статьи и постановка задачи — одна транзакция.
- `(project_id, idea_id)` в articles уникален: повторный запуск не создаёт дубль.
- Смена тарифной сетки не меняет историю: в `subscriptions.credits_snapshot` фиксируется, сколько кредитов дал купленный тариф.

## 8. Пайплайн шагов

| Шаг | Делает | Источник данных | Модель |
|---|---|---|---|
| `crawl` | sitemap + главная + до 40 ключевых страниц → ProjectPage, бренд-профиль | сайт клиента | дешёвая |
| `research` | по ключевику идеи: выдача (DDG), вопросы людей (Suggest), 3–5 источников с тезисами | SerpProvider | дешёвая |
| `outline` | план разделов с тезисами, целевая длина, intents | Idea + research | средняя |
| `write` | markdown статьи: заголовки H2/H3, списки, таблицы, выводы | outline + research | сильная |
| `fact-check` | проверка утверждений по источникам, правка галлюцинаций и опечаток, список цитат | статья + research | сильная |
| `internal-links` | вставка ссылок на ProjectPage и связанные Article, внешние ссылки на источники | статья + ProjectPage | дешёвая |
| `cover-image` | обложка 1200×630, сохранение в хранилище | промпт из заголовка | image API |
| `meta` | meta title, description, keywords, slug, reading time, теги | статья | дешёвая |

Правила:

- Каждый шаг — функция `(input: zod-схема) => zod-схема`, артефакты пишутся в БД; шаг можно перезапустить отдельно.
- Попытки: 3 на шаг, экспоненциальная пауза 30 с / 2 мин / 10 мин. Исчерпали — статья `failed` с текстом ошибки, кредит возвращается.
- Каждый вызов модели пишется в `llm_calls` с оценкой стоимости; промпты версионируются в коде (`packages/agents/prompts`).
- Язык статьи = `projects.language`; длина по умолчанию 1500–2500 слов для MVP.

## 9. Кредиты, тарифы, оплата

- Генерация списывает 1 кредит при старте; провал — возврат через `credit_transactions`.
- `plans` в БД, стартовая сетка: Free (`0`, 1 кредит на пробу, 1 проект), Starter `$49` (30 кредитов, 1 проект), Growth `$99` (100 кредитов, 3 проекта). Цифры — гипотеза, меняются без релиза.
- Trial: 1 кредит без карты, обязательная верификация email, лимит регистраций по IP.
- Stripe в тестовом режиме: Checkout Session на тариф, webhook `invoice.paid` / `customer.subscription.deleted`, идемпотентность по `provider_ref`.
- Админка: список Account, баланс кредитов, ручное начисление/списание, все `llm_calls` с суммой, средняя себестоимость статьи, очередь и упавшие задачи с кнопкой перезапуска.

## 10. Публичный API и webhook

Аутентификация: заголовок `x-api-key`.

```
GET /api/v1/articles?page=0&limit=10
GET /api/v1/articles/:slug
GET /api/v1/categories
GET /api/v1/tags
GET /api/v1/articles?category=:slug&page=0&limit=10
```

Формат статьи — совместимый по смыслу с SEObot, чтобы клиентам было легко:

```json
{
  "id": "uuid",
  "slug": "post-slug",
  "title": "...",
  "headline": "...",
  "metaDescription": "...",
  "metaKeywords": "...",
  "outline": "## ...",
  "html": "<p>...</p>",
  "markdown": "## ...",
  "readingTime": 7,
  "image": "https://cdn.example.com/media/articles/...",
  "tags": [{ "title": "SEO", "slug": "seo" }],
  "category": { "title": "Guides", "slug": "guides" },
  "relatedPosts": [{ "slug": "other", "headline": "..." }],
  "published": true,
  "publishedAt": "2026-11-16T10:00:00.000Z"
}
```

Отдаются только статьи в статусе `ready` или `published`. Черновики в API не видны.

Webhook: `POST` на URL клиента, событие `article.published`, заголовок `x-seoart-signature: sha256=<HMAC(secret, rawBody)>`, три попытки с паузой, журнал доставок.

## 11. Экраны

- `/` лендинг: заголовок, как работает, примеры, тарифы, CTA.
- `/pricing`, `/terms`, `/privacy`.
- `/register`, `/login`, `/verify`, `/reset-password`.
- `/app` — список Project, кнопка «Add site».
- `/app/projects/:id` — настройки (URL, язык, режим, расписание), контент-план, идеи, статьи.
- `/app/projects/:id/articles/:articleId` — просмотр и правка markdown, превью, кнопки Approve / Publish / Regenerate, себестоимость.
- `/app/settings` — API-ключи, webhooks, смена пароля.
- `/admin` — только для `role=admin`: аккаунты, кредиты, себестоимость, очередь.

## 12. Безопасность и злоупотребления

- **SSRF.** Краул принимает URL от пользователя: резолвим DNS и запрещаем приватные диапазоны (`127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `::1`, `fc00::/7`), проверяем каждый редирект отдельно, лимит размера ответа 2 МБ и таймаут 10 с.
- **Ключи API** — хранится только хеш; показываем полный ключ один раз при создании.
- **Пароли** — bcrypt, минимум 10 символов; сессии — httpOnly cookie, срок 30 дней, хеш токена в БД.
- **Rate limits** — на регистрацию, на генерацию, на публичный API (по ключу).
- **Trial abuse** — верификация email обязательна, ограничение регистраций с одного IP, ручная блокировка в админке.
- **Промпт-инъекции из крауленных страниц** — контент сайта клиента передаётся модели как данные, инструкции извлекаются только из наших шаблонов; результаты шагов валидируются схемой.
- Секреты — только через env, в репозиторий не попадают; `.env.example` с описанием.

## 13. Этапы и критерии готовности

**M0 — каркас.** Монорепо, pnpm-workspaces, Drizzle-схема и миграции, `docker-compose.dev.yml`, auth (регистрация/вход/верификация), i18n-каркас, лендинг-заглушка.
Готово, когда: `docker compose -f docker-compose.dev.yml up -d` поднимает приложение, регистрация и вход работают, миграции применяются с нуля.

**M1 — сквозной срез.** Создание Project по URL, `crawl`, `research`, `outline`, `write`, `meta`, обложка, выдача статьи через API.
Готово, когда: ввёл URL → через несколько минут статья доступна в `GET /api/v1/articles`, себестоимость видна в админке, повторный запуск не создаёт дубль.

**M2 — качество и контроль.** Контент-план на 30 идей, `fact-check`, `internal-links`, версии, редактор и одобрение в UI, режимы `review`/`autopilot`.
Готово, когда: статья проходит ревью и правку в интерфейсе, перегенерация создаёт версию, откат работает.

**M3 — интеграция наружу.** Публичный API целиком, webhooks с подписью, пример клиента (Next.js/Astro), документация.
Готово, когда: по инструкции сторонний проект за 10 минут рендерит статьи и получает webhook.

**M4 — деньги.** Plans, кредиты, Stripe test-режим, админка, лендинг и юридические страницы, письма.
Готово, когда: оплата в тестовом режиме начисляет кредиты, провал генерации возвращает кредит, лендинг опубликован.

**M5 — автопилот.** Scheduler, next_run_at, ретраи, письма «черновик готов», лимиты.
Готово, когда: Project сам генерирует N статей в неделю без участия человека, а сбой чинится ретраем или кнопкой в админке.

## 14. Открытые вопросы

1. Юрлицо и страна для платежей: без него Stripe/2Checkout не подключаются (в MVP не блокирует).
2. Прокси для Google-скрапера: покупать или жить на бесплатных источниках (решаем после M1).
3. Конкретные модели OpenRouter по шагам — подбираем на первом живом прогоне по цене и качеству.
4. Домен и VPS для продакшена.
5. Нужен ли Google OAuth в MVP.

## 15. Окружение и версии

Машина разработки: Debian 13, 48 ГБ RAM, 2×RTX 3060 (не используются: генерация через платные API), Docker 29.9 + Compose v5.7, Node 22.23.

Версии на момент написания (зафиксировать lockfile): next 16.4.6, react 19.3.1, typescript 7.0.2, drizzle-orm 0.45.4, drizzle-kit 0.31.11, bullmq 6.7.6, ioredis 6.0.0, zod 4.6.7, cheerio 1.2.0, nodemailer 10.6.0, bcryptjs 3.0.3, postgres 4.1.1, openai 7.57.0, tailwindcss 4.3.5.

Замечания:

- pnpm ставится в dev-образ через `docker/dev.Dockerfile`; на хост ничего не ставится (запрещено: `npm i -g pnpm`, corepack, `pnpm install` на хосте).
- TypeScript 7 — новая мажорная версия; если сборка заспорит, откатываемся на 5.x.
- Redis уже есть в Docker на машине под другими проектами; наш контейнер поднимаем на отдельном порту, чтобы не мешать.

## 16. Соглашения по коду

- TypeScript strict, без `any` в публичных границах; валидация входов — zod.
- Слои: `web` и `worker` не содержат доменной логики, только оркестрацию; правила — в `packages/agents` и `packages/db`.
- Миграции только через drizzle-kit, ручных правок схемы в БД нет.
- Ранние выходы вместо вложенных условий; типизированные ошибки (`AppError` с кодом) вместо строк.
- Имена сущностей — как в `CONTEXT.md`; новые термины сначала попадают в глоссарий, потом в код.
- Коммиты — по этапам (M0…M5), каждый этап оставляет репозиторий в рабочем состоянии.
