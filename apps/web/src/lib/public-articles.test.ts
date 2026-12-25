import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  NEWS_LIMIT,
  countPublicArticles,
  dedupeCardsBySlug,
  fetchLatestPublicArticleCards,
  fetchPublicArticleBySlug,
  fetchPublicArticleCards,
  formatPublicDate,
  formatReadingTime,
  isPublicStatus,
  latestPublicCards,
  normalizeSlug,
  publicCards,
  publicListOffset,
  publicPageCount,
  parsePublicListQuery,
  sortPublicCards,
  toIsoString,
  toPublicArticle,
  toPublicArticleCard,
  type DateFormatCopy,
  type PublicArticlesDb,
  type PublicArticleCard,
  type PublicArticleDbRow,
} from './public-articles';

/** Копия словаря для тестов: те же токены, что в en.ts / ru.ts. */
const enCopy: DateFormatCopy = {
  months: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'],
  dateFormat: '{{month}} {{day}}, {{year}}',
  noDate: '—',
  readingTime: '{{minutes}} min read',
};

const ruCopy: DateFormatCopy = {
  months: ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа',
    'сентября', 'октября', 'ноября', 'декабря'],
  dateFormat: '{{day}} {{month}} {{year}}',
  noDate: '—',
  readingTime: '{{minutes}} мин чтения',
};

/** Строка БД с дефолтами; перезаписываются только интересные поля теста. */
function dbRow(overrides: Partial<PublicArticleDbRow> = {}): PublicArticleDbRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'kak-vybrat-kozemolku',
    title: 'Как выбрать коземолку',
    status: 'ready',
    cover_path: null,
    published_at: '2026-11-23T12:22:03.021Z',
    created_at: '2026-11-20T09:00:00.000Z',
    v_meta_title: 'Коземолка: гид по выбору',
    v_meta_description: 'Что смотреть при выборе.',
    v_html: '<h2>Главное</h2>',
    v_markdown: '## Главное',
    v_reading_time: 9,
    ...overrides,
  };
}

describe('isPublicStatus', () => {
  it('пропускает только ready и published', () => {
    expect(isPublicStatus('ready')).toBe(true);
    expect(isPublicStatus('published')).toBe(true);
  });

  it('не пропускает черновики и служебные статусы', () => {
    for (const status of ['planned', 'generating', 'review', 'failed', 'draft', '']) {
      expect(isPublicStatus(status)).toBe(false);
    }
  });
});

describe('toPublicArticleCard / toPublicArticle', () => {
  it('карточка берёт headline из metaTitle версии', () => {
    expect(toPublicArticleCard(dbRow())).toMatchObject({
      slug: 'kak-vybrat-kozemolku',
      title: 'Как выбрать коземолку',
      headline: 'Коземолка: гид по выбору',
      metaDescription: 'Что смотреть при выборе.',
      publishedAt: '2026-11-23T12:22:03.021Z',
      readingTime: 9,
      image: null,
    });
  });

  it('без версии headline падает на заголовок статьи, текст пустой', () => {
    const card = toPublicArticleCard(
      dbRow({ v_meta_title: null, v_meta_description: null, v_html: null, v_markdown: null, v_reading_time: null }),
    );
    expect(card).toMatchObject({ headline: 'Как выбрать коземолку', metaDescription: null, readingTime: null });

    const article = toPublicArticle(
      dbRow({ v_meta_title: null, v_meta_description: null, v_html: null, v_markdown: null, v_reading_time: null }),
    );
    expect(article).toMatchObject({ html: null, markdown: null });
  });

  it('cover_path становится картинкой карточки', () => {
    const card = toPublicArticleCard(dbRow({ cover_path: '/media/cover-1.png' }));
    expect(card?.image).toBe('/media/cover-1.png');
  });

  it('статья со статусом review не выходит на витрину', () => {
    expect(toPublicArticleCard(dbRow({ status: 'review' }))).toBeNull();
    expect(toPublicArticle(dbRow({ status: 'generating' }))).toBeNull();
  });
});

describe('publicCards', () => {
  it('отсекает непубличные статусы и оставляет готовые', () => {
    const rows = [
      dbRow({ slug: 'a', status: 'ready' }),
      dbRow({ slug: 'b', status: 'review' }),
      dbRow({ slug: 'c', status: 'published' }),
      dbRow({ slug: 'd', status: 'failed' }),
    ];
    // Даты у всех строк одинаковые, поэтому порядок — как из базы: сортировка
    // стабильна и не перемешивает равные значения.
    expect(publicCards(rows).map((card) => card.slug)).toEqual(['a', 'c']);
  });

  it('пустой список строк даёт пустой список карточек', () => {
    expect(publicCards([])).toEqual([]);
    expect(latestPublicCards([])).toEqual([]);
  });

  it('сортирует свежие сверху, статьи без даты — в конце', () => {
    const rows = [
      dbRow({ slug: 'old', published_at: '2026-01-05T00:00:00.000Z' }),
      dbRow({ slug: 'no-date', published_at: null }),
      dbRow({ slug: 'new', published_at: new Date('2026-11-23T00:00:00.000Z') }),
      dbRow({ slug: 'mid', published_at: '2026-06-01T00:00:00.000Z' }),
    ];
    expect(publicCards(rows).map((card) => card.slug)).toEqual(['new', 'mid', 'old', 'no-date']);
  });

  it('битую дату считает отсутствующей, страница не падает', () => {
    const cards = publicCards([dbRow({ slug: 'broken', published_at: 'не дата' })]);
    expect(cards[0]?.publishedAt).toBeNull();
  });

  it('latestPublicCards берёт N самых свежих и по умолчанию это NEWS_LIMIT', () => {
    const rows = Array.from({ length: 13 }, (_, index) =>
      dbRow({
        slug: `article-${index}`,
        published_at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
      }),
    );

    const latest = latestPublicCards(rows, 4);
    expect(latest.map((card) => card.slug)).toEqual(['article-12', 'article-11', 'article-10', 'article-9']);
    expect(latestPublicCards(rows)).toHaveLength(NEWS_LIMIT);
    expect(latestPublicCards(rows, 0)).toEqual([]);
  });
});

describe('sortPublicCards', () => {
  it('не меняет исходный массив', () => {
    const cards = publicCards([
      dbRow({ slug: 'a', published_at: '2026-01-01T00:00:00.000Z' }),
      dbRow({ slug: 'b', published_at: '2026-02-01T00:00:00.000Z' }),
    ]);
    const before = cards.map((card) => card.slug);
    sortPublicCards(cards);
    expect(cards.map((card) => card.slug)).toEqual(before);
  });
});

/** Карточка для тестов дедупликации: важны slug и узнаваемый заголовок. */
function card(slug: string, title = `title-${slug}`): PublicArticleCard {
  return {
    slug,
    title,
    headline: title,
    metaDescription: null,
    publishedAt: '2026-11-23T00:00:00.000Z',
    readingTime: 5,
    image: null,
  };
}

describe('dedupeCardsBySlug', () => {
  it('дубли подряд схлопываются в первое вхождение', () => {
    const first = card('a', 'первая');
    const result = dedupeCardsBySlug([first, card('a', 'дубль'), card('b')]);
    expect(result.map((item) => item.title)).toEqual(['первая', 'title-b']);
    expect(result[0]).toBe(first);
  });

  it('дубли вразбивку схлопываются в первое вхождение, порядок остальных сохраняется', () => {
    const a1 = card('a', 'a-первая');
    const items = [a1, card('b'), card('c'), card('a', 'a-дубль'), card('b', 'b-дубль'), card('d')];
    const result = dedupeCardsBySlug(items);
    expect(result.map((item) => item.slug)).toEqual(['a', 'b', 'c', 'd']);
    expect(result[0]).toBe(a1);
    expect(result[1]?.title).toBe('title-b');
  });

  it('пустой массив и массив без дублей возвращаются без изменений содержимого', () => {
    expect(dedupeCardsBySlug([])).toEqual([]);
    const items = [card('a'), card('b'), card('c')];
    expect(dedupeCardsBySlug(items)).toEqual(items);
  });

  it('не мутирует входной массив', () => {
    const items = [card('a'), card('a'), card('b')];
    dedupeCardsBySlug(items);
    expect(items).toHaveLength(3);
  });
});

describe('toIsoString', () => {
  it('Date и ISO-строку приводит к одному виду', () => {
    const iso = '2026-11-23T12:22:03.021Z';
    expect(toIsoString(new Date(iso))).toBe(iso);
    expect(toIsoString(iso)).toBe(iso);
  });

  it('null, undefined и битое значение — null', () => {
    expect(toIsoString(null)).toBeNull();
    expect(toIsoString(undefined)).toBeNull();
    expect(toIsoString('не дата')).toBeNull();
  });
});

describe('normalizeSlug', () => {
  it('режет пробелы и приводит к нижнему регистру', () => {
    expect(normalizeSlug(' Kak-Vybrat-Kozemolku ')).toBe('kak-vybrat-kozemolku');
  });

  it('отклоняет пустоту, пути, кириллицу и слишком длинные значения', () => {
    expect(normalizeSlug('')).toBeNull();
    expect(normalizeSlug('   ')).toBeNull();
    expect(normalizeSlug('../../etc/passwd')).toBeNull();
    expect(normalizeSlug('slug/with/slash')).toBeNull();
    expect(normalizeSlug('Коземолка')).toBeNull();
    expect(normalizeSlug('a'.repeat(81))).toBeNull();
    expect(normalizeSlug(undefined)).toBeNull();
  });

  it('пропускает ровно максимальную длину из SLUG_MAX_LENGTH', () => {
    expect(normalizeSlug('a'.repeat(80))).toBe('a'.repeat(80));
  });
});

describe('parsePublicListQuery', () => {
  it('без параметров отдаёт первую страницу и размер по умолчанию', () => {
    expect(parsePublicListQuery({})).toEqual({ page: 0, limit: DEFAULT_LIST_LIMIT });
  });

  it('читает числа и первое значение при повторе параметра', () => {
    expect(parsePublicListQuery({ page: '2', limit: '5' })).toEqual({ page: 2, limit: 5 });
    expect(parsePublicListQuery({ page: ['3', '1'] })).toEqual({ page: 3, limit: DEFAULT_LIST_LIMIT });
  });

  it('мусор, отрицательные и запредельные значения — значения по умолчанию', () => {
    expect(parsePublicListQuery({ page: 'abc', limit: '-5' })).toEqual({
      page: 0,
      limit: DEFAULT_LIST_LIMIT,
    });
    expect(parsePublicListQuery({ limit: '500' })).toEqual({ page: 0, limit: MAX_LIST_LIMIT });
  });

  it('смещение и число страниц считаются от разобранных параметров', () => {
    const query = parsePublicListQuery({ page: '2', limit: '5' });
    expect(publicListOffset(query)).toBe(10);
    expect(publicPageCount(12, 5)).toBe(3);
    expect(publicPageCount(0, 5)).toBe(0);
  });
});

describe('formatPublicDate', () => {
  it('дату по-английски и по-русски из Date и из строки', () => {
    const value = new Date(Date.UTC(2026, 10, 23, 12, 22));
    expect(formatPublicDate(value, enCopy)).toBe('November 23, 2026');
    expect(formatPublicDate('2026-11-23T12:22:00.000Z', ruCopy)).toBe('23 ноября 2026');
    expect(formatPublicDate('2026-01-01T00:00:00.000Z', enCopy)).toBe('January 1, 2026');
  });

  it('время не сдвигает дату: считаем по UTC, как formatDate в project-view', () => {
    expect(formatPublicDate('2026-11-23T23:59:00.000Z', ruCopy)).toBe('23 ноября 2026');
  });

  it('нет даты или битая дата — подпись из словаря', () => {
    expect(formatPublicDate(null, enCopy)).toBe('—');
    expect(formatPublicDate('не дата', ruCopy)).toBe('—');
  });
});

describe('formatReadingTime', () => {
  it('подписывает время чтения на двух языках', () => {
    expect(formatReadingTime(9, enCopy)).toBe('9 min read');
    expect(formatReadingTime(11, ruCopy)).toBe('11 мин чтения');
  });

  it('null, ноль и нечисло — null: строку показывать нечего', () => {
    expect(formatReadingTime(null, enCopy)).toBeNull();
    expect(formatReadingTime(0, enCopy)).toBeNull();
    expect(formatReadingTime(Number.NaN, enCopy)).toBeNull();
  });
});

/** UUID аккаунта витрины (SEOArt) — тот, что приходит из SHOWCASE_ACCOUNT_ID. */
const SHOWCASE = '3f1a7f2c-8f0e-4c1b-9d2a-0b7c6d5e4f30';

/**
 * Заглушка подключения: помнит каждый запрос и не даёт сходить в базу молча —
 * пустой `captured` и есть доказательство того, что запроса не было.
 */
function fakeDb(rows: unknown[] = []): {
  db: PublicArticlesDb;
  captured: Array<{ text: string; params: unknown[] }>;
} {
  const captured: Array<{ text: string; params: unknown[] }> = [];
  return {
    captured,
    db: {
      $client: ((strings: TemplateStringsArray, ...values: unknown[]) => {
        captured.push({ text: strings.join('?'), params: values });
        return Promise.resolve(rows);
      }) as never,
    },
  };
}

describe('SQL витрины', () => {
  it('счётчик и список готовых статей фильтруются по одним и тем же статусам', async () => {
    const { db, captured } = fakeDb([{ total: '2' }]);

    await expect(countPublicArticles(SHOWCASE, db)).resolves.toBe(2);

    const query = captured[0];
    expect(query?.text).toContain('a.status IN (');
    expect(query?.params).toEqual([SHOWCASE, 'ready', 'published']);
  });

  it('все четыре выборки джойнят projects и ограничивают выборку аккаунтом витрины', async () => {
    const { db, captured } = fakeDb([]);

    await fetchPublicArticleCards(parsePublicListQuery({ page: '1', limit: '5' }), SHOWCASE, db);
    await fetchLatestPublicArticleCards(SHOWCASE, 4, db);
    await countPublicArticles(SHOWCASE, db);
    await fetchPublicArticleBySlug('kak-vybrat-kozemolku', SHOWCASE, db);

    expect(captured).toHaveLength(4);
    for (const query of captured) {
      expect(query.text).toContain('JOIN projects p ON p.id = a.project_id');
      expect(query.text).toContain('p.account_id = ?');
      expect(query.text).toContain('a.status IN (?, ?)');
      expect(query.params).toContain(SHOWCASE);
    }
  });

  it('параметризовано всё: в текст запроса значения не подставляются', async () => {
    const { db, captured } = fakeDb([]);

    await fetchPublicArticleBySlug('kak-vybrat-kozemolku', SHOWCASE, db);
    await fetchPublicArticleCards(parsePublicListQuery({ page: '2', limit: '5' }), SHOWCASE, db);

    expect(captured[0]?.params).toEqual(['kak-vybrat-kozemolku', SHOWCASE, 'ready', 'published']);
    expect(captured[1]?.params).toEqual([SHOWCASE, 'ready', 'published', 5, 10]);
    expect(captured[1]?.text).not.toContain(SHOWCASE);
  });

  it('строки из базы становятся карточками и полной статьёй', async () => {
    const list = fakeDb([dbRow()]);
    const cards = await fetchPublicArticleCards(parsePublicListQuery({}), SHOWCASE, list.db);
    expect(cards.map((card) => card.slug)).toEqual(['kak-vybrat-kozemolku']);

    const one = fakeDb([dbRow()]);
    const article = await fetchPublicArticleBySlug('kak-vybrat-kozemolku', SHOWCASE, one.db);
    expect(article).toMatchObject({ slug: 'kak-vybrat-kozemolku', html: '<h2>Главное</h2>' });

    const latest = fakeDb([dbRow({ slug: 'свежая' })]);
    await expect(fetchLatestPublicArticleCards(SHOWCASE, 3, latest.db)).resolves.toHaveLength(1);
  });

  it('аккаунт витрины не задан: пусто, null и ни одного запроса в базу', async () => {
    const { db, captured } = fakeDb([dbRow()]);

    await expect(fetchPublicArticleCards(parsePublicListQuery({}), null, db)).resolves.toEqual([]);
    await expect(fetchLatestPublicArticleCards(null, 5, db)).resolves.toEqual([]);
    await expect(fetchLatestPublicArticleCards(null, undefined, db)).resolves.toEqual([]);
    await expect(countPublicArticles(null, db)).resolves.toBe(0);
    await expect(fetchPublicArticleBySlug('kak-vybrat-kozemolku', null, db)).resolves.toBeNull();

    expect(captured).toEqual([]);
  });
});
