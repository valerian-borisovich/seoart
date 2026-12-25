#!/usr/bin/env bash
# Бэкап прод-стека: дамп Postgres + архив тома storage (обложки статей).
#
#   ./scripts/backup.sh                      # в ./backups
#   BACKUP_DIR=/mnt/disk/backups ./scripts/backup.sh
#
# Ротация: в конце оставляем по 14 последних файлов каждого типа (при дневном
# cron — две недели). Копию хотя бы одного свежего бэкапа стоит уносить с VPS:
# архив на том же сервере от гибели диска не спасает.
set -euo pipefail
# Права на вывод: в дампе — пароли, токены и почты клиентов, в архиве тома —
# обложки. umask 077 даёт всем новым файлам 600, а каталогам 700: на VPS каталог
# иначе читают другие сервисы, у которых нет права на клиентские данные.
umask 077
# Скрипт лежит в scripts/, а compose-файл и .env.prod — в корне репозитория.
cd "$(dirname "$0")/.."

BACKUP_DIR="${BACKUP_DIR:-./backups}"
# Метка времени в UTC: файлы складываются по имени в хронологическом порядке.
STAMP="$(date -u +%Y-%m-%dT%H%M%SZ)"

mkdir -p "$BACKUP_DIR"
# mkdir наследует umask, но каталог мог существовать с правами шире — ставим 700 явно.
chmod 700 "$BACKUP_DIR"
# docker run принимает только абсолютный путь на хосте.
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"

compose() {
  docker compose -f docker-compose.prod.yml --env-file .env.prod "$@"
}

# 1. Дамп БД: pg_dump внутри контейнера postgres, gzip на лету.
# --clean --if-exists: дамп можно накатить на непустую базу без ручных drop.
echo "==> дамп базы"
compose exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' \
  | gzip > "$BACKUP_DIR/seoart-db-$STAMP.sql.gz"
# 600 явно: если файл с таким именем уже был, перенаправление только перезаписало
# содержимое и сохранило прежние права.
chmod 600 "$BACKUP_DIR/seoart-db-$STAMP.sql.gz"

# 2. Архив тома storage: имя тома — «<проект>_<volume>» из compose (name: seoart-prod).
echo "==> архив тома storage"
docker run --rm \
  -v seoart-prod_storage:/data:ro \
  -v "$BACKUP_DIR:/backup" \
  alpine:3.21 \
  tar czf "/backup/seoart-storage-$STAMP.tar.gz" -C /data .
# Файл пишет контейнер, и его umask к хостовому не относится — права ставим здесь.
chmod 600 "$BACKUP_DIR/seoart-storage-$STAMP.tar.gz"

# 3. Ротация: оставляем 14 свежих файлов каждого типа, старее — удаляем.
ls -1t "$BACKUP_DIR"/seoart-db-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm --
ls -1t "$BACKUP_DIR"/seoart-storage-*.tar.gz 2>/dev/null | tail -n +15 | xargs -r rm --

echo "==> готово: $BACKUP_DIR/seoart-db-$STAMP.sql.gz, $BACKUP_DIR/seoart-storage-$STAMP.tar.gz"
