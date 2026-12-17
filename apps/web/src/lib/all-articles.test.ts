import { describe, expect, it } from 'vitest';

import {
  ALL,
  ARTICLE_STATUSES,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  QUERY_MAX_LENGTH,
  SLUG_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  buildWhere,
  clampLimit,
  clampPage,
  escapeLike,
  initialMarkdown,
  isArticleStatus,
  isProjectId,
  isValidSlug,
  likePattern,
  normalizeSearch,
  offsetFor,
  pageWindow,
  paginationParams,
  parseCreateManualArticle,
  parseFilters,
  parseViewQuery,
  slugifyTitle,
  toIso,
  toListItem,
  totalPages,
  uniqueSlug,
  validateTitle,
  viewQueryString,
  type ArticleListRow,
  type ArticlesViewState,
  type ListFilters,
} from './all-articles';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const PROJECT = '22222222-2222-4222-8222-222222222222';

/** Полный набор фильтров с вариациями по умолчанию. */
function filters(overrides: Partial<ListFilters> = {}): ListFilters {
  return {
    projectId: null,
    status: 'all',
    search: '',
    page: 1,
    limit: DEFAULT_LIMIT,
    ...overrides,
  };
}

/** Состояние страницы в адресной строке с вариациями по умолчанию. */
function viewState(overrides: Partial<ArticlesViewState> = {}): ArticlesViewState {
  return { search: '', project: ALL, status: 'all', page: 1, ...overrides };
}

/** Строку запроса → карта значений, как её отдаёт App Router. */
function queryOf(search: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(search)) {
    values[key] = value;
  }
  return values;
}

describe('parseFilters', () => {
  it('пустой query — все проекты, любой статус, страница 1, лимит по умолчанию', () => {
    const parsed = parseFilters({});
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    expect(parsed.value.projectId).toBeNull();
    expect(parsed.value.status).toBe('all');
    expect(parsed.value.search).toBe('');
    expect(parsed.value.page).toBe(1);
    expect(parsed.value.limit).toBe(DEFAULT_LIMIT);
  });

  it('all и у проекта, и у статуса читается как «без фильтра»', () => {
    const parsed = parseFilters({ project: ALL, status: ALL });
    if (!parsed.ok) {
      expect.unreachable('корректный query не может отказать');
    }
    expect(parsed.value.projectId).toBeNull();
    expect(parsed.value.status).toBe('all');
  });

  it('uuid проекта и известный статус принимаются', () => {
    const parsed = parseFilters({ project: PROJECT, status: 'published' });
    if (!parsed.ok) {
      expect.unreachable();
    }
    expect(parsed.value.projectId).toBe(PROJECT);
    expect(parsed.value.status).toBe('published');
  });

  it('чужеродный project, status, page и limit дают код своего поля', () => {
    expect(parseFilters({ project: 'not-a-uuid' })).toEqual({ ok: false, error: 'project' });
    expect(parseFilters({ status: 'draft' })).toEqual({ ok: false, error: 'status' });
    expect(parseFilters({ page: '1.5' })).toEqual({ ok: false, error: 'page' });
    expect(parseFilters({ limit: 'ten' })).toEqual({ ok: false, error: 'limit' });
  });

  it('числа вне диапазона прижимаются к границе, а не превращаются в 400', () => {
    const parsed = parseFilters({ page: '0', limit: '9999' });
    if (!parsed.ok) {
      expect.unreachable();
    }
    expect(parsed.value.page).toBe(1);
    expect(parsed.value.limit).toBe(MAX_LIMIT);
  });

  it('q режется и приводится к нижнему регистру', () => {
    const parsed = parseFilters({ q: '  Кофе  ' });
    if (!parsed.ok) {
      expect.unreachable();
    }
    expect(parsed.value.search).toBe('кофе');
    expect(parseFilters({ q: '  '.repeat(200) }).ok).toBe(true);
  });
});

describe('buildWhere', () => {
  it('без фильтров оставляет только условие аккаунта', () => {
    const where = buildWhere(filters(), ACTOR);
    expect(where.text).toBe('WHERE p.account_id = $1');
    expect(where.params).toEqual([ACTOR]);
  });

  it('фильтры добавляются порядковыми параметрами и кастами', () => {
    const where = buildWhere(
      filters({ projectId: PROJECT, status: 'review', search: 'кофе' }),
      ACTOR,
    );
    expect(where.params).toEqual([ACTOR, PROJECT, 'review', '%кофе%']);
    expect(where.text).toContain('a.project_id = $2::uuid');
    expect(where.text).toContain('a.status = $3::article_status');
    expect(where.text).toContain('(a.title ILIKE $4 OR a.slug ILIKE $4)');
  });

  it('условие аккаунта есть всегда — чужие статьи не пройдут ни с каким фильтром', () => {
    for (const overrides of [
      {},
      { projectId: PROJECT },
      { status: 'failed' as const },
      { search: 'x' },
      { projectId: PROJECT, status: 'ready' as const, search: 'x' },
    ]) {
      expect(buildWhere(filters(overrides), ACTOR).text).toContain('p.account_id = $1');
    }
  });

  it('значение поиска не попадает в текст запроса — только параметром', () => {
    const evil = filters({ search: "'; DROP TABLE articles; --" });
    const where = buildWhere(evil, ACTOR);
    expect(where.text).not.toContain('DROP');
    expect(where.params).toContain(`%${escapeLike("'; DROP TABLE articles; --")}%`);
  });
});

describe('escapeLike и likePattern', () => {
  it('спец-символы LIKE экранируются, обратный слэш — первым', () => {
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('a\\b')).toBe('a\\\\b');
  });

  it('паттерн — подстрока с обрамляющими процентами', () => {
    expect(likePattern('кофе')).toBe('%кофе%');
    expect(likePattern('50%')).toBe('%50\\%%');
  });
});

describe('пагинация', () => {
  it('offsetFor считает OFFSET от страницы 1-based', () => {
    expect(offsetFor(1, 20)).toBe(0);
    expect(offsetFor(3, 20)).toBe(40);
    expect(offsetFor(0, 20)).toBe(0);
  });

  it('totalPages: 0 записей — одна пустая страница', () => {
    expect(totalPages(0, 20)).toBe(1);
    expect(totalPages(21, 20)).toBe(2);
    expect(totalPages(40, 20)).toBe(2);
    expect(totalPages(41, 20)).toBe(3);
  });

  it('paginationParams отдаёт limit и offset разбора', () => {
    expect(paginationParams(filters({ page: 4, limit: 10 }))).toEqual({
      page: 4,
      limit: 10,
      offset: 30,
    });
  });

  it('pageWindow держит первую, последнюю и соседей текущей, разрыв — gap', () => {
    expect(pageWindow(1, 3)).toEqual([1, 2, 3]);
    expect(pageWindow(10, 20)).toEqual([1, 'gap', 8, 9, 10, 11, 12, 'gap', 20]);
    expect(pageWindow(1, 20)).toEqual([1, 2, 3, 'gap', 20]);
    expect(pageWindow(20, 20)).toEqual([1, 'gap', 18, 19, 20]);
  });

  it('clampPage и clampLimit не пускают 0, дробь и мусор', () => {
    expect(clampPage('')).toBe(1);
    expect(clampPage('abc')).toBe(1);
    expect(clampPage(2.9)).toBe(2);
    expect(clampLimit('')).toBe(DEFAULT_LIMIT);
    expect(clampLimit('0')).toBe(DEFAULT_LIMIT);
    expect(clampLimit('1000')).toBe(MAX_LIMIT);
  });
});

describe('заголовок ручной статьи', () => {
  it('trim и границы 3..200', () => {
    expect(validateTitle('  Как начать  ')).toEqual({ ok: true, value: 'Как начать' });
    expect(validateTitle('ab')).toEqual({ ok: false, error: 'title_short' });
    expect(validateTitle('a'.repeat(TITLE_MAX_LENGTH))).toMatchObject({ ok: true });
    expect(validateTitle('a'.repeat(TITLE_MAX_LENGTH + 1))).toEqual({
      ok: false,
      error: 'title_long',
    });
  });

  it('не строка и пустая строка — title_missing', () => {
    expect(validateTitle(undefined)).toEqual({ ok: false, error: 'title_missing' });
    expect(validateTitle(42)).toEqual({ ok: false, error: 'title_missing' });
    expect(validateTitle('   ')).toEqual({ ok: false, error: 'title_missing' });
  });
});

describe('slug', () => {
  it('латиница, кириллица и символы', () => {
    expect(slugifyTitle('Coffee Brewing Tips')).toBe('coffee-brewing-tips');
    expect(slugifyTitle('Как заварить кофе')).toBe('kak-zavarit-kofe');
    expect(slugifyTitle('SEO & SMM #1')).toBe('seo-smm-1');
    expect(slugifyTitle('!!!')).toBe('article');
  });

  it('обрезка по SLUG_MAX_LENGTH без хвостового дефиса', () => {
    const slug = slugifyTitle(`${'a'.repeat(SLUG_MAX_LENGTH)} b c`);
    expect(slug.length).toBeLessThanOrEqual(SLUG_MAX_LENGTH);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('isValidSlug принимает нормальные и отклоняет крашеные', () => {
    expect(isValidSlug('coffee-brewing')).toBe(true);
    expect(isValidSlug('a')).toBe(true);
    expect(isValidSlug('-coffee')).toBe(false);
    expect(isValidSlug('coffee-')).toBe(false);
    expect(isValidSlug('coffee--brewing')).toBe(false);
    expect(isValidSlug('Coffee')).toBe(false);
    expect(isValidSlug('coffee brewing')).toBe(false);
    expect(isValidSlug('')).toBe(false);
  });

  it('uniqueSlug: свободный корень, затем -2, -3', () => {
    expect(uniqueSlug('coffee', [])).toBe('coffee');
    expect(uniqueSlug('coffee', ['coffee'])).toBe('coffee-2');
    expect(uniqueSlug('coffee', ['coffee', 'coffee-2'])).toBe('coffee-3');
  });

  it('uniqueSlug не съедает хвостовой номер: guide-2 занят → guide-2-2', () => {
    expect(uniqueSlug('guide-2', ['guide-2'])).toBe('guide-2-2');
    expect(uniqueSlug('guide-2', ['guide', 'guide-2'])).toBe('guide-2-2');
  });

  it('uniqueSlug сдаётся, когда заняты все варианты', () => {
    const taken = ['coffee'];
    for (let suffix = 2; suffix <= 201; suffix += 1) {
      taken.push(`coffee-${String(suffix)}`);
    }
    expect(uniqueSlug('coffee', taken)).toBeNull();
  });
});

describe('parseCreateManualArticle', () => {
  it('project + title: slug и markdown генерируются, slugProvided=false', () => {
    const parsed = parseCreateManualArticle({ project: PROJECT, title: 'Как заварить кофе' });
    if (!parsed.ok) {
      expect.unreachable();
    }
    expect(parsed.value).toEqual({
      projectId: PROJECT,
      title: 'Как заварить кофе',
      slug: 'kak-zavarit-kofe',
      slugProvided: false,
      markdown: '# Как заварить кофе\n\n',
    });
  });

  it('пустой slug равен отсутствию slug', () => {
    const parsed = parseCreateManualArticle({ project: PROJECT, title: 'Manual title', slug: '  ' });
    if (!parsed.ok) {
      expect.unreachable();
    }
    expect(parsed.value.slugProvided).toBe(false);
    expect(parsed.value.slug).toBe('manual-title');
  });

  it('явный slug приводится к нижнему регистру и помечается предоставленным', () => {
    const parsed = parseCreateManualArticle({
      project: PROJECT,
      title: 'Manual title',
      slug: ' My-Slug ',
    });
    if (!parsed.ok) {
      expect.unreachable();
    }
    expect(parsed.value.slug).toBe('my-slug');
    expect(parsed.value.slugProvided).toBe(true);
  });

  it('длинный slug обрезается по SLUG_MAX_LENGTH, а не отклоняется', () => {
    const parsed = parseCreateManualArticle({
      project: PROJECT,
      title: 'Привет мир',
      slug: 'x'.repeat(120),
    });
    if (!parsed.ok) {
      expect.unreachable();
    }
    expect(parsed.value.slug.length).toBe(SLUG_MAX_LENGTH);
  });

  it('битые project, slug и короткий title — коды отказа', () => {
    expect(parseCreateManualArticle({ project: 'x', title: 'Привет' })).toEqual({
      ok: false,
      error: 'project',
    });
    expect(parseCreateManualArticle({ project: PROJECT, title: 'Привет мир', slug: 'Bad Slug' })).toEqual(
      { ok: false, error: 'slug_invalid' },
    );
    expect(parseCreateManualArticle({ project: PROJECT, title: 'ab' })).toEqual({
      ok: false,
      error: 'title_short',
    });
  });

  it('isProjectId принимает только uuid', () => {
    expect(isProjectId(PROJECT)).toBe(true);
    expect(isProjectId('all')).toBe(false);
    expect(isProjectId(null)).toBe(false);
  });
});

describe('toListItem', () => {
  const row: ArticleListRow = {
    id: 'a1',
    slug: 'coffee',
    title: 'Coffee',
    status: 'review',
    is_manual: true,
    project_id: PROJECT,
    project_name: 'Test blog',
    created_at: new Date('2026-11-24T10:00:00.000Z'),
    published_at: null,
  };

  it('snake_case → camelCase, Date → ISO, null остаётся null', () => {
    const item = toListItem(row);
    expect(item).toEqual({
      id: 'a1',
      title: 'Coffee',
      slug: 'coffee',
      status: 'review',
      isManual: true,
      projectId: PROJECT,
      projectName: 'Test blog',
      createdAt: '2026-11-24T10:00:00.000Z',
      publishedAt: null,
    });
  });

  it('незнакомый статус не роняет элемент: он читается как planned', () => {
    expect(toListItem({ ...row, status: 'archived' }).status).toBe('planned');
  });

  it('тоIso терпит строку, Date и мусор', () => {
    expect(toIso('2026-11-24T10:00:00Z')).toBe('2026-11-24T10:00:00.000Z');
    expect(toIso(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z');
    expect(toIso('не дата')).toBeNull();
    expect(toIso(null)).toBeNull();
  });
});

describe('мелочи правил', () => {
  it('статусы списка совпадают с перечислением схемы', () => {
    expect([...ARTICLE_STATUSES].sort()).toEqual(
      ['failed', 'generating', 'planned', 'published', 'ready', 'review'].sort(),
    );
    expect(isArticleStatus('review')).toBe(true);
    expect(isArticleStatus('draft')).toBe(false);
  });

  it('normalizeSearch: trim, нижний регистр, потолок длины', () => {
    expect(normalizeSearch('  CoFFee ')).toBe('coffee');
    expect(normalizeSearch(null)).toBe('');
    expect(normalizeSearch('x'.repeat(500)).length).toBe(QUERY_MAX_LENGTH);
  });

  it('initialMarkdown непустая — её примет валидатор markdown', () => {
    expect(initialMarkdown('  Кофе ')).toBe('# Кофе\n\n');
  });
});

describe('parseViewQuery', () => {
  it('пустой query — дефолты: все проекты, любой статус, поиск пуст, страница 1', () => {
    expect(parseViewQuery({})).toEqual({ search: '', project: ALL, status: 'all', page: 1 });
  });

  it('валидные uuid, статус, поиск и страница приходят как есть', () => {
    expect(
      parseViewQuery({ project: PROJECT, status: 'review', q: 'кофе', page: '2' }),
    ).toEqual({ search: 'кофе', project: PROJECT, status: 'review', page: 2 });
  });

  it('мусор в project и status — дефолты, а не ошибка разбора', () => {
    expect(parseViewQuery({ project: 'foo', status: 'nope' }).project).toBe(ALL);
    expect(parseViewQuery({ project: 'foo', status: 'nope' }).status).toBe('all');
    expect(parseViewQuery({ project: ALL }).project).toBe(ALL);
  });

  it('страница: 0, дробь и буквы прижимаются к 1, 2.9 — к 2', () => {
    expect(parseViewQuery({ page: '0' }).page).toBe(1);
    expect(parseViewQuery({ page: 'abc' }).page).toBe(1);
    expect(parseViewQuery({ page: '-4' }).page).toBe(1);
    expect(parseViewQuery({ page: '2.9' }).page).toBe(2);
    expect(parseViewQuery({ page: '7' }).page).toBe(7);
  });

  it('поиск: trim, нижний регистр и потолок длины', () => {
    expect(parseViewQuery({ q: '  CoFFee  ' }).search).toBe('coffee');
    expect(parseViewQuery({ q: 'x'.repeat(500) }).search.length).toBe(QUERY_MAX_LENGTH);
  });

  it('несколько значений одного имени — берём первое', () => {
    const parsed = parseViewQuery({ status: ['ready', 'failed'], page: ['3', '9'] });
    expect(parsed.status).toBe('ready');
    expect(parsed.page).toBe(3);
  });
});

describe('viewQueryString', () => {
  it('дефолтное состояние не пишет ни одного параметра', () => {
    expect(viewQueryString(viewState())).toBe('');
    expect(viewQueryString(viewState({ project: ALL, status: 'all', page: 1 }))).toBe('');
  });

  it('строка без ведущего ? и только с неот defaulted значениями', () => {
    const qs = viewQueryString(viewState({ status: 'review', page: 3 }));
    expect(qs.startsWith('?')).toBe(false);
    expect(qs).toBe('status=review&page=3');
  });

  it('page=1 не пишется, page=3 пишется; поиск уходит под q', () => {
    expect(viewQueryString(viewState({ page: 1 }))).toBe('');
    expect(viewQueryString(viewState({ page: 3 }))).toBe('page=3');
    const qs = viewQueryString(viewState({ search: 'кофе' }));
    expect(new URLSearchParams(qs).get('q')).toBe('кофе');
  });

  it('порядок параметров фиксирован: project, status, q, page', () => {
    const qs = viewQueryString(
      viewState({ project: PROJECT, status: 'published', search: 'guides', page: 4 }),
    );
    expect(qs.split('&').map((pair) => pair.split('=')[0])).toEqual([
      'project',
      'status',
      'q',
      'page',
    ]);
  });

  it('round-trip: разбор каноничной строки даёт исходное состояние', () => {
    const states: ArticlesViewState[] = [
      viewState(),
      viewState({ project: PROJECT }),
      viewState({ search: 'кофе', page: 2 }),
      viewState({ project: PROJECT, status: 'review', search: 'a b', page: 7 }),
    ];
    for (const state of states) {
      expect(parseViewQuery(queryOf(viewQueryString(state)))).toEqual(state);
    }
  });
});
