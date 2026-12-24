import { describe, expect, it } from 'vitest';

import { sanitizeHtml } from './sanitize-html';

/** В выводе не должно быть ни обработчиков, ни исполняемых схем — ни в каком виде. */
function expectInert(html: string): void {
  const out = sanitizeHtml(html);
  expect(out).not.toMatch(/\son[a-z]/i);
  expect(out.toLowerCase()).not.toContain('javascript:');
  expect(out.toLowerCase()).not.toContain('<script');
  expect(out.toLowerCase()).not.toContain('<iframe');
}

describe('sanitizeHtml: опасное удаляется', () => {
  it('<script> вырезается вместе с содержимым', () => {
    expect(sanitizeHtml('<script>alert(1)</script>')).toBe('');
    expect(sanitizeHtml('<p>до</p><script>alert(1)</script><p>после</p>')).toBe(
      '<p>до</p><p>после</p>',
    );
  });

  it('регистр и пробелы в имени тега не помогают', () => {
    expect(sanitizeHtml('<SCRIPT>alert(1)</SCRIPT>')).toBe('');
    expect(sanitizeHtml('<ScRiPt src="x.js"></ScRiPt>')).toBe('');
    expect(sanitizeHtml('<script\n>alert(1)</script>')).toBe('');
  });

  it('незакрытый <script> уносит остаток документа', () => {
    expect(sanitizeHtml('<p>ок</p><script>alert(1)')).toBe('<p>ок</p>');
  });

  it('onerror и прочие on* удаляются, тег остаётся', () => {
    expect(sanitizeHtml('<img src=x onerror="alert(1)">')).toBe('<img src="x">');
    expect(sanitizeHtml('<body onload=alert(1)>')).toBe('');
    expect(sanitizeHtml('<a href="/ok" ONCLICK="alert(1)">текст</a>')).toBe(
      '<a href="/ok">текст</a>',
    );
    expect(sanitizeHtml('<p oNMouseOver="alert(1)">текст</p>')).toBe('<p>текст</p>');
  });

  it('опасные контейнеры удаляются вместе с содержимым', () => {
    for (const html of [
      '<iframe src="https://evil.example"></iframe>',
      '<svg onload="alert(1)"><circle/></svg>',
      '<object data="x.swf"></object>',
      '<embed src="x.swf">',
      '<style>body{display:none}</style>',
      '<template><img src=x onerror=alert(1)></template>',
      '<noscript><img src=x onerror=alert(1)></noscript>',
      '<math><mtext><script>alert(1)</script></mtext></math>',
      '<form action="https://evil.example"><input name="t"></form>',
    ]) {
      expectInert(html);
    }
    expect(sanitizeHtml('<svg onload="alert(1)">текст</svg>')).toBe('');
    expect(sanitizeHtml('<form action="/x">текст формы</form>')).toBe('текст формы');
  });

  it('style, srcdoc и formaction запрещены всегда', () => {
    expect(sanitizeHtml('<p style="background:url(javascript:alert(1))">текст</p>')).toBe(
      '<p>текст</p>',
    );
    expect(sanitizeHtml('<iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>')).toBe('');
    expect(sanitizeHtml('<button formaction="javascript:alert(1)">жми</button>')).toBe('жми');
  });

  it('комментарии, doctype и PI удаляются', () => {
    expect(sanitizeHtml('<!-- <script>alert(1)</script> -->текст')).toBe('текст');
    expect(sanitizeHtml('<!DOCTYPE html><p>текст</p>')).toBe('<p>текст</p>');
    expect(sanitizeHtml('<?xml version="1.0"?><p>текст</p>')).toBe('<p>текст</p>');
    expect(sanitizeHtml('<p>а<!-- вложен <!-- комментарий -->б</p>')).toBe('<p>аб</p>');
  });

  it('неизвестный тег исчезает, его текст остаётся', () => {
    expect(sanitizeHtml('<marquee>текст</marquee>')).toBe('текст');
    expect(sanitizeHtml('<blink a="1">текст</blink>')).toBe('текст');
    expect(sanitizeHtml('<custom-element>текст</custom-element>')).toBe('текст');
  });

  it('одиночный `<` остаётся текстом, а не началом тега', () => {
    expect(sanitizeHtml('a < b > c')).toBe('a &lt; b &gt; c');
    expect(sanitizeHtml('5 <3 вас')).toBe('5 &lt;3 вас');
  });
});

describe('sanitizeHtml: схемы URL', () => {
  it('javascript:, data: и vbscript: отклоняются — ссылка остаётся без href', () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">клик</a>')).toBe('<a>клик</a>');
    expect(sanitizeHtml('<a href="data:text/html;base64,PHNjcmlwdD4=">клик</a>')).toBe('<a>клик</a>');
    expect(sanitizeHtml('<a href="vbscript:msgbox(1)">клик</a>')).toBe('<a>клик</a>');
    expect(sanitizeHtml('<img src="javascript:alert(1)" alt="а">')).toBe('<img alt="а">');
    expect(sanitizeHtml('<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="а">')).toBe('<img alt="а">');
  });

  it('регистр, пробелы, управляющие символы и HTML-сущности схему не прячут', () => {
    for (const href of [
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      'javascript&#58;alert(1)',
      'javascript&#x3a;alert(1)',
      'javascript&#0000058;alert(1)',
      'javascript&colon;alert(1)',
      '&#106;avascript:alert(1)',
      '\u0001javascript:alert(1)',
    ]) {
      const out = sanitizeHtml(`<a href="${href}">клик</a>`);
      expect(out, href).toBe('<a>клик</a>');
      expectInert(`<a href="${href}">клик</a>`);
    }
  });

  it('mailto и tel разрешены только у ссылок', () => {
    expect(sanitizeHtml('<a href="mailto:hi@example.com">почта</a>')).toBe(
      '<a href="mailto:hi@example.com">почта</a>',
    );
    expect(sanitizeHtml('<a href="tel:+70000000000">телефон</a>')).toBe(
      '<a href="tel:+70000000000">телефон</a>',
    );
    expect(sanitizeHtml('<img src="mailto:hi@example.com" alt="а">')).toBe('<img alt="а">');
  });

  it('относительные URL, якоря, //host и путь сохраняются', () => {
    for (const href of ['/blog', 'blog/post', '#section', '//example.com/x', './a/b.html']) {
      expect(sanitizeHtml(`<a href="${href}">текст</a>`)).toBe(`<a href="${href}">текст</a>`);
    }
  });

  it('плейсхолдер в href сохраняется — значения подставят позже и экранированными', () => {
    expect(sanitizeHtml('<a href="{{url}}">текст</a>')).toBe('<a href="{{url}}">текст</a>');
    expect(sanitizeHtml('<a href="https://{{domain}}/blog">текст</a>')).toBe(
      '<a href="https://{{domain}}/blog">текст</a>',
    );
    expect(sanitizeHtml('<img src="{{image}}" alt="а">')).toBe('<img src="{{image}}" alt="а">');
    // А вот.placeholders, которыми прикрывают опасную схему, не проходит.
    expect(sanitizeHtml('<a href="{{scheme}}javascript:alert(1)">текст</a>')).toBe('<a>текст</a>');
  });
});

describe('sanitizeHtml: разрешённая разметка', () => {
  it('вся разметка markdownToHtml проходит без потерь', () => {
    const html = [
      '<h2 id="glavnoe">Главное</h2>',
      '<p>Обычный <strong>жирный</strong>, <em>курсив</em>, <del>старое</del> и <code>код</code>.</p>',
      '<a href="https://example.com/a" rel="nofollow noopener">ссылка</a>',
      '<img src="https://example.com/c.png" alt="обложка" loading="lazy">',
      '<ul><li>раз</li><li>два</li></ul>',
      '<ol start="3"><li>три</li></ol>',
      '<blockquote><p>цитата</p></blockquote>',
      '<pre><code>npm i</code></pre>',
      '<table><thead><tr><th>Заголовок</th></tr></thead><tbody><tr><td>Ячейка</td></tr></tbody></table>',
      '<hr>',
    ].join('\n');
    expect(sanitizeHtml(html)).toBe(html);
  });

  it('заголовки h1..h6 с id, абзацы, div/span и классы сохраняются', () => {
    const html =
      '<div class="wrap"><h3 id="a">Заголовок</h3><p class="lead">Текст</p><span>внутри</span></div>';
    expect(sanitizeHtml(html)).toBe(html);
  });

  it('атрибуты с кавычками, без кавычек и булевы разбираются корректно', () => {
    expect(sanitizeHtml('<a href=/blog>текст</a>')).toBe('<a href="/blog">текст</a>');
    expect(sanitizeHtml("<a href='/blog'>текст</a>")).toBe('<a href="/blog">текст</a>');
    expect(sanitizeHtml('<a href = "/blog" >текст</a>')).toBe('<a href="/blog">текст</a>');
    expect(sanitizeHtml('<ol reversed><li>а</li></ol>')).toBe('<ol reversed><li>а</li></ol>');
    expect(sanitizeHtml('<a href="/x" target=_blank>текст</a>')).toBe(
      '<a href="/x" target="_blank">текст</a>',
    );
    expect(sanitizeHtml('<a href="/x">текст</a >')).toBe('<a href="/x">текст</a>');
  });

  it('кавычка и `<` в значении атрибута не разрывают тег', () => {
    expect(sanitizeHtml('<p title=Иван"Петров>текст</p>')).toBe('<p title="Иван&quot;Петров">текст</p>');
    expect(sanitizeHtml('<p title=\'а"б\'>текст</p>')).toBe('<p title="а&quot;б">текст</p>');
    expect(sanitizeHtml('<p title="а<b>б">текст</p>')).toBe('<p title="а&lt;b&gt;б">текст</p>');
    expect(sanitizeHtml('<p title=x<script>alert(1)</script>')).toBe(
      '<p title="x&lt;script">alert(1)</p>',
    );
  });

  it('готовые сущности не удваиваются, сырая `&` экранируется', () => {
    expect(sanitizeHtml('<a href="/s?a=1&amp;b=2">текст</a>')).toBe('<a href="/s?a=1&amp;b=2">текст</a>');
    expect(sanitizeHtml('<p>кофе &amp; чай</p>')).toBe('<p>кофе &amp; чай</p>');
    expect(sanitizeHtml('<p>кофе & чай</p>')).toBe('<p>кофе &amp; чай</p>');
    expect(sanitizeHtml('<p>&lt;не тег&gt;</p>')).toBe('<p>&lt;не тег&gt;</p>');
  });

  it('вывод никогда не содержит on…= и javascript:', () => {
    const nasty = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<a href="javascript:alert(1)">x</a>',
      '<a href="javascript&#58;alert(1)">x</a>',
      '<svg onload=alert(1)></svg>',
      '<iframe src="https://evil.example"></iframe>',
      '<object data="x"></object><embed src="x">',
      '<form><button formaction="javascript:alert(1)">ok</button></form>',
      '<div style="width:expression(alert(1))">x</div>',
    ].join('');
    const out = sanitizeHtml(nasty);
    expectInert(out);
    expect(out).not.toMatch(/on[a-z]+\s*=/i);
    expect(out).not.toMatch(/\son/i);
    // От мусора остаются только текст ссылок, текст формы и div без атрибута style.
    expect(out).toBe('<img src="x"><a>x</a><a>x</a>ok<div>x</div>');
  });
});

describe('sanitizeHtml: структура вывода', () => {
  it('открытые теги закрываются, лишние закрывающие игнорируются', () => {
    expect(sanitizeHtml('<p>текст')).toBe('<p>текст</p>');
    expect(sanitizeHtml('<div><p>тек</p>')).toBe('<div><p>тек</p></div>');
    expect(sanitizeHtml('</p>текст<p>')).toBe('текст<p></p>');
    expect(sanitizeHtml('<em><strong>текст</em></strong>')).toBe('<em><strong>текст</strong></em>');
  });

  it('пустой ввод и текст без разметки выводятся как есть', () => {
    expect(sanitizeHtml('')).toBe('');
    expect(sanitizeHtml('просто текст')).toBe('просто текст');
  });

  it('идемпотентен: второй проход ничего не меняет', () => {
    const once = sanitizeHtml(
      '<div onclick="x"><p>а &amp; б</p><a href="javascript:alert(1)">ссылка</a><br/></div>',
    );
    expect(sanitizeHtml(once)).toBe(once);
  });
});
