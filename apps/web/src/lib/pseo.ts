/**
 * Чистые функции pSEO: разбор шаблона, разбивка CSV/вставленного текста на
 * строки данных, рендер страницы и валидация тела запроса.
 *
 * Здесь нет БД и HTTP — только строки и объекты: модуль проверяют юнит-тесты
 * без контейнеров. SQL-часть (создание шаблона, генерация статей) живёт в
 * роутах `/api/pseo/**` на тонкой обёртке над `db.$client`.
 *
 * Про безопасность. Шаблон пишет пользователь, а его HTML уходит в
 * `article_versions.html` и оттуда — в браузер на `/blog/<slug>`. Поэтому
 * шаблон проходит allowlist-санитайзер (`sanitizeHtml`) дважды: при сохранении
 * (`addTemplate`) и ещё раз при рендере (`renderPage`) — на случай строк,
 * записанных до появления санитайзера. Значения плейсхолдеров санитайзером не
 * проходят: они экранируются целиком (`escapeHtml`) и подставляются уже после
 * чистки шаблона, иначе `&lt;` из данных пользователя стал бы разметкой.
 */

import { toInt } from './admin-data';
import type { SqlExecutor } from './billing';
import { sanitizeHtml } from './sanitize-html';

/** Тип генерируемой страницы: обычная статья или новость (`articles.is_news`). */
export type PseoPageKind = 'article' | 'news';

/** Один объект данных: ключ — имя плейсхолдера, значение — текст. */
export type PseoRow = Readonly<Record<string, string>>;

/** Плейсхолдер: `{{имя}}`, имя — буквы, цифры, `_`, `-`, начинается с буквы. */
export const PLACEHOLDER_RE = /\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g;

/**
 * Список плейсхолдеров шаблона, по порядку появления, без дублей.
 *
 * Порядок важен: первый плейсхолдер определяет slug сгенерированной
 * страницы (см. роут generate).
 */
export function parseTemplate(template: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const name = match[1] ?? '';
    if (name === '' || !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

/**
 * Вставленный текст → массив строк данных (одна строка = одна будущая
 * страница).
 *
 * Поддерживает два формата:
 *   - CSV: первая строка — заголовки (имена плейсхолдеров), дальше строки
 *     данных; разделитель — запятая или табуляция; кавычки `"…"`, внутри
 *     кавычек разделитель — литерал;
 *   - «ключ=значение»: каждая непустая строка — одна пара `key=value`,
 *     все пары складываются в одну строку данных (удобно для пасты, где
 *     запятые — часть текста).
 *
 * Пустой ввод — `null` (страниц генерировать не из чего). Неправильная
 * структура (разное число колонок, пара без `=`) — `null`: 400, а не молчаливо
 * обрезанные данные.
 */
export function parseRows(text: string): PseoRow[] | null {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }

  if (looksLikeKeyValue(trimmed)) {
    const row = parseKeyValue(trimmed);
    return row === null ? null : [row];
  }
  return parseCsv(trimmed);
}

function looksLikeKeyValue(text: string): boolean {
  const firstLine = text.split('\n', 1)[0] ?? '';
  return firstLine.includes('=') && !firstLine.includes(',') && !firstLine.includes('\t');
}

/** Каждая строка — `ключ=значение`; вместе — одна строка данных. */
function parseKeyValue(text: string): PseoRow | null {
  const row: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') {
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) {
      return null;
    }
    const key = line.slice(0, eq).trim();
    if (key === '') {
      return null;
    }
    row[key] = line.slice(eq + 1).trim();
  }
  return row;
}

/** CSV: заголовки первой строкой, каждая следующая строка — одна запись. */
function parseCsv(text: string): PseoRow[] | null {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) {
    return null;
  }

  const delimiter = (lines[0] ?? '').includes('\t') ? '\t' : ',';
  const headers = splitCsvLine(lines[0] ?? '', delimiter);
  if (headers.some((h) => h.trim() === '')) {
    return null;
  }

  const rows: PseoRow[] = [];
  for (const line of lines.slice(1)) {
    const row = toRow(splitCsvLine(line, delimiter), headers);
    if (row === null) {
      return null;
    }
    rows.push(row);
  }
  return rows;
}

function toRow(values: string[], headers: string[]): PseoRow | null {
  if (values.length !== headers.length) {
    return null;
  }
  const row: Record<string, string> = {};
  headers.forEach((header, i) => {
    row[header.trim()] = (values[i] ?? '').trim();
  });
  return row;
}

/** Разбить строку CSV/TSV: кавычки `"…"`, внутри них разделитель — литерал. */
function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
          continue;
        }
        inQuotes = false;
        continue;
      }
      current += ch;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      cells.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current);
  return cells;
}

/** Экранирование HTML: значения строк не должны стать разметкой. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Рендер страницы: шаблон сначала чистится санитайзером, затем каждое `{{name}}`
 * заменяется экранированным значением строки. Плейсхолдер без значения в
 * строке — пустая строка.
 *
 * Порядок именно такой: санитайзер знает про теги и атрибуты шаблона, а данные
 * пользователя — уже готовая HTML-строка, в ней тегов быть не может.
 */
export function renderPage(template: string, row: PseoRow): string {
  return sanitizeHtml(template).replace(PLACEHOLDER_RE, (_raw, name: string) => {
    const value = row[name];
    return value === undefined ? '' : escapeHtml(value);
  });
}

/** Заголовок страницы — значение первого плейсхолдера, обрезанное до 200. */
export function pageTitle(template: string, row: PseoRow): string {
  const placeholders = parseTemplate(template);
  if (placeholders.length === 0) {
    return '';
  }
  const first = placeholders[0];
  if (first === undefined) {
    return '';
  }
  const value = row[first] ?? '';
  return value.trim().slice(0, 200);
}

/**
 * Slug из первого плейсхолдера: строчные латиница/кириллица/цифры,
 * всё остальное — дефис, подряд идущие дефисы — один. Пустое — `''`.
 */
export function slugFromRow(template: string, row: PseoRow): string {
  const placeholders = parseTemplate(template);
  if (placeholders.length === 0) {
    return '';
  }
  const first = placeholders[0];
  if (first === undefined) {
    return '';
  }
  const value = (row[first] ?? '').trim().toLowerCase();
  const slug = value
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug;
}

/** Лимиты генерации: опечатка не должна породить тысячи страниц. */
export const SEO_LIMITS = {
  nameMax: 200,
  templateMax: 200_000,
  rowsMax: 500,
  rowValueMax: 200_000,
  /**
   * Общий byte-cap на все строковые значения всех строк — 1 000 000 символов
   * (≈1 МБ для латиницы, до 4 МБ в UTF-8).
   *
   * `rowValueMax` сам по себе не спасает: 500 строк по 200 000 символов — это
   * 100 МБ в одном теле запроса, которые postgres.js будет параметризовать, а
   * затем рендерить и писать в jsonb; пик памяти процесса при этом считается
   * на запрос, и несколько таких запросов роняют контейнер.
   *
   * Почему 1 МБ: одна строка — одна будущая страница, то есть текст, который
   * человек реально читает (обычно 2–10 тыс. символов). Даже самая насыщенная
   * страница из таблицы — десятки килобайт; 1 МБ на все строки шаблона с
   * запасом покрывает настоящие данные (500 строк по 2 тыс. символов) и
   * отсекает заведомо мусорный ввод, который кладёт сервер.
   */
  rowsBytesMax: 1_000_000,
  /**
   * Страниц за один вызов `generatePages` — 100.
   *
   * `rowsMax` ограничивает хранилище шаблона, а не стоимость одного запроса:
   * генерация страницы — это SELECT за slug + три записи в транзакции, 500
   * страниц держат транзакцию и соединение минутами и мешают соседним запросам
   * (у API-ручки нет ни фона, ни очереди). 100 страниц — размер, который
   * проходит в пределах одного HTTP-запроса; больше — осознанный выбор в
   * пользу дозагрузки остатка следующими запросами.
   */
  pagesPerRequestMax: 100,
  titleMax: 200,
} as const;

/**
 * Коды отказа. `rows_bytes` — отдельный от `rows`: причины разные
 * (структура строк против их объёма), и подсказка пользователю должна быть
 * своей. Ручки отдают код как есть в `{ error }` с 400, поэтому новый код
 * нигде не требует ветки — только упоминания в документации ручек.
 */
export type PseoValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'name' | 'template' | 'rows' | 'rows_bytes' };

/**
 * Проверка тела создания/обновления шаблона.
 *
 * `name` — непустое ≤ 200; `template` — непустое ≤ 200k; `rows` — массив
 * объектов строк, ≤ 500, значения — строки. Числа/объекты в строках — ошибка.
 * Суммарная длина всех строковых значений ≤ `rowsBytesMax` — иначе `rows_bytes`.
 *
 * Шаблон, который после санитайзера не содержит ничего, кроме пустоты
 * (например, один `<script>`), — та же ошибка `template`: страница из него не
 * получилась бы, а молча сохранить мусор значило бы отдать пустую витрину.
 */
export function validateTemplateBody(body: {
  name?: unknown;
  template?: unknown;
  rows?: unknown;
}): PseoValidation {
  if (typeof body.name !== 'string' || body.name.trim() === '' || body.name.length > SEO_LIMITS.nameMax) {
    return { ok: false, code: 'name' };
  }
  if (
    typeof body.template !== 'string' ||
    body.template.trim() === '' ||
    body.template.length > SEO_LIMITS.templateMax
  ) {
    return { ok: false, code: 'template' };
  }
  if (sanitizeHtml(body.template).trim() === '') {
    return { ok: false, code: 'template' };
  }
  if (
    !Array.isArray(body.rows) ||
    body.rows.length > SEO_LIMITS.rowsMax ||
    !body.rows.every(isPseoRow)
  ) {
    return { ok: false, code: 'rows' };
  }
  if (rowsTotalBytes(body.rows as readonly PseoRow[]) > SEO_LIMITS.rowsBytesMax) {
    return { ok: false, code: 'rows_bytes' };
  }
  return { ok: true };
}

/**
 * Суммарная длина всех строковых значений всех строк.
 *
 * Считаем после `isPseoRow`, поэтому значения гарантированно строки. Считаем
 * значения, а не JSON: ключи и скобки — служебный шум, а реальную стоимость
 * запроса задаёт текст, который пойдёт в статью.
 */
function rowsTotalBytes(rows: readonly PseoRow[]): number {
  let total = 0;
  for (const row of rows) {
    for (const value of Object.values(row)) {
      total += value.length;
    }
    // Ранний выход: тело на десятки мегабайт не нужно считать до конца.
    if (total > SEO_LIMITS.rowsBytesMax) {
      return total;
    }
  }
  return total;
}

function isPseoRow(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value as Record<string, unknown>).every(
    ([k, v]) => typeof k === 'string' && typeof v === 'string' && v.length <= SEO_LIMITS.rowValueMax,
  );
}

// ── Доступ к базе ────────────────────────────────────────────────────────────
//
// Тот же приём, что в billing.ts: узкий SqlExecutor, наружу — только запросы
// и параметры, тесты подменяют его заглушкой.

export interface PseoTemplateView {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly template: string;
  readonly rows: PseoRow[];
  readonly status: string;
  readonly createdAt: string;
}

interface TemplateRow {
  readonly id: string;
  readonly project_id: string;
  readonly name: string;
  readonly template: string;
  readonly rows: unknown;
  readonly status: string;
  readonly created_at: unknown;
}

function toView(row: TemplateRow): PseoTemplateView {
  const rows = Array.isArray(row.rows)
    ? row.rows.filter(isPseoRow).map((r) => r as PseoRow)
    : [];
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    template: row.template,
    rows,
    status: row.status,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ''),
  };
}

/** Список шаблонов аккаунта (только свои), новые первыми. */
export async function listTemplates(sql: SqlExecutor, accountId: string): Promise<PseoTemplateView[]> {
  const rows = await sql<TemplateRow>`
    SELECT id, project_id, name, template, rows, status, created_at
    FROM pseo_templates
    WHERE account_id = ${accountId}
    ORDER BY created_at DESC
  `;
  return rows.map(toView);
}

/** Проект принадлежит аккаунту? Для POST: чужой проект — 400. */
export async function projectOwned(
  sql: SqlExecutor,
  accountId: string,
  projectId: string,
): Promise<boolean> {
  const rows = await sql<{ id: string }>`
    SELECT id FROM projects WHERE id = ${projectId} AND account_id = ${accountId} LIMIT 1
  `;
  return rows.length > 0;
}

/** Шаблон по id, только если принадлежит аккаунту; иначе null. */
export async function getTemplate(
  sql: SqlExecutor,
  accountId: string,
  templateId: string,
): Promise<PseoTemplateView | null> {
  const rows = await sql<TemplateRow>`
    SELECT id, project_id, name, template, rows, status, created_at
    FROM pseo_templates
    WHERE id = ${templateId} AND account_id = ${accountId}
    LIMIT 1
  `;
  const row = rows[0];
  return row === undefined ? null : toView(row);
}

/**
 * Создать шаблон. `projectId` обязан быть чужеродным ключом аккаунта — роут
 * проверяет. В базу уходит уже санитайженный шаблон: рендер и так чистит, но
 * хранить в БД «сырую» разметку нельзя — её читают и другие места (генерация,
 * экран предпросмотра), и любой новый читатель не должен вспоминать про чистку.
 */
export async function addTemplate(
  sql: SqlExecutor,
  input: {
    readonly accountId: string;
    readonly projectId: string;
    readonly name: string;
    readonly template: string;
    readonly rows: PseoRow[];
  },
): Promise<string> {
  const template = sanitizeHtml(input.template);
  const rows = await sql<{ id: string }>`
    INSERT INTO pseo_templates (account_id, project_id, name, template, rows)
    VALUES (${input.accountId}, ${input.projectId}, ${input.name}, ${template}, ${JSON.stringify(input.rows)}::jsonb)
    RETURNING id
  `;
  const created = rows[0];
  if (created === undefined) {
    throw new Error('template_create_failed');
  }
  return created.id;
}

/** Удалить шаблон. Возвращает, удалили ли. */
export async function deleteTemplate(
  sql: SqlExecutor,
  accountId: string,
  templateId: string,
): Promise<boolean> {
  const rows = await sql<{ id: string }>`
    DELETE FROM pseo_templates
    WHERE id = ${templateId} AND account_id = ${accountId}
    RETURNING id
  `;
  return rows.length > 0;
}

/**
 * Сгенерировать страницы: каждая строка данных → статья (is_manual) с версией 1,
 * отрендеренной по шаблону. Slug — из первого плейсхолдера; дубликат в проекте —
 * `-2`, `-3`, … до свободной. Возвращает число страниц.
 *
 * Ручной режим: статья создаётся в статусе `review` с пустым `published_at` —
 * на витрину она попадает только после одобрения (`/api/articles/[id]/approve`).
 * `kind` задаёт признак новости; тип на цену не влияет.
 *
 * Всё в одной транзакции вместе со списанием кредитов: либо все страницы
 * со списаниями, либо ничего. Баланс блокируется `FOR UPDATE` один раз и
 * держится до коммита, поэтому параллельная генерация не может «разобрать»
 * последние кредиты между нашими проверками. Отказ `insufficient_credits`
 * бросается до INSERT статьи и откатывает уже созданные в этой транзакции
 * страницы — частичного списка с половину списаний не бывает.
 *
 * Страниц больше `pagesPerRequestMax` — отказ `too_many_pages`: он бросается до
 * первой вставки и до блокировки баланса, поэтому частичной генерации не бывает
 * (транзакция пуста, а на реальном соединении она ещё и откатится). Считаются
 * входные строки, а не число вставленных статей: строки без slug (значение
 * первого плейсхолдера — не буквы и не цифры) не создают страницу, но стоимость
 * проверки и транзакции дают ту же, что и обычные. Такие строки и кредит не
 * тратят: списание привязано к строке статьи, а не к входным данным.
 */
export async function generatePages(
  sql: SqlExecutor,
  input: {
    readonly accountId: string;
    readonly templateId: string;
    /** Тип страниц; по умолчанию — обычная статья. */
    readonly kind?: PseoPageKind;
  },
): Promise<number> {
  const isNews = (input.kind ?? 'article') === 'news';

  return sql.begin(async (tx) => {
    const templates = await tx<{ id: string; project_id: string; template: string; rows: unknown }>`
      SELECT id, project_id, template, rows FROM pseo_templates
      WHERE id = ${input.templateId} AND account_id = ${input.accountId}
      FOR UPDATE
    `;
    const t = templates[0];
    if (t === undefined) {
      throw new Error('template_not_found');
    }
    const rows = (Array.isArray(t.rows) ? t.rows.filter(isPseoRow) : []) as PseoRow[];
    if (rows.length === 0) {
      return 0;
    }
    if (rows.length > SEO_LIMITS.pagesPerRequestMax) {
      throw new Error('too_many_pages');
    }

    // Один SELECT с блокировкой на весь пакет: строка заблокирована до коммита,
    // поэтому остаток ведём локальным счётчиком, а не перечитываем каждый раз.
    const accounts = await tx<{ credits: unknown }>`
      SELECT credits FROM accounts WHERE id = ${input.accountId} FOR UPDATE
    `;
    let balance = toInt(accounts[0]?.credits);

    let created = 0;
    for (const row of rows) {
      const baseSlug = slugFromRow(t.template, row);
      if (baseSlug === '') {
        continue;
      }
      // Отказ до вставки: статья не появится, а транзакция откатит предыдущие.
      if (balance < 1) {
        throw new Error('insufficient_credits');
      }
      const slug = await uniqueSlug(tx, t.project_id, baseSlug);
      const title = pageTitle(t.template, row) || baseSlug;
      const markdown = renderPage(t.template, row);

      const articles = await tx<{ id: string }>`
        INSERT INTO articles (project_id, slug, title, status, is_manual, published_at, is_news)
        VALUES (${t.project_id}, ${slug}, ${title}, 'review', true, NULL, ${isNews})
        RETURNING id
      `;
      const articleRow = articles[0];
      if (articleRow === undefined) {
        throw new Error('article_create_failed');
      }
      const articleId = articleRow.id;

      await tx`
        INSERT INTO article_versions (article_id, version, markdown, html)
        VALUES (${articleId}, 1, ${markdown}, ${markdown})
      `;
      await tx`
        UPDATE articles SET current_version_id = (
          SELECT id FROM article_versions WHERE article_id = ${articleId} AND version = 1
        ) WHERE id = ${articleId}
      `;

      // Списание после вставки статьи: строка журнала ссылается на article_id.
      await tx`
        INSERT INTO credit_transactions (account_id, delta, reason, article_id)
        VALUES (${input.accountId}, -1, 'spend', ${articleId})
      `;
      await tx`
        UPDATE accounts
        SET credits = credits - 1, updated_at = NOW()
        WHERE id = ${input.accountId}
      `;
      balance -= 1;
      created += 1;
    }
    return created;
  });
}

/**
 * Вернуть кредит за страницу — заготовка обратного хода для decline-роута:
 * сейчас отклонённая статья кредит НЕ возвращает (токены на генерацию уже
 * потрачены), но если решение изменится, ход уже готов и проверен тестами.
 *
 * Возвращает `true` и только тогда, когда по статье есть строка `spend` и ещё
 * не было `refund`: операция идемпотентна, повторный вызов ничего не начислит.
 * Иначе — `false` и ни одной записи: придумывать кредит за несуществующее
 * списание нельзя.
 *
 * Аккаунт блокируется `FOR UPDATE`: два параллельных возврата одной статьи
 * иначе оба увидят «возврата ещё не было» до коммита первого и начислят +2.
 */
export async function refundPageCredit(
  sql: SqlExecutor,
  input: { readonly accountId: string; readonly articleId: string },
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const locked = await tx<{ credits: unknown }>`
      SELECT credits FROM accounts WHERE id = ${input.accountId} FOR UPDATE
    `;
    if (locked.length === 0) {
      return false;
    }

    const journal = await tx<{ has_spend: unknown; has_refund: unknown }>`
      SELECT EXISTS (
        SELECT 1 FROM credit_transactions
        WHERE account_id = ${input.accountId} AND article_id = ${input.articleId}
          AND reason = 'spend'
      ) AS has_spend,
      EXISTS (
        SELECT 1 FROM credit_transactions
        WHERE account_id = ${input.accountId} AND article_id = ${input.articleId}
          AND reason = 'refund'
      ) AS has_refund
    `;
    const stamp = journal[0];
    if (stamp === undefined || stamp.has_spend !== true || stamp.has_refund === true) {
      return false;
    }

    await tx`
      INSERT INTO credit_transactions (account_id, delta, reason, article_id)
      VALUES (${input.accountId}, 1, 'refund', ${input.articleId})
    `;
    await tx`
      UPDATE accounts
      SET credits = credits + 1, updated_at = NOW()
      WHERE id = ${input.accountId}
    `;
    return true;
  });
}

/** Уникальный slug в проекте: base, base-2, base-3, … до свободной. */
async function uniqueSlug(
  sql: SqlExecutor,
  projectId: string,
  base: string,
): Promise<string> {
  let candidate = base;
  let suffix = 2;
  while (true) {
    const existing = await sql<{ id: string }>`
      SELECT id FROM articles WHERE project_id = ${projectId} AND slug = ${candidate} LIMIT 1
    `;
    if (existing.length === 0) {
      return candidate;
    }
    candidate = `${base}-${suffix}`;
    suffix += 1;
    if (suffix > 10_000) {
      throw new Error('slug_exhausted');
    }
  }
}
