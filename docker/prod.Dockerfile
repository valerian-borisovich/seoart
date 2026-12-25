# Прод-образ: multi-stage (многостадийная сборка), собирается только в CI
# (.github/workflows/docker.yml) — на VPS не собираем, серверу не хватает RAM.
#
# Итог: один образ для web / worker / scheduler / миграций.
#   docker build -f docker/prod.Dockerfile -t seoart-prod:local .

# --- base: Node 22 + pnpm 12, та же пара, что в dev (docker/dev.Dockerfile) ---
FROM node:22.23.0-bookworm-slim AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# Кэш реестра pnpm; в стадии deps подключается как buildx cache mount.
ENV npm_config_store_dir=/pnpm-store

RUN npm install --global pnpm@12.21.0

WORKDIR /app

# --- deps: зависимости по манифестам всех workspace-пакетов ---
# Отдельный слой: пока package.json и lockfile не менялись, установка не повторяется.
# devDependencies СОЗНАТЕЛЬНО остаются (без --prod): tsx нужен воркеру для запуска TS,
# drizzle-kit — для миграций; в pnpm NODE_ENV=production их бы вырезал.
FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/agents/package.json packages/agents/
COPY packages/auth/package.json packages/auth/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/

# --frozen-lockfile: ставить ровно то, что зафиксировано в lockfile.
# mount с pnpm-store не попадает в образ, но греет кэш между сборками в CI.
RUN --mount=type=cache,target=/pnpm-store pnpm install --frozen-lockfile

# --- build: production-сборка web ---
FROM deps AS build

COPY . .

# Фиктивные плейсхолдеры ТОЛЬКО для стадии сборки: next build импортирует модули,
# которые на старте валидируют форму окружения (@seoart/shared parseEnv), и без
# переменных сборка падает. Ни в какие сети отсюда ничего не уходит, а в рантайме
# эти ENV не действуют — реальные значения приходят из .env.prod (env_file).
#
# CREDENTIAL_ENCRYPTION_KEY здесь НЕ нужен: сборка проходит и без него (это
# проверено отдельной сборкой), а в рантайме его обязательность обеспечивает
# схема окружения (@seoart/shared), куда значение приходит из .env.prod.
ENV DATABASE_URL=postgres://build:build@localhost:5432/build \
    REDIS_URL=redis://localhost:6379 \
    SMTP_HOST=localhost \
    MAIL_FROM=build@example.invalid \
    APP_URL=http://localhost:3000 \
    SESSION_SECRET=build-time-placeholder-0123456789abcdef0123456789abcdef

RUN pnpm --filter @seoart/web build

# --- runtime: готовое приложение ---
# Из стадии build берём /app целиком: node_modules (с tsx и drizzle-kit),
# собранный .next для web, исходники воркера и миграции packages/db.
# .env и .env.prod в контекст не попадают (см. .dockerignore) — в образ тоже.
FROM base AS runtime

ENV NODE_ENV=production
# Каталог реестра pnpm переезжает в домашнюю директорию: /pnpm-store принадлежит
# root, и под USER node pnpm не смог бы написать туда ни store, ни логи.
ENV npm_config_store_dir=/home/node/pnpm-store

# --chown обязателен: приложение под node пишет в .next/cache (next start)
# и в .storage (обложки), а root-владелец этих путей означал бы EACCES на старте.
COPY --from=build --chown=node:node /app /app

# Каталог обложек: volume `storage` монтируется в /app/.storage, и при первом
# монтировании Docker переносит в него права директории из образа. Без неё volume
# достался бы root, и запись обложек падала бы. .next/cache может отсутствовать
# в образе (next build его создаёт по месту) — создаём заранее. Владелец /app
# меняется отдельно: COPY не трогает директорию-приёмник, а её создал WORKDIR от
# root, и приложению не хватило бы права писать в корень /app.
RUN mkdir -p /app/.storage /app/.next/cache \
  && chown node:node /app /app/.storage /app/.next /app/.next/cache

EXPOSE 3000

# Приложение не работает от root: при компрометации процесса (RCE, обход
# проверки загрузки) у атакующего не будет права писать в слои образа и читать
# файлы других сервисов в контейнере. Все нужные пути выше принадлежат node.
USER node

CMD ["pnpm", "--filter", "@seoart/web", "start"]
