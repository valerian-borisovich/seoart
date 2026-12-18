#!/usr/bin/env bash
# Деплой/обновление прод-стека на VPS.
#
# Предусловия (см. docs/deploy.md): в репозитории лежит .env.prod, CI выложил
# образ в ghcr.io. Обновление — обычный цикл: push в main → Actions соберут
# образ → на VPS запустить ./deploy.sh.
set -euo pipefail
cd "$(dirname "$0")"

# --env-file обязателен: переменные для подстановки ${...} в compose-файле
# (в том числе POSTGRES_* для БД) берутся из .env.prod, а не из левого рядом .env.
compose() {
  docker compose -f docker-compose.prod.yml --env-file .env.prod "$@"
}

# 1. Свежие образы (приложение — из ghcr.io, базы — из реестров).
echo "==> pull: тянем образы"
compose pull

# 2. Инфраструктура: поднимаем postgres/redis и ждём их healthcheck'ов.
echo "==> postgres + redis"
compose up -d --wait postgres redis

# 3. Миграции одноразовым контейнером (приложение ещё не поднимали).
echo "==> миграции"
compose run --rm --no-deps web pnpm --filter @seoart/db migrate

# 4. Весь стек: web, worker, scheduler, caddy.
echo "==> up: весь стек"
compose up -d

echo "==> готово"
compose ps
