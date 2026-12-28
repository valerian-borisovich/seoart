# Деплой прода на VPS: seoart.online (HTTPS)

Прод-контур: приложение из образа ghcr.io, Postgres 17, Redis 7 и Caddy перед
всем этим. Наружу открыт только Caddy (80/443): домен `seoart.online`, TLS на
сертификате Let's Encrypt, который Caddy получает и продлевает сам,
redirect URI — `https://seoart.online/...`. Сборка образа идёт в GitHub
Actions, VPS (2 vCPU, 3,8 ГБ RAM) только скачивает готовый образ и запускает
контейнеры.

Файлы контура: `docker-compose.prod.yml`, `docker/prod.Dockerfile`,
`docker/Caddyfile`, `.env.prod.example`, `deploy.sh`, `scripts/backup.sh`,
`.github/workflows/docker.yml`.

Dev-стек (`docker-compose.dev.yml`, проект `seobot`) к проду отношения не имеет;
на VPS его не существует.

## 1. VPS: Docker Engine + compose plugin (Ubuntu 24.04)

От root (или через sudo). Ставим пакет из репозитория Docker — в репозиториях
Ubuntu Docker обычно нет или он старый.

```bash
apt-get update && apt-get install -y ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] \
  https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io \
  docker-buildx-plugin docker-compose-plugin
docker --version && docker compose version
```

Каталог с репозиторием и доступ к docker (чтобы не работать от root):

```bash
adduser deploy && usermod -aG docker deploy
git clone git@github.com:valerian-borisovich/seoart.git /srv/seoart  # или https
```

## 2. Доступ к образу в ghcr.io

Образ публикуется в `ghcr.io/valerian-borisovich/seoart` (теги `latest` и
`<sha>` коммита). Два варианта:

1. **Пакет публичный** (настройки пакета на GitHub: Packages → seoart →
   Make public): тогда на VPS логин не нужен вовсе. Публичен и код, и образ —
   решите, устраивает ли это.
2. **Пакет приватный**: на VPS один раз залогиниться токеном с правом чтения
   пакетов. Создать Personal Access Token (личный токен доступа) с областью
   `read:packages` — Settings → Developer settings → Personal access tokens:

   ```bash
   echo "github_pat_..." | docker login ghcr.io -u ВАШ_ЛОГИН --password-stdin
   ```

   Токен — секрет: в репозиторий и в `.env.prod` его не писать.

Образ собирается Actions на каждый push в `main` и по кнопке Run workflow
(вкладка Actions → docker → Run workflow).

## 3. `.env.prod` и секреты

```bash
cd /srv/seoart
cp .env.prod.example .env.prod
```

Заполнить как минимум:

- `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` — учётка БД, создаётся
  при первом запуске контейнера postgres;
- `DATABASE_URL` — та же учётка, хост `postgres` (имя сервиса в docker-сети):
  `postgres://<user>:<password>@postgres:5432/<db>`;
- `SESSION_SECRET` — `openssl rand -hex 32` (не менее 32 символов);
- `CREDENTIAL_ENCRYPTION_KEY` — `openssl rand -hex 32` (64 hex-символа);
  ключ шифрует сохранённые секреты клиентов в `credentials`. Без него
  `credential-vault` выводит ключ из `SESSION_SECRET` (sha256), и смена
  `SESSION_SECRET` делает сохранённые секреты нечитаемыми. Потеря или смена
  ключа = потеря секретов: копию храните вне VPS вместе с бэкапами;
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` / `MAIL_FROM` —
  боевой SMTP;
- `OPENROUTER_API_KEY` — без него пайплайн не генерирует статьи
  (приложение при этом стартует);
- `APP_URL` — `https://seoart.online`. Домен уже куплен и подключён (A-записи
  `seoart.online` и `www.seoart.online` → IP VPS, порт 443 открыт), в
  `docker/Caddyfile` уже стоят оба имени; Caddy сам получает сертификат
  Let's Encrypt и сам редиректит HTTP → HTTPS. https в `APP_URL` включает
  флаг `Secure` у cookie входа автоматически, а `PUBLIC_URL` остаётся пустым
  (ссылки строятся от `APP_URL`).

Внешние кабинеты, которые владелец настраивает сам (в `.env.prod` это только
ключи, redirect URI задаются в провайдере):

- **Google OAuth** (Google Cloud Console → OAuth consent screen → Authorized
  redirect URIs): `https://seoart.online/api/auth/oauth/google/callback`;
- **GitHub OAuth** (GitHub → Settings → Developer settings → OAuth Apps →
  Authorization callback URL): `https://seoart.online/api/auth/oauth/github/callback`;
- **Почта**: реальный SMTP-провайдер в `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` /
  `SMTP_PASSWORD` / `MAIL_FROM`, плюс DNS-записи SPF/DKIM/DMARC домена
  `seoart.online` — инструкции выдаёт сам SMTP-провайдер.

Stripe-ключи (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) пустые — оплата
честно сообщает «не настроена». `.env.prod` лежит в `.gitignore`; права бы
сделать потуже: `chmod 600 .env.prod`.

## 4. Первый деплой

```bash
cd /srv/seoart
./deploy.sh
```

Что делает скрипт: `pull` образов → поднимает `postgres`/`redis` и ждёт их
healthcheck'ов (проверок готовности) → применяет миграции одноразовым
контейнером (`run --rm --no-deps web pnpm --filter @seoart/db migrate`) →
поднимает весь стек. Повторный запуск безопасен: docker compose пересоздаёт
только изменившиеся контейнеры, миграции идемпотентны.

Три тонкости:

- Все команды прод-контура — с `--env-file .env.prod` (deploy.sh и backup.sh
  делают это сами): иначе compose подставит `${POSTGRES_*}` из соседнего `.env`,
  если он вдруг окажется рядом.
- Порты 80/443 заняты Caddy; postgres/redis наружу не публикуются вообще.
- `web` сам порт наружу не публикует — только `expose: ["3000"]` внутри сети.

## 5. Обновление

1. push в `main` → Actions собирают образ и кладут в ghcr.io (`latest`);
2. на VPS: `./deploy.sh` (он сделает pull и пересоздаёт контейнеры с новым
   образом; миграции применятся до перезапуска приложения).

Откат — redeploy предыдущего коммита (run workflow по нему) или явная метка:

```bash
SEOART_IMAGE=ghcr.io/valerian-borisovich/seoart:<sha-предыдущего-коммита> \
  docker compose -f docker-compose.prod.yml --env-file .env.prod up -d web worker scheduler
```

## 6. Бэкапы и ротация

`scripts/backup.sh`: датированный gzip-дамп Postgres (`pg_dump --clean
--if-exists`) + tar-архив тома `seoart-prod_storage` (обложки). Куда складывать
— переменная `BACKUP_DIR` (по умолчанию `./backups`). Ротация встроена:
хранятся 14 последних файлов каждого типа.

Cron (от имени пользователя deploy, `crontab -e`) — ежедневно в 03:40 UTC:

```cron
40 3 * * * cd /srv/seoart && BACKUP_DIR=/srv/seoart/backups ./scripts/backup.sh >> /var/log/seoart-backup.log 2>&1
```

Настоящий бэкап — тот, который лежит не на этом VPS: ежедневно уносить копии
(например, `rsync` на другой сервер или в объектное хранилище). Вместе с
копиями базы уносит и копию `CREDENTIAL_ENCRYPTION_KEY`: без него бэкап
`credentials` (сохранённые секреты клиентов) расшифровать нельзя.

Проверка восстановления на тестовой базе:

```bash
gunzip -c backups/seoart-db-<метка>.sql.gz | \
  docker compose -f docker-compose.prod.yml --env-file .env.prod exec -T postgres \
  psql -U "$POSTGRES_USER" -d "<тестовая_база>"
```

## 7. Проверка после деплоя

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod ps   # все Up/healthy
curl -sI https://seoart.online/         # 200 (или 3xx на /login), не 5xx
docker compose -f docker-compose.prod.yml --env-file .env.prod logs --tail=50 worker scheduler
```

Приложение валидирует окружение на старте: если `.env.prod` кривой, web/worker
падают с понятным русским списком проблем в логах — смотреть
`docker compose -f docker-compose.prod.yml --env-file .env.prod logs web`.

## 8. Что даёт домен, что остаётся организационным

- **HTTPS включён**: Caddy на `seoart.online` сам получил сертификат
  Let's Encrypt и сам редиректит HTTP → HTTPS; пароли и cookies ходят
  зашифрованными.
- **Secure-cookie включён**: `APP_URL` начинается с `https://`, поэтому cookie
  входа получают флаг `Secure` автоматически.
- **OAuth (Google/GitHub) заработает**: redirect URI вида
  `https://seoart.online/api/auth/oauth/<provider>/callback` провайдеры
  принимают — осталось заполнить `GOOGLE_*` / `GITHUB_*` в `.env.prod` и
  добавить эти URI в их кабинетах (п. 3).
- **Ссылки в письмах стабильны**: строится от `APP_URL`/`PUBLIC_URL`, а не от
  IP VPS.
- **Остается организационным — бэкапы вне VPS** (п. 6): настоящий бэкап тот,
  который лежит не на этом VPS, плюс копия `CREDENTIAL_ENCRYPTION_KEY`.
