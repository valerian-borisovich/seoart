/**
 * Allowlist-санитайзер HTML: из чужой разметки остаются только теги и атрибуты,
 * которые мы разрешили, и только с безопасными значениями URL.
 *
 * Зачем. Пользователь пишет pSEO-шаблон (`POST /api/pseo/templates`), он
 * попадает в `article_versions.html`, а тот вставляется в страницу через
 * `dangerouslySetInnerHTML` (`apps/web/src/app/blog/article-view.tsx`).
 * Экранирования значений плейсхолдеров (`escapeHtml` в `lib/pseo.ts`) мало:
 * опасен сам шаблон — `<script>`, `onerror=`, `href="javascript:"`.
 *
 * Правила:
 *   - теги — только из списка (вся разметка `markdownToHtml` плюс обычная
 *     HTML-текучка, которую человек реально пишет в шаблоне);
 *   - атрибуты — глобальные плюс список по тегу;
 *   - `on*`, `style`, `srcdoc`, `formaction` и прочие «атрибуты-поведение»
 *     запрещены всегда, даже у разрешённых тегов;
 *   - `href`/`src`/`cite` — http(s), относительные (в том числе `//host`), для
 *     `href` ещё `mailto:` и `tel:`, плюс плейсхолдеры pSEO `{{...}}`;
 *     `javascript:`, `data:`, `vbscript:` и прочие схемы — мимо, в том числе
 *     спрятанные за пробелами, управляющими символами и HTML-сущностями
 *     (`&#58;` и `&colon;` декодируются перед проверкой);
 *   - опасные контейнеры (`script`, `style`, `iframe`, `svg`, `object`, …)
 *     вырезаются вместе с содержимым, как и комментарии, doctype и PI;
 *   - неизвестный тег исчезает, его текст остаётся.
 *
 * Вывод всегда экранирован: `<`, `>` и «сырая» `&` в тексте, кавычки ещё и в
 * значениях атрибутов. Уже готовые сущности (`&amp;`, `&#58;`) не удваиваются —
 * иначе ссылка `?a=1&amp;b=2` перестала бы быть ссылкой.
 *
 * ВАЖНО про порядок: санитайзер применяют к ШАБЛОНУ до подстановки значений
 * (см. `renderPage` в `lib/pseo.ts`). Значения пользователя экранируются
 * отдельно, и в шаблон они попадают уже строкой: `&lt;` из данных остаётся
 * текстом, а не разбирается санитайзером как HTML.
 */

/** Опасные контейнеры: вырезаются ВМЕСТЕ с содержимым (текст внутри — код, а не текст). */
const DROP_WITH_CONTENT: ReadonlySet<string> = new Set([
  'applet',
  'embed',
  'frame',
  'frameset',
  'head',
  'iframe',
  'math',
  'noframes',
  'noscript',
  'object',
  'plaintext',
  'script',
  'style',
  'svg',
  'template',
  'textarea',
  'title',
  'xmp',
]);

/** Пустые теги: закрывающей части нет и не нужно. */
const VOID_TAGS: ReadonlySet<string> = new Set(['area', 'br', 'col', 'hr', 'img']);

/** Пустые теги из опасных: у `embed`/`frame` содержимого нет, искать `</embed>` бессмысленно. */
const DROP_VOID_TAGS: ReadonlySet<string> = new Set(['embed', 'frame']);

/** Атрибуты, разрешённые у любого тега из списка. */
const GLOBAL_ATTRS: ReadonlySet<string> = new Set(['class', 'dir', 'id', 'lang', 'title']);

/** Атрибуты по тегам — дополнительно к глобальным. */
const TAG_ATTRS: Readonly<Record<string, readonly string[]>> = {
  a: ['href', 'rel', 'target'],
  blockquote: ['cite'],
  del: ['cite', 'datetime'],
  img: ['alt', 'height', 'loading', 'src', 'width'],
  ins: ['cite', 'datetime'],
  li: ['value'],
  ol: ['reversed', 'start', 'type'],
  q: ['cite'],
  table: ['summary'],
  td: ['colspan', 'headers', 'rowspan'],
  th: ['abbr', 'colspan', 'headers', 'rowspan', 'scope'],
  time: ['datetime'],
};

/** Обычная текстовая и блочная разметка: атрибуты у неё только глобальные. */
const PLAIN_TAGS: readonly string[] = [
  'a',
  'abbr',
  'article',
  'aside',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'ins',
  'li',
  'main',
  'mark',
  'nav',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
];

/** Всё, что санитайзер может оставить в выводе. */
const ALLOWED_TAGS: ReadonlySet<string> = new Set(PLAIN_TAGS);

/** Атрибуты, чьё значение — URL: для них отдельная проверка схемы. */
const URL_ATTRS: ReadonlySet<string> = new Set(['cite', 'href', 'src']);

/**
 * Атрибуты-«поведение»: меняют действия браузера или тянут чужой код.
 * Отдельный запрет — второй эшелон: их нет в allowlist'е, но правило должно
 * быть видно в коде, а не выводиться из отсутствия в списке.
 */
const FORBIDDEN_ATTR_RE = /^(on.+|style|srcdoc|srcset|formaction|form.+|xlink:.+|xmlns(?::.*)?|dynsrc|lowsrc)$/i;

/** Схема в начале URL: `javascript:`, `data:`, `http:`… (после нормализации). */
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;

/** Плейсхолдер pSEO `{{имя}}`: его значение подставят позже, схему не проверить. */
const PLACEHOLDER_PART_RE = /\{\{[^{}]*\}\}/g;

/** Сущности, которыми можно спрятать схему: нужны только для проверки URL. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  ast: '*',
  colon: ':',
  commat: '@',
  dollar: '$',
  equals: '=',
  gt: '>',
  hyphen: '-',
  lbrack: '[',
  lpar: '(',
  lowbar: '_',
  lt: '<',
  nbsp: '\u00a0',
  newline: '\n',
  num: '#',
  percent: '%',
  period: '.',
  plus: '+',
  quest: '?',
  quot: '"',
  rbrack: ']',
  rpar: ')',
  semicolon: ';',
  slash: '/',
  sol: '/',
  tab: '\t',
  verbar: '|',
};

/** Символ, которого может не быть (чтение за концом строки). */
function at(html: string, index: number): string {
  return html[index] ?? '';
}

/**
 * Экранирование текста. `&` остаётся как есть, только если начинает похожую на
 * сущность последовательность (`&amp;`, `&#58;`, `&#x3c;`) — иначе уже
 * экранированный HTML превратился бы в `&amp;lt;`.
 */
function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&(?![a-z][a-z0-9]{1,30};|#\d{1,8};|#x[0-9a-f]{1,8};)/gi, '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Значение атрибута: к тексту добавляются кавычки — они не должны закрыть атрибут. */
function escapeAttributeValue(raw: string): string {
  return escapeHtmlText(raw).replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/** Декодирование сущностей — только чтобы увидеть схему, спрятанную в `&#58;`. */
function decodeEntities(raw: string): string {
  return raw.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);?/gi, (whole: string, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
        return whole;
      }
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/**
 * Выкинуть пробелы и управляющие символы: `java\tscript:` и ` javascript:`
 * браузер видит как `javascript:`, поэтому схему проверяем по «плотному»
 * значению. Циклом, а не `replace(/[\u0000-\u0020…]/)`: литерал с управляющим
 * диапазоном eslint справедливо считает опечаткой.
 */
function stripControlChars(value: string): string {
  let dense = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || (code >= 0x7f && code <= 0xa0)) {
      continue;
    }
    dense += char;
  }
  return dense;
}

/**
 * Разрешённый ли URL. Проверяется декодированное значение без пробелов и
 * управляющих символов — ровно в таком виде схему увидит браузер.
 *
 * Плейсхолдер `{{url}}` вырезается перед проверкой: `<a href="{{url}}">` —
 * штатный шаблон, а `{{x}}javascript:alert(1)` остаётся опасным и отклоняется.
 */
function isSafeUrl(raw: string, allowMail: boolean): boolean {
  const candidate = stripControlChars(decodeEntities(raw)).replace(PLACEHOLDER_PART_RE, '');
  if (candidate === '' || candidate.startsWith('#') || candidate.startsWith('/')) {
    return true;
  }
  const scheme = SCHEME_RE.exec(candidate)?.[1]?.toLowerCase();
  if (scheme === undefined) {
    return true;
  }
  if (scheme === 'http' || scheme === 'https') {
    return true;
  }
  return allowMail && (scheme === 'mailto' || scheme === 'tel');
}

/** Разрешён ли атрибут у тега. */
function isAllowedAttr(tag: string, name: string): boolean {
  if (FORBIDDEN_ATTR_RE.test(name)) {
    return false;
  }
  if (GLOBAL_ATTRS.has(name)) {
    return true;
  }
  return (TAG_ATTRS[tag] ?? []).includes(name);
}

/** Один атрибут тега после разбора: `value === null` — булев атрибут без значения. */
type Attr = { readonly name: string; readonly value: string | null };

/** Разобранный тег: `end` — позиция сразу за `>` (или за концом строки). */
type Tag = {
  readonly name: string;
  readonly closing: boolean;
  readonly selfClosing: boolean;
  readonly attrs: readonly Attr[];
  readonly end: number;
};

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function skipWhitespace(html: string, from: number): number {
  let i = from;
  while (isWhitespace(at(html, i))) {
    i += 1;
  }
  return i;
}

/** Имя атрибута кончается пробелом, `=`, `/` или `>`. */
function isAttrNameEnd(ch: string): boolean {
  return ch === '' || isWhitespace(ch) || ch === '=' || ch === '/' || ch === '>';
}

/**
 * Разобрать тег начиная с `<`. `null` — если после `<` не имя тега: такой `<`
 * обычный текст («a < b»). Незакрытый тег дочитывается до конца строки:
 * дописывать `>` мы не пытаемся, но и в текст его не отдаём.
 */
function readTag(html: string, start: number): Tag | null {
  let i = start + 1;
  const closing = at(html, i) === '/';
  if (closing) {
    i += 1;
  }
  const name = /^[a-z][a-z0-9:-]*/i.exec(html.slice(i))?.[0];
  if (name === undefined) {
    return null;
  }
  i += name.length;

  const attrs: Attr[] = [];
  let selfClosing = false;
  while (i < html.length) {
    i = skipWhitespace(html, i);
    const ch = at(html, i);
    if (ch === '') {
      break;
    }
    if (ch === '>') {
      i += 1;
      break;
    }
    if (ch === '/') {
      if (at(html, i + 1) === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      i += 1;
      continue;
    }

    const nameStart = i;
    while (!isAttrNameEnd(at(html, i))) {
      i += 1;
    }
    const attrName = html.slice(nameStart, i).toLowerCase();
    let value: string | null = null;
    // Пробел вокруг `=` (`href = "/x"`) человек иногда пишет: разбираем как
    // присваивание — значение всё равно проверяется и экранируется.
    const eq = skipWhitespace(html, i);
    if (at(html, eq) === '=') {
      i = skipWhitespace(html, eq + 1);
      const quote = at(html, i);
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1);
        value = close === -1 ? html.slice(i + 1) : html.slice(i + 1, close);
        i = close === -1 ? html.length : close + 1;
      } else {
        const valueStart = i;
        while (i < html.length && !isWhitespace(at(html, i)) && at(html, i) !== '>') {
          i += 1;
        }
        value = html.slice(valueStart, i);
      }
    }
    if (attrName !== '') {
      attrs.push({ name: attrName, value });
    }
  }

  return { name: name.toLowerCase(), closing, selfClosing, attrs, end: i };
}

/**
 * Где кончается опасный контейнер: за первым `</имя>` этого тега.
 * Закрывющего тега нет — вырезаем до конца документа (небезопасное содержимое
 * наружу не уходит ни при каком раскладе).
 */
function skipContainer(html: string, from: number, name: string): number {
  const close = `</${name}`.toLowerCase();
  const hit = html.toLowerCase().indexOf(close, from);
  if (hit === -1) {
    return html.length;
  }
  const after = at(html, hit + close.length);
  if (after !== '' && after !== '>' && !isWhitespace(after)) {
    return html.length;
  }
  const gt = html.indexOf('>', hit);
  return gt === -1 ? html.length : gt + 1;
}

/** Отрендерить разрешённые атрибуты тега с экранированными значениями. */
function renderAttributes(tag: string, attrs: readonly Attr[]): string {
  const parts: string[] = [];
  for (const attr of attrs) {
    if (!isAllowedAttr(tag, attr.name)) {
      continue;
    }
    if (attr.value === null) {
      parts.push(attr.name);
      continue;
    }
    if (URL_ATTRS.has(attr.name) && !isSafeUrl(attr.value, tag === 'a')) {
      continue;
    }
    parts.push(`${attr.name}="${escapeAttributeValue(attr.value)}"`);
  }
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`;
}

/**
 * Почистить HTML, оставив только разрешённую разметку.
 *
 * Функция чистая и линейная по длине входа (шаблон pSEO ограничен 200k).
 * Открытые теги дописываются закрытыми в конце, чтобы вывод был вложенным:
 * «хвост» из `<table>` не должен тянуть за собой весь остальной текст.
 */
export function sanitizeHtml(html: string): string {
  const out: string[] = [];
  const stack: string[] = [];
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out.push(escapeHtmlText(html.slice(i)));
      break;
    }
    if (lt > i) {
      out.push(escapeHtmlText(html.slice(i, lt)));
    }

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt);
      i = gt === -1 ? html.length : gt + 1;
      continue;
    }

    const tag = readTag(html, lt);
    if (tag === null) {
      out.push('&lt;');
      i = lt + 1;
      continue;
    }
    i = tag.end;

    if (DROP_WITH_CONTENT.has(tag.name)) {
      const isVoid = DROP_VOID_TAGS.has(tag.name) || tag.selfClosing || tag.closing;
      if (!isVoid) {
        i = skipContainer(html, tag.end, tag.name);
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag.name)) {
      continue;
    }

    if (tag.closing) {
      const openIndex = stack.lastIndexOf(tag.name);
      if (openIndex === -1) {
        continue;
      }
      while (stack.length > openIndex) {
        const open = stack.pop();
        if (open !== undefined) {
          out.push(`</${open}>`);
        }
      }
      continue;
    }

    out.push(`<${tag.name}${renderAttributes(tag.name, tag.attrs)}>`);
    if (!VOID_TAGS.has(tag.name)) {
      stack.push(tag.name);
    }
  }

  while (stack.length > 0) {
    const open = stack.pop();
    if (open !== undefined) {
      out.push(`</${open}>`);
    }
  }
  return out.join('');
}
