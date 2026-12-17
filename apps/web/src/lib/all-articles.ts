/**
 * Чистая логика «All Articles»: общий список всех статей аккаунта со поиском,
 * фильтрами и пагинацией, плюс правила ручных статей («+ Empty article»).
 *
 * Без БД и сети: роуты `/api/all-articles*` вызывают эти функции и сами
 * решают, чем ответить (отказ — машинный код, человеческий текст берёт
 * словарь `article-list-copy`).
 *
 * Два правила, которые держит этот файл:
 *   - фильтры «не фильтровать» — одно значение `'all'` у проекта и статуса,
 *     а внутри они читаются как `null`;
 *   - slug уникален внутри проекта (индекс `articles_project_id_slug_key`),
 *     поэтому для авто-slug мы сами подбираем свободный вариант, а явный
 *     занятой slug — отказ, а не тихая суффиксация.
 */

/** Жизненный цикл статьи — перечисление `article_status` из схемы. */
export type ArticleStatus =
  | 'planned'
  | 'generating'
  | 'review'
  | 'ready'
  | 'published'
  | 'failed';

export const ARTICLE_STATUSES: readonly ArticleStatus[] = [
  'planned',
  'generating',
  'review',
  'ready',
  'published',
  'failed',
];

/** Значение фильтра «без ограничения» в query-параметрах. */
export const ALL = 'all';

/** Заголовок статьи: короче — опечатка, длиннее — мусор. */
export const TITLE_MIN_LENGTH = 3;
export const TITLE_MAX_LENGTH = 200;

/** Длина slug: 1..80 символов (запас на суффикс `-2`, `-3`, …). */
export const SLUG_MAX_LENGTH = 80;

/** Поиск: длиннее nobody не вводит, а индекс от длинного паттерна бесполезен. */
export const QUERY_MAX_LENGTH = 120;

/** Пагинация: по умолчанию 20 строк, максимум 100 за ответ. */
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

/** Сколько суффиксов `-N` перебирает авто-slug, прежде чем сдаться. */
export const SLUG_ATTEMPTS = 200;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Строка таблицы `articles` вместе с именем родительского проекта. */
export type ArticleListRow = {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: string;
  readonly is_manual: boolean;
  readonly project_id: string;
  readonly project_name: string;
  readonly created_at: Date | string;
  readonly published_at: Date | string | null;
};

/** Строка списка в том виде, как её отдаёт API и рисует таблица. */
export type ArticleListItem = {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly status: ArticleStatus;
  readonly isManual: boolean;
  readonly projectId: string;
  readonly projectName: string;
  /** ISO даты: `created_at` обязателен по схеме, но битую строку не выдумываем. */
  readonly createdAt: string | null;
  readonly publishedAt: string | null;
};

/** Разобранные фильтры списка: `null` в projectId — «все проекты аккаунта». */
export type ListFilters = {
  readonly projectId: string | null;
  readonly status: ArticleStatus | 'all';
  /** Подстрока заголовка/slug уже приведена: trim, lower, не длиннее лимита. */
  readonly search: string;
  /** Страница 1-based. */
  readonly page: number;
  readonly limit: number;
};

/** Коды отказа разбора query. */
export type FilterErrorCode = 'project' | 'status' | 'page' | 'limit';

export type ParsedFilters =
  | { readonly ok: true; readonly value: ListFilters }
  | { readonly ok: false; readonly error: FilterErrorCode };

/**
 * Разбор query списка: `project=<id|all>&status=<status|all>&q=<строка>&page&limit`.
 *
 * Пустой параметр равен `all`: список без фильтров — нормальное состояние
 * страницы, а не ошибка. Числа — только неотрицательные целые в записи,
 * остальное код отказа; вне диапазона число прижимаем к границе, чтобы
 * ссылка с `?limit=9999` не превращалась в 400.
 */
export function parseFilters(query: {
  readonly project?: string | null;
  readonly status?: string | null;
  readonly q?: string | null;
  readonly page?: string | null;
  readonly limit?: string | null;
}): ParsedFilters {
  const rawProject = (query.project ?? '').trim();
  if (rawProject !== '' && rawProject !== ALL && !UUID_RE.test(rawProject)) {
    return { ok: false, error: 'project' };
  }

  const rawStatus = (query.status ?? '').trim();
  if (rawStatus !== '' && rawStatus !== ALL && !isArticleStatus(rawStatus)) {
    return { ok: false, error: 'status' };
  }

  const rawPage = (query.page ?? '').trim();
  if (rawPage !== '' && !/^\d{1,9}$/.test(rawPage)) {
    return { ok: false, error: 'page' };
  }

  const rawLimit = (query.limit ?? '').trim();
  if (rawLimit !== '' && !/^\d{1,5}$/.test(rawLimit)) {
    return { ok: false, error: 'limit' };
  }

  return {
    ok: true,
    value: {
      projectId: rawProject === '' || rawProject === ALL ? null : rawProject,
      status: rawStatus === '' || rawStatus === ALL ? 'all' : (rawStatus as ArticleStatus),
      search: normalizeSearch(query.q),
      page: clampPage(rawPage),
      limit: clampLimit(rawLimit),
    },
  };
}

/** Наш ли это статус? Неизвестное значение — false, чтобы фильтр отклонить. */
export function isArticleStatus(value: string): value is ArticleStatus {
  return (ARTICLE_STATUSES as readonly string[]).includes(value);
}

/** Подстрока поиска: trim, нижний регистр, не длиннее QUERY_MAX_LENGTH. */
export function normalizeSearch(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase().slice(0, QUERY_MAX_LENGTH);
}

/** Страница: пустая — 1, прижимаем к минимуму 1. */
export function clampPage(raw: string | number | null | undefined): number {
  const value = typeof raw === 'number' ? raw : Number.parseInt((raw ?? '').trim(), 10);
  if (!Number.isFinite(value) || value < 1) {
    return 1;
  }
  return Math.floor(value);
}

/** Размер страницы: пустой — DEFAULT_LIMIT, вне диапазона — граница. */
export function clampLimit(raw: string | number | null | undefined): number {
  const value = typeof raw === 'number' ? raw : Number.parseInt((raw ?? '').trim(), 10);
  if (!Number.isFinite(value) || value < 1) {
    return DEFAULT_LIMIT;
  }
  return Math.min(Math.floor(value), MAX_LIMIT);
}

/** Смещение OFFSET для страницы 1-based. */
export function offsetFor(page: number, limit: number): number {
  return (clampPage(page) - 1) * clampLimit(limit);
}

/** Сколько страниц у `total` записей при `limit`; 0 записей — одна страница. */
export function totalPages(total: number, limit: number): number {
  const safeLimit = clampLimit(limit);
  if (total <= 0) {
    return 1;
  }
  return Math.ceil(total / safeLimit);
}

/**
 * Номера страниц для пагинатора с пропусками: `'gap'` — многоточие.
 *
 * Всегда видны первая и последняя страницы плюс `size` соседей текущей,
 * разрыв заполняется `'gap'`. Иначе список на 40 страниц выдал бы 40 кнопок.
 */
export function pageWindow(current: number, total: number, size = 2): (number | 'gap')[] {
  const pages = Math.max(1, Math.floor(total));
  const active = clampPage(current);
  const start = Math.max(1, active - size);
  const end = Math.min(pages, active + size);

  const slots: (number | 'gap')[] = [];
  let previous = 0;
  for (let page = 1; page <= pages; page += 1) {
    const shown = page === 1 || page === pages || (page >= start && page <= end);
    if (!shown) {
      continue;
    }
    if (previous !== 0 && page - previous > 1) {
      slots.push('gap');
    }
    slots.push(page);
    previous = page;
  }
  return slots;
}

/** Параметры `?page=&limit=` для запроса страницы. */
export function paginationParams(filters: ListFilters): { page: number; limit: number; offset: number } {
  return {
    page: filters.page,
    limit: filters.limit,
    offset: offsetFor(filters.page, filters.limit),
  };
}

/** LIKE-паттерн поиска по подстроке: спец-символы экранированы. */
export function likePattern(search: string): string {
  return `%${escapeLike(search)}%`;
}

/**
 * Экранирование спец-символов LIKE: `%`, `_` и `\`.
 *
 * Пользователь ищет литеральные «100%» и «a_b»: без экранирования `%` стал бы
 * «любое число символов», а `_` — «любой символ». Обратный слэш первый, иначе
 * мы бы экранировали собственные escape-символы.
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/**
 * WHERE списка статей: текст с `$n`-плейсхолдерами и параметры по порядку.
 *
 * В `text` попадают только фиксированные фрагменты — пользовательские значения
 * всегда уходят параметрами, поэтому конкатенация строк здесь безопасна.
 * Поиск идёт по заголовку и slug (регр. независимый ILIKE), порядок строк
 * задаёт роут: `ORDER BY a.created_at DESC`.
 */
export function buildWhere(
  filters: ListFilters,
  actorId: string,
): { readonly text: string; readonly params: readonly (string | number)[] } {
  const clauses: string[] = ['p.account_id = $1'];
  const params: (string | number)[] = [actorId];

  if (filters.projectId !== null) {
    params.push(filters.projectId);
    clauses.push(`a.project_id = $${params.length}::uuid`);
  }

  if (filters.status !== 'all') {
    params.push(filters.status);
    clauses.push(`a.status = $${params.length}::article_status`);
  }

  if (filters.search !== '') {
    params.push(likePattern(filters.search));
    const index = `$${params.length}`;
    clauses.push(`(a.title ILIKE ${index} OR a.slug ILIKE ${index})`);
  }

  return { text: `WHERE ${clauses.join(' AND ')}`, params };
}

/** Строка БД → элемент API: camelCase, ISO-даты, незнакомый статус — 'planned'. */
export function toListItem(row: ArticleListRow): ArticleListItem {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    status: isArticleStatus(row.status) ? row.status : 'planned',
    isManual: row.is_manual,
    projectId: row.project_id,
    projectName: row.project_name,
    createdAt: toIso(row.created_at),
    publishedAt: toIso(row.published_at),
  };
}

/** `Date` из postgres.js или строка → ISO; пустое → null. */
export function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

/** Проект нашего аккаунта? (regex держим здесь, чтобы тест не зависел от роута.) */
export function isProjectId(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && UUID_RE.test(value);
}

/** Отказ принять заголовок ручной статьи. */
export type TitleErrorCode = 'title_missing' | 'title_short' | 'title_long';

export type TitleVerdict =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: TitleErrorCode };

/**
 * Заголовок ручной статьи: 3..200 символов после trim.
 *
 * Успех несёт обрезанное значение — его и пишем в БД, чтобы «  Привет  » и
 * «Привет» не стали двумя статьями с разными slug.
 */
export function validateTitle(raw: unknown): TitleVerdict {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'title_missing' };
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: false, error: 'title_missing' };
  }
  if (trimmed.length < TITLE_MIN_LENGTH) {
    return { ok: false, error: 'title_short' };
  }
  if (trimmed.length > TITLE_MAX_LENGTH) {
    return { ok: false, error: 'title_long' };
  }
  return { ok: true, value: trimmed };
}

/** Разрешённый slug: строчные латинские буквы, цифры и дефисы, без краёв. */
export function isValidSlug(slug: string): boolean {
  if (slug.length < 1 || slug.length > SLUG_MAX_LENGTH) {
    return false;
  }
  if (!/^[a-z0-9-]+$/.test(slug)) {
    return false;
  }
  return !slug.startsWith('-') && !slug.endsWith('-') && !slug.includes('--');
}

const TRANSLITERATION: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh',
  з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu',
  я: 'ya',
};

/**
 * Slug из заголовка: транслитерация + нормализация, fallback `'article'`.
 *
 * Правила те же, что у taxonomy: пробелы/подчёрквания/точки — в дефис,
 * повторяющиеся дефисы схлопываются, по краям обрезаются, всё строчное.
 * Заголовки на кириллице транслитерируются, эмодзи и «#» выбрасываются.
 */
export function slugifyTitle(title: string): string {
  let out = '';
  for (const char of title.trim().toLowerCase()) {
    if ((char >= 'a' && char <= 'z') || (char >= '0' && char <= '9')) {
      out += char;
    } else if (char === ' ' || char === '_' || char === '.') {
      out += '-';
    } else if (char in TRANSLITERATION) {
      out += TRANSLITERATION[char] ?? '';
    }
  }
  out = out.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  if (out === '') {
    out = 'article';
  }
  return trimSlug(out);
}

/** Slug длиннее SLUG_MAX_LENGTH: обрезаем, не оставляя хвостового дефиса. */
function trimSlug(slug: string): string {
  if (slug.length <= SLUG_MAX_LENGTH) {
    return slug;
  }
  return slug.slice(0, SLUG_MAX_LENGTH).replace(/-+$/g, '');
}

/**
 * Свободный slug: `base`, затем `base-2`, `base-3`, …
 *
 * Уникальность держит индекс `(project_id, slug)`, но выбирать вариант должны
 * мы: пользователю показать «статья уже есть» проще, чем текст
 * `duplicate key value`. `taken` — занятые в проекте slug'и.
 *
 * Основа не «ужимается»: из `guide-2` не делается `guide`, иначе человек,
 * задавший slug руками, получил бы совсем другой адрес. Хвостовой номер —
 * часть адреса, а не суффикс на удаление.
 * `null` — свободных вариантов нет (`taken` содержит все `SLUG_ATTEMPTS`).
 */
export function uniqueSlug(base: string, taken: readonly string[]): string | null {
  const root = trimSlug(base);
  const busy = new Set(taken);
  if (!busy.has(root)) {
    return root;
  }
  for (let suffix = 2; suffix <= SLUG_ATTEMPTS + 1; suffix += 1) {
    const candidate = trimSlug(`${root}-${String(suffix)}`);
    if (!busy.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Готовая к вставке ручная статья: markdown сверстан, slug — запрошенный или
 * выведенный из заголовка.
 *
 * `slugProvided` отличает человеконаписанный slug от выведенного: первый при
 * коллизии должен дать отказ (человек явно назвал адрес), второй — тихо
 * получить суффикс `-2`. Роут без этого флага не различит их: либо съест
 * адрес, либо откажет там, где достаточно суффикса.
 */
export type ManualArticleDraft = {
  readonly projectId: string;
  readonly title: string;
  readonly slug: string;
  readonly slugProvided: boolean;
  readonly markdown: string;
};

/** Коды отказа тела POST /api/all-articles. */
export type CreateErrorCode = TitleErrorCode | 'project' | 'slug_invalid';

export type ParsedCreate =
  | { readonly ok: true; readonly value: ManualArticleDraft }
  | { readonly ok: false; readonly error: CreateErrorCode };

/**
 * Валидация тела POST /api/all-articles: `{ project, title, slug? }`.
 *
 * Slug необязательный: без него генерируем из заголовка (занятость проверяет
 * роут). `status='review'` и `is_manual=true` — не входные данные, а правило
 * ручной статьи, поэтому их здесь нет.
 */
export function parseCreateManualArticle(body: {
  readonly project?: unknown;
  readonly title?: unknown;
  readonly slug?: unknown;
}): ParsedCreate {
  const projectId = typeof body.project === 'string' ? body.project.trim() : '';
  if (!isProjectId(projectId)) {
    return { ok: false, error: 'project' };
  }

  const title = validateTitle(body.title);
  if (!title.ok) {
    return { ok: false, error: title.error };
  }

  const rawSlug = body.slug;
  const omitted =
    rawSlug === undefined ||
    rawSlug === null ||
    (typeof rawSlug === 'string' && rawSlug.trim() === '');
  if (omitted) {
    return {
      ok: true,
      value: {
        projectId,
        title: title.value,
        slug: slugifyTitle(title.value),
        slugProvided: false,
        markdown: initialMarkdown(title.value),
      },
    };
  }

  if (typeof rawSlug !== 'string') {
    return { ok: false, error: 'slug_invalid' };
  }
  const slug = trimSlug(rawSlug.trim().toLowerCase());
  if (!isValidSlug(slug)) {
    return { ok: false, error: 'slug_invalid' };
  }

  return {
    ok: true,
    value: {
      projectId,
      title: title.value,
      slug,
      slugProvided: true,
      markdown: initialMarkdown(title.value),
    },
  };
}

/**
 * Markdown первой версии ручной статьи: заголовок и пустой абзац.
 *
 * Версия обязана быть непустой — редактор и `validateMarkdown` отвергают
 * пустой markdown, — поэтому оставляем заголовок верхнего уровня.
 */
export function initialMarkdown(title: string): string {
  return `# ${title.trim()}\n\n`;
}

/**
 * Состояние страницы «All Articles», которое живёт в адресной строке:
 * строка поиска, проект (`ALL` или uuid), статус и страница 1-based.
 */
export type ArticlesViewState = {
  readonly search: string;
  readonly project: string;
  readonly status: ArticleStatus | 'all';
  readonly page: number;
};

/**
 * Query страницы → начальное состояние списка (`?project=&status=&q=&page=`).
 *
 * От `parseFilters` отличается тем, что здесь нет отказа: страница с битым
 * параметром должна нарисоваться со значением по умолчанию, а не показать 400.
 * Каждое поле принимаем только в допустимом виде — проект лишь uuid, статус
 * лишь из `ARTICLE_STATUSES`, число через `clampPage`; остальное тихо
 * становится дефолтом. Из массива значений одного имени берём первое.
 */
export function parseViewQuery(query: {
  readonly project?: string | string[] | null;
  readonly status?: string | string[] | null;
  readonly q?: string | string[] | null;
  readonly page?: string | string[] | null;
}): ArticlesViewState {
  const first = (value: string | string[] | null | undefined): string =>
    Array.isArray(value) ? (value[0] ?? '') : (value ?? '');

  const project = first(query.project);
  const status = first(query.status);

  return {
    search: normalizeSearch(first(query.q)),
    project: isProjectId(project) ? project : ALL,
    status: isArticleStatus(status) ? status : 'all',
    page: clampPage(first(query.page)),
  };
}

/**
 * Ключи query, которыми владеет список статей: `project`, `status`, `q`, `page`.
 *
 * Это единственный список таких ключей: синхронизируя адресную строку, клиент
 * вычищает из URL только их, остальные параметры (`lang`, `utm_*` и прочие) —
 * чужие, их не трогаем. Порядок здесь тот же, что в `viewQueryString`.
 */
export const VIEW_QUERY_KEYS = ['project', 'status', 'q', 'page'] as const;

/**
 * Состояние списка → каноничная строка параметров без ведущего `?`.
 *
 * Значения по умолчанию в URL не пишем: `/app/articles` и
 * `/app/articles?project=all&page=1` — одно и то же, а короткий адрес проще
 * продиктовать. Порядок фиксированный (`project, status, q, page`), чтобы
 * одинаковое состояние всегда давало одну и ту же строку.
 */
export function viewQueryString(state: ArticlesViewState): string {
  const params = new URLSearchParams();
  if (state.project !== ALL) {
    params.set('project', state.project);
  }
  if (state.status !== 'all') {
    params.set('status', state.status);
  }
  const search = normalizeSearch(state.search);
  if (search !== '') {
    params.set('q', search);
  }
  if (state.page > 1) {
    params.set('page', String(state.page));
  }
  return params.toString();
}
