import { describe, expect, it } from 'vitest';

import type { SqlExecutor } from './billing';
import {
  addTemplate,
  escapeHtml,
  generatePages,
  parseRows,
  parseTemplate,
  pageTitle,
  renderPage,
  slugFromRow,
  validateTemplateBody,
  type PseoRow,
} from './pseo';

const TEMPLATE = '# Best {{category}} in {{city}}\n\nLook for {{category}} near {{city}}.';

describe('parseTemplate', () => {
  it('возвращает плейсхолдеры по порядку появления', () => {
    expect(parseTemplate(TEMPLATE)).toEqual(['category', 'city']);
  });

  it('не дублирует повторное упоминание', () => {
    expect(parseTemplate('{{a}} and {{b}} and {{a}} again')).toEqual(['a', 'b']);
  });

  it('допускает пробелы внутри плейсхолдера', () => {
    expect(parseTemplate('{{ city }}')).toEqual(['city']);
  });

  it('пустой шаблон — пустой список', () => {
    expect(parseTemplate('no placeholders')).toEqual([]);
  });
});

describe('parseRows', () => {
  it('CSV: строки данных в массив объектов', () => {
    const rows = parseRows('city,category\nMoscow,cafes\nBerlin,bakeries');
    expect(rows).toEqual([
      { city: 'Moscow', category: 'cafes' },
      { city: 'Berlin', category: 'bakeries' },
    ]);
  });

  it('CSV с кавычками: запятая внутри значения — литерал', () => {
    const rows = parseRows('city,note\n"Prague, Czech",old town');
    expect(rows).toEqual([{ city: 'Prague, Czech', note: 'old town' }]);
  });

  it('CSV с табуляцией', () => {
    const rows = parseRows('a\tb\n1\t2');
    expect(rows).toEqual([{ a: '1', b: '2' }]);
  });

  it('ключ=значение: одна строка данных из пар', () => {
    const rows = parseRows('city=Moscow\ncategory=cafes');
    expect(rows).toEqual([{ city: 'Moscow', category: 'cafes' }]);
  });

  it('CSV без данных — null', () => {
    expect(parseRows('city,category')).toBeNull();
  });

  it('пустой ввод — null', () => {
    expect(parseRows('   \n ')).toBeNull();
  });

  it('разное число колонок — null', () => {
    expect(parseRows('a,b\n1')).toBeNull();
  });

  it('ключ=значение без пары — null', () => {
    expect(parseRows('city=Moscow\nno separator here')).toBeNull();
  });
});

describe('renderPage', () => {
  const row: PseoRow = { city: 'Moscow', category: 'cafes' };

  it('подставляет значения в шаблон', () => {
    expect(renderPage('Best {{category}} in {{city}}', row)).toBe('Best cafes in Moscow');
  });

  it('экранирует HTML в значениях', () => {
    expect(renderPage('{{x}}', { x: '<script>alert(1)</script>' })).toBe(
      '&lt;script&gt;alert(1)&lt;/script&gt;',
    );
  });

  it('плейсхолдер без значения — пустая строка', () => {
    expect(renderPage('{{a}}-{{b}}', { a: 'x' })).toBe('x-');
  });

  it('шаблон без плейсхолдеров — без изменений', () => {
    expect(renderPage('plain text', { a: 'x' })).toBe('plain text');
  });
});

describe('escapeHtml', () => {
  it('экранирует и кавычки', () => {
    expect(escapeHtml('a"b\'c<d>e&f')).toBe('a&quot;b&#39;c&lt;d&gt;e&amp;f');
  });
});

describe('renderPage: шаблон чистится до подстановки значений (П4)', () => {
  it('<script> из шаблона исчезает, разметка и значения остаются', () => {
    expect(renderPage('<h1>{{city}}</h1><script>alert(1)</script>', { city: 'Moscow' })).toBe(
      '<h1>Moscow</h1>',
    );
  });

  it('on* у разрешённого тега удаляется, тег остаётся', () => {
    expect(renderPage('<p onclick="alert(1)">город {{city}}</p>', { city: 'Москва' })).toBe(
      '<p>город Москва</p>',
    );
    expect(renderPage('<img src="{{logo}}" onerror="alert(1)">', { logo: '/l.png' })).toBe(
      '<img src="/l.png">',
    );
  });

  it('javascript:, data: и их спрятанные варианты остаются без href', () => {
    expect(renderPage('<a href="javascript:alert(1)">x</a>', {})).toBe('<a>x</a>');
    expect(renderPage('<a href="javascript&#58;alert(1)">x</a>', {})).toBe('<a>x</a>');
    expect(renderPage('<a href="JaVaScRiPt:alert(1)">x</a>', {})).toBe('<a>x</a>');
    expect(renderPage('<a href="data:text/html,<script>alert(1)</script>">x</a>', {})).toBe(
      '<a>x</a>',
    );
  });

  it('плейсхолдеры в тексте и в атрибутах доживают до подстановки', () => {
    expect(renderPage('<a href="{{url}}">{{city}}</a>', { url: '/blog', city: 'Москва' })).toBe(
      '<a href="/blog">Москва</a>',
    );
    expect(
      renderPage('<a href="https://{{domain}}/x">https://{{domain}}/x</a>', { domain: 'example.com' }),
    ).toBe('<a href="https://example.com/x">https://example.com/x</a>');
  });

  it('значение не может создать новый атрибут: кавычки экранированы', () => {
    const out = renderPage('<a href="/{{x}}">текст</a>', { x: '" onload="alert(1)' });
    expect(out).toBe('<a href="/&quot; onload=&quot;alert(1)">текст</a>');
    expect(out).not.toContain('" onload=');
  });

  it('экранирование значений работает как раньше', () => {
    expect(renderPage('{{x}}', { x: `a"b'c<d>e&f` })).toBe('a&quot;b&#39;c&lt;d&gt;e&amp;f');
  });
});

describe('pageTitle и slugFromRow', () => {
  const row: PseoRow = { city: 'Moscow', category: 'Cafes' };

  it('заголовок — значение первого плейсхолдера (как в строке)', () => {
    expect(pageTitle(TEMPLATE, row)).toBe('Cafes');
  });

  it('slug — значение первого плейсхолдера, строчные, дефисы', () => {
    expect(slugFromRow(TEMPLATE, row)).toBe('cafes');
  });

  it('slug из значения с пробелами и пунктуацией', () => {
    expect(slugFromRow('best {{topic}}!', { topic: 'Best, Cool Topic!' })).toBe('best-cool-topic');
  });

  it('без плейсхолдеров — пустые строки', () => {
    expect(pageTitle('plain', row)).toBe('');
    expect(slugFromRow('plain', row)).toBe('');
  });
});

/**
 * Заглушка SqlExecutor: помнит запросы и отвечает по их тексту, поэтому SQL
 * часть pSEO проверяется без базы.
 */
function fakeSql(respond: (text: string) => unknown[]): {
  sql: SqlExecutor;
  queries: Array<{ text: string; params: unknown[] }>;
} {
  const queries: Array<{ text: string; params: unknown[] }> = [];
  const sql = (<T>(strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    queries.push({ text, params: values });
    return Promise.resolve(respond(text) as T[]);
  }) as unknown as SqlExecutor;
  sql.begin = <T>(handler: (tx: SqlExecutor) => Promise<T>): Promise<T> => handler(sql);
  return { queries, sql };
}

describe('addTemplate: в базу уходит санитайженный шаблон', () => {
  it('script, onerror и javascript: не доходят до INSERT', async () => {
    const { queries, sql } = fakeSql((text) =>
      text.includes('INSERT INTO pseo_templates') ? [{ id: 'tpl-1' }] : [],
    );

    const id = await addTemplate(sql, {
      accountId: 'acc-1',
      projectId: 'proj-1',
      name: 'Cities',
      template:
        '<h1>{{city}}</h1><script>alert(1)</script><p onclick="alert(1)">привет</p>' +
        '<a href="javascript:alert(1)">ссылка</a>',
      rows: [{ city: 'Moscow' }],
    });

    expect(id).toBe('tpl-1');
    const insert = queries.find((query) => query.text.includes('INSERT INTO pseo_templates'));
    expect(insert?.params[3]).toBe('<h1>{{city}}</h1><p>привет</p><a>ссылка</a>');
  });
});

describe('generatePages: версия статьи без исполняемого HTML', () => {
  it('markdown и html готовятся из очищенного шаблона', async () => {
    const stored =
      '<h1>{{city}}</h1><script>alert(1)</script><img src=x onerror=alert(1)>' +
      '<a href="javascript:alert(1)">x</a>';
    const { queries, sql } = fakeSql((text) => {
      if (text.includes('SELECT id, project_id, template, rows FROM pseo_templates')) {
        return [{ id: 'tpl-1', project_id: 'proj-1', template: stored, rows: [{ city: 'Moscow' }] }];
      }
      if (text.includes('INSERT INTO articles')) {
        return [{ id: 'art-1' }];
      }
      return [];
    });

    await expect(generatePages(sql, { accountId: 'acc-1', templateId: 'tpl-1' })).resolves.toBe(1);

    const insert = queries.find((query) => query.text.includes('INSERT INTO article_versions'));
    expect(insert).toBeDefined();
    // Параметры INSERT: article_id, markdown, html (version в запросе литералом).
    const [markdown, html] = (insert?.params.slice(1) ?? []) as [string, string];
    expect(markdown).toBe('<h1>Moscow</h1><img src="x"><a>x</a>');
    expect(html).toBe(markdown);
  });
});

describe('validateTemplateBody', () => {
  const valid = {
    name: 'Cities',
    template: 'Best {{city}}',
    rows: [{ city: 'Moscow' }],
  };

  it('корректное тело проходит', () => {
    expect(validateTemplateBody(valid)).toEqual({ ok: true });
  });

  it('пустой name — ошибка', () => {
    expect(validateTemplateBody({ ...valid, name: '  ' })).toEqual({ ok: false, code: 'name' });
  });

  it('пустой template — ошибка', () => {
    expect(validateTemplateBody({ ...valid, template: '' })).toEqual({ ok: false, code: 'template' });
  });

  it('шаблон, из которого после санитайзера ничего не осталось, — ошибка template', () => {
    expect(validateTemplateBody({ ...valid, template: '<script>alert(1)</script>' })).toEqual({
      ok: false,
      code: 'template',
    });
    expect(validateTemplateBody({ ...valid, template: '<!-- только комментарий -->' })).toEqual({
      ok: false,
      code: 'template',
    });
  });

  it('разрешённая разметка шаблона проходит как раньше', () => {
    expect(validateTemplateBody({ ...valid, template: '<h1>{{city}}</h1><p>текст</p>' })).toEqual({
      ok: true,
    });
  });

  it('rows не массив — ошибка', () => {
    expect(validateTemplateBody({ ...valid, rows: 'nope' })).toEqual({ ok: false, code: 'rows' });
  });

  it('rows с нестроковым значением — ошибка', () => {
    expect(validateTemplateBody({ ...valid, rows: [{ city: 42 }] })).toEqual({ ok: false, code: 'rows' });
  });

  it('rows больше 500 — ошибка', () => {
    const rows = Array.from({ length: 501 }, (_, i) => ({ city: `c${i}` }));
    expect(validateTemplateBody({ ...valid, rows })).toEqual({ ok: false, code: 'rows' });
  });
});
