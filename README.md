# seoart

AI-агент для SEO-блога (SaaS): клиент вводит URL своего сайта — продукт краулит сайт, собирает идеи и ключевые слова, строит контент-план и генерирует SEO-статьи, которые клиент забирает через REST API. Детали — в [`docs/design/mvp-design.md`](docs/design/mvp-design.md), термины — в [`CONTEXT.md`](CONTEXT.md), архитектурные решения — в [`docs/adr/`](docs/adr/).

Стек: TypeScript-монорепо (Next.js + BullMQ + PostgreSQL + Redis), pnpm-workspaces.

## Железное правило

На хост ничего не ставится: запрещены `npm i -g`, `pnpm install` на хосте и появление `node_modules` на хостовой файловой системе. Всё — в Docker-контейнерах.

## Быстрый старт

Одна команда поднимает всё сразу — postgres, redis, mailpit, web, worker и
scheduler:

```bash
docker compose -f docker-compose.dev.yml up -d   # он же pnpm up
```

Дальше — pnpm-скрипты корня, под капотом тот же `docker compose -f
docker-compose.dev.yml`:

```bash
pnpm setup      # установка зависимостей в контейнере (docker volume)
pnpm ps         # статус сервисов
pnpm logs       # логи (tail 100)
pnpm typecheck  # проверка типов во всех пакетах
pnpm lint
pnpm test
pnpm down       # остановить и удалить контейнеры
```

Порты dev: web `3000`, postgres `5432`, redis `6379`, Mailpit UI `8025`, Mailpit SMTP `1025`.

Письма (верификация email, сброс пароля) смотрятся в Mailpit: <http://localhost:8025>.

## Нажал Generate now — где результат?

Кнопка «Сгенерировать сейчас» на странице проекта (`/app/projects/:id`) не
генерирует ничего сама: она обновляет `next_run_at` проекта и редиректит
обратно с баннером «Задача поставлена». Дальше работают **два отдельных
процесса**:

- **scheduler** — каждые `SCHEDULER_TICK_MS` (по умолчанию 15 минут) ищет
  проекты с наступившим `next_run_at` и кладёт задачу в Redis-очередь BullMQ;
- **worker** — снимает задачи из очереди и прогоняет пайплайн (идеи, ключевые
  слова, статья) на бесплатных моделях OpenRouter.

Без этих двух процессов задача просто висит в Redis — очередь не обрабатывается
и статья не появится. `up -d` поднимает их из compose, но **без LLM-ключа**: в
`.env` его нет и не будет, ключ живёт только в окружении команды запуска.

### Живой прогон с ключом: одна команда

```bash
# Значение ключа вводится без эха и не попадает ни в history, ни в чат, ни в файл.
read -rs OPENROUTER_API_KEY && export OPENROUTER_API_KEY

docker compose -f docker-compose.dev.yml up -d postgres redis mailpit web \
  && docker compose -f docker-compose.dev.yml stop worker scheduler \
  && docker compose -f docker-compose.dev.yml run -d --name seobot-worker \
       -e OPENROUTER_API_KEY worker pnpm --filter @seoart/worker dev \
  && docker compose -f docker-compose.dev.yml run -d --name seobot-scheduler \
       -e OPENROUTER_API_KEY -e SCHEDULER_TICK_MS=60000 \
       scheduler pnpm --filter @seoart/worker scheduler
```

Три тонкости, без которых команда не работает так, как ожидается:

- **`-e OPENROUTER_API_KEY` пишется без `=`** — тогда Docker Compose берёт
  значение из окружения хоста. Само значение не светится ни в командной строке,
  ни в `docker inspect`, ни в истории shell. Вариант «`-e {$OPENROUTER_API_KEY}`»
  не работает: скобки — часть строки, и в контейнер уедут литеральные
  `{`/`}`, а не ключ.
- **`stop worker scheduler` обязателен перед `run`**: compose-сервисы worker и
  scheduler уже поднимаются вместе со всеми. Если их не остановить, получится
  два потребителя очереди и два тикера — задачи начнут сниматься двумя
  процессами, а тики пойдут вразнобой. Именно поэтому в команде выше `up -d`
  поднимает только `postgres redis mailpit web`.
- **`pnpm up` (он же `docker compose up`) для worker/scheduler с ключом не
  годится**: у `up` нет флага `-e`, переменную можно передать только через
  `.env` — а туда ключ писать нельзя. Для именованных контейнеров нужен `run`.

`SCHEDULER_TICK_MS=60000` — dev-тик раз в минуту, чтобы не ждать 15 минут по
умолчанию.

Модели уже прописаны в `.env` (`OPENROUTER_MODEL_STRONG`/`OPENROUTER_MODEL_FAST`
— бесплатные), `OPENAI_API_KEY` в dev **не передавать**: шаг обложек тогда
пропускается и прогон стоит 0.

### Вернуть обычные сервисы compose (cleanup)

Именованные контейнеры переживают `pnpm down` для сервисов и продолжают сидеть
в очереди, поэтому после прогона их убирают руками:

```bash
docker rm -f seobot-worker seobot-scheduler
docker compose -f docker-compose.dev.yml up -d worker scheduler
```

### Сколько осталось до ближайшего тика

Планировщик на каждом тике (пустом, пропущенном и ошибочном включительно)
пишет в таблицу `scheduler_state` одну строку: момент тика, момент следующего
тика и фактический интервал. Страница проекта читает её и показывает живой
обратный отсчёт — «Ближайший тик планировщика: … через 12 мин». Проверить
состояние можно напрямую:

```bash
docker compose -f docker-compose.dev.yml exec postgres psql -U seobot -d seobot \
  -c "SELECT last_tick_at, next_tick_at, interval_ms FROM scheduler_state;"
```

Если строчки нет — планировщик ещё ни разу не тикнул, и страница честно пишет
«планировщик ещё не сообщал о тиках».

### Где смотреть результат

- `/app/projects/:id` → «Контент-план»: идеи из пайплайна;
- `/app/articles`: черновик/статья с шагами прогона.
