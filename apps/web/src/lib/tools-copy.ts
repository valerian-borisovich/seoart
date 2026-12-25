/**
 * Тексты раздела /tools — отдельно от основного i18n, потому что /tools
 * добавляется параллельно с /blog и /news и не должен конфликтовать с
 * правками словаря в `i18n/ru.ts`/`en.ts`.
 *
 * Структура: slug → { title, description, short, fields }.
 * `fields` — описание полей формы для инструмента (если инструмент с формой).
 */

import type { PublicUrlRejection } from './public-url';
import type { KeywordLevel, KeywordReason } from './tools/keyword';
import type { RobotsIssue } from './tools/robots';

export type ToolSlug =
  | 'faq-schema-generator'
  | 'qa-schema-generator'
  | 'article-schema-generator'
  | 'canonical-checker'
  | 'robots-txt-generator'
  | 'meta-description-generator'
  | 'seo-title-generator'
  | 'sitemap-url-extractor'
  | 'broken-link-checker'
  | 'keyword-difficulty-checker';

/** Коды ошибок запуска, которые ToolClient показывает в красном блоке. */
export type ToolErrorCode =
  | 'empty_keyword'
  | 'no_urls_found'
  | 'empty'
  | 'too_many'
  | 'invalid_url'
  | 'invalid_pairs'
  | 'expected_single_pair'
  | 'empty_title'
  | 'title_too_long'
  | 'bad_date'
  | 'http_status'
  | 'unauthorized'
  | 'unknown_error';

/** Замечание canonical-checker: один из кодов `checkCanonical().issues`. */
export type CanonicalIssueCode = 'missing' | 'multiple' | 'relative_href';

/** Замечание валидатора robots.txt: `RobotsIssue.code`. */
export type RobotsIssueCode = RobotsIssue['code'];

/** Причина отказа URL из `checkPublicHttpUrl`. */
export type UrlRejectionCode = PublicUrlRejection['reason'];

export interface ToolFieldCopy {
  readonly label: string;
  readonly placeholder: string;
}

export interface ToolCopy {
  /** Заголовок карточки на /tools. */
  readonly title: string;
  /** Короткое описание для карточки (1–2 строки). */
  readonly short: string;
  /** Описание на странице инструмента (длиннее). */
  readonly description: string;
  /** Заголовок формы. */
  readonly formTitle: string;
  readonly fields: ToolFieldCopy[];
  readonly runLabel: string;
  readonly resultLabel: string;
  readonly disclaimer?: string;
}

/**
 * Подписи вывода инструментов: то, что ToolClient рисует вокруг данных.
 * `{count}`, `{codes}`, `{score}`, `{level}`, `{detail}`, `{status}`, `{slug}` —
 * плейсхолдеры, их подставляет ToolClient (данные переводить нельзя).
 */
export interface ToolResultCopy {
  /** canonical-checker: сколько тегов найдено. Шаблон: `{count}`. */
  readonly canonicalFound: string;
  /** canonical-checker: вердикт, когда тег один и абсолютный. */
  readonly canonicalStatusOk: string;
  /** canonical-checker: заголовок списка замечаний. */
  readonly issues: string;
  /** robots-txt-generator: замечаний нет. */
  readonly validationOk: string;
  /** robots-txt-generator: замечания. Шаблон: `{codes}` — через запятую. */
  readonly validationIssues: string;
  /** sitemap-url-extractor: шапка списка. Шаблон: `{count}`. */
  readonly foundUrls: string;
  /** keyword-difficulty-checker: балл. Шаблоны: `{score}`, `{level}`. */
  readonly score: string;
  /** keyword-difficulty-checker: подпись уровня сложности. */
  readonly level: Record<KeywordLevel, string>;
  /** keyword-difficulty-checker: заголовок списка причин. */
  readonly reasons: string;
  /** keyword-difficulty-checker: сноска про природу оценки. */
  readonly keywordNote: string;
  /** broken-link-checker: префикс сетевого сбоя в строке результата. */
  readonly linkError: string;
  /** broken-link-checker: код ошибки сети в строке результата. */
  readonly network: string;
  /** broken-link-checker: таймаут в строке результата. */
  readonly timeout: string;
  /** broken-link-checker: заблокированный адрес в строке результата. */
  readonly blocked: string;
  /** Инструмент с таким slug не найден. Шаблон: `{slug}`. */
  readonly unknownTool: string;
}

/** Сообщения об ошибках по кодам: код → человекочитаемый текст. */
export interface ToolErrorsCopy {
  /** Ошибки запуска инструмента — коды, которые возвращает `run`. */
  readonly run: Record<ToolErrorCode, string>;
  /** Замечания canonical-checker по кодам `checkCanonical().issues`. */
  readonly canonical: Record<CanonicalIssueCode, string>;
  /** Замечания валидатора robots.txt по кодам `RobotsIssue.code`. */
  readonly robots: Record<RobotsIssueCode, string>;
  /** Причины difficulty по кодам `KeywordReason`. */
  readonly keyword: Record<KeywordReason, string>;
  /** Отказы `checkPublicHttpUrl` по кодам `reason`. */
  readonly url: Record<UrlRejectionCode, string>;
}

/** Локализованный вывод ToolClient: подписи результата + тексты по кодам. */
export interface ToolOutputCopy {
  readonly result: ToolResultCopy;
  readonly errors: ToolErrorsCopy;
}

export interface ToolsCopy {
  readonly heading: string;
  readonly subheading: string;
  readonly tools: Record<ToolSlug, ToolCopy>;
  readonly output: ToolOutputCopy;
}

export type Locale = 'en' | 'ru';

export const toolsCopy: Record<Locale, ToolsCopy> = {
  en: {
    heading: 'Free SEO Tools',
    subheading: 'Ten practical tools for daily SEO work. No signup, no tracking.',
    tools: {
      'faq-schema-generator': {
        title: 'FAQ Schema Generator',
        short: 'Turn questions and answers into FAQPage JSON-LD for search snippets.',
        description:
          'Paste your Q&A pairs (one per block, separated by a blank line). We generate valid FAQPage JSON-LD that you can drop into your page to earn rich results.',
        formTitle: 'Questions and answers',
        fields: [
          { label: 'Q&A pairs', placeholder: 'What is X?\nX is…' },
        ],
        runLabel: 'Generate JSON-LD',
        resultLabel: 'JSON-LD',
      },
      'qa-schema-generator': {
        title: 'Q&A Schema Generator',
        short: 'One question, one answer — clean Q&A JSON-LD.',
        description:
          'For a single Q&A pair (e.g. a Knowledge Panel entry). Strictly one block: question on the first line, answer below.',
        formTitle: 'Question and answer',
        fields: [{ label: 'Pair', placeholder: 'Question?\nAnswer…' }],
        runLabel: 'Generate JSON-LD',
        resultLabel: 'JSON-LD',
      },
      'article-schema-generator': {
        title: 'Article Schema Generator',
        short: 'Article JSON-LD with author, publisher, date and image.',
        description:
          'Fill the fields you have — the rest is optional. Output is Article JSON-LD ready to paste.',
        formTitle: 'Article metadata',
        fields: [
          { label: 'Title *', placeholder: 'Article headline' },
          { label: 'Description', placeholder: 'Short summary' },
          { label: 'Author', placeholder: 'Jane Doe' },
          { label: 'Publisher', placeholder: 'Acme Inc.' },
          { label: 'Date published', placeholder: '2026-01-15' },
          { label: 'Image URL', placeholder: 'https://…/cover.jpg' },
          { label: 'Canonical URL', placeholder: 'https://…/article' },
        ],
        runLabel: 'Generate JSON-LD',
        resultLabel: 'JSON-LD',
      },
      'canonical-checker': {
        title: 'Canonical URL Checker',
        short: 'Paste HTML — we check the canonical tag: present, single, absolute.',
        description:
          'Duplicated or relative canonicals confuse search engines. Paste your page HTML and we report what we find and what to fix.',
        formTitle: 'Page HTML',
        fields: [{ label: 'HTML', placeholder: '<html>…<link rel="canonical" …>…</html>' }],
        runLabel: 'Check canonical',
        resultLabel: 'Report',
      },
      'robots-txt-generator': {
        title: 'Robots.txt Generator',
        short: 'Build a valid robots.txt and validate an existing one.',
        description:
          'Two modes: generate from fields (user-agents, disallow path, sitemap) or paste an existing file and get a list of issues.',
        formTitle: 'Generate',
        fields: [
          { label: 'User-agents (one per line)', placeholder: '*\nGPTBot' },
          { label: 'Disallow path', placeholder: '/admin/' },
          { label: 'Sitemap URL', placeholder: 'https://…/sitemap.xml' },
        ],
        runLabel: 'Generate robots.txt',
        resultLabel: 'robots.txt',
      },
      'meta-description-generator': {
        title: 'AI Meta Description Generator',
        short: 'Three meta description variants within 160 characters.',
        description:
          'Honest note: “AI” here means a template over your keywords and benefit — no external LLM call. You pick the best variant.',
        formTitle: 'Keywords',
        fields: [
          { label: 'Keyword *', placeholder: 'ergonomic chair' },
          { label: 'Benefit', placeholder: 'back pain relief' },
        ],
        runLabel: 'Generate',
        resultLabel: 'Suggestions',
        disclaimer: 'Heuristic over your words, not an LLM.',
      },
      'seo-title-generator': {
        title: 'SEO Title Generator',
        short: 'Three title variants within 60 characters.',
        description:
          'Same honest approach: template over keyword and brand. Pick the one that fits your SERP.',
        formTitle: 'Keywords',
        fields: [
          { label: 'Keyword *', placeholder: 'ergonomic chair' },
          { label: 'Brand', placeholder: 'SEOArt' },
        ],
        runLabel: 'Generate',
        resultLabel: 'Suggestions',
        disclaimer: 'Heuristic over your words, not an LLM.',
      },
      'sitemap-url-extractor': {
        title: 'Sitemap URL Extractor',
        short: 'Paste sitemap.xml — get the URL list.',
        description: 'Extracts every <loc> from your sitemap.xml, in order, no duplicates.',
        formTitle: 'Sitemap XML',
        fields: [{ label: 'sitemap.xml', placeholder: '<?xml …><urlset>…' }],
        runLabel: 'Extract URLs',
        resultLabel: 'URLs',
      },
      'broken-link-checker': {
        title: 'Broken Link Checker',
        short: 'Up to 20 URLs, server-side HEAD with 5s timeout.',
        description:
          'We check each URL from our server (HEAD, falling back to GET). Private IPs, localhost and non-http schemes are rejected.',
        formTitle: 'URLs (one per line, max 20)',
        fields: [{ label: 'URLs', placeholder: 'https://example.com\nhttps://…' }],
        runLabel: 'Check links',
        resultLabel: 'Results',
      },
      'keyword-difficulty-checker': {
        title: 'Keyword Difficulty Checker',
        short: 'Honest heuristic: length, digits, intent words. 0–100 score.',
        description:
          'We do not have backlink or SERP data — this is a keyword-level heuristic only. Real difficulty needs Ahrefs/Semrush-class data.',
        formTitle: 'Keyword',
        fields: [{ label: 'Keyword *', placeholder: 'buy ergonomic chair' }],
        runLabel: 'Estimate',
        resultLabel: 'Score',
        disclaimer: 'Heuristic on the word itself, not on SERP data.',
      },
    },
    output: {
      result: {
        canonicalFound: 'Canonical tags found: {count}',
        canonicalStatusOk: 'Status: OK — one absolute canonical.',
        issues: 'Issues:',
        validationOk: 'Validation issues: none',
        validationIssues: 'Validation issues: {codes}',
        foundUrls: 'Found {count} URL(s):',
        score: 'Score: {score}/100 ({level})',
        level: { low: 'low', medium: 'medium', high: 'high' },
        reasons: 'Reasons:',
        keywordNote: 'Note: heuristic on the word itself, not on SERP/backlink data.',
        linkError: 'error',
        network: 'network',
        timeout: 'timeout',
        blocked: 'blocked address',
        unknownTool: 'Unknown tool: {slug}',
      },
      errors: {
        run: {
          empty_keyword: 'Enter a keyword first.',
          no_urls_found: 'No <loc> URLs found in the sitemap.',
          empty: 'Enter at least one URL.',
          too_many: 'Too many URLs: 20 per request at most.',
          invalid_url: 'Invalid URL: {detail}',
          invalid_pairs: 'Each block needs a question line and an answer line, separated by a blank line.',
          expected_single_pair: 'Exactly one question/answer pair is expected.',
          empty_title: 'Title is required.',
          title_too_long: 'Title is too long.',
          bad_date: 'Date must look like 2026-01-15.',
          http_status: 'Server responded with HTTP {status}.',
          unauthorized: 'Sign in to check links.',
          unknown_error: 'Something went wrong. Please try again.',
        },
        canonical: {
          missing: 'no canonical tag',
          multiple: 'more than one canonical tag',
          relative_href: 'href is relative, not absolute',
        },
        robots: {
          unknown_directive: 'unknown directive',
          missing_value: 'directive without a value',
          bad_sitemap: 'sitemap is not a valid http(s) URL',
          empty: 'file is empty',
          blocks_everything: 'the whole site is disallowed',
        },
        keyword: {
          empty: 'empty keyword',
          short: 'short keyword → broader, more competitive',
          digits: 'contains digits → more specific',
          commercial: 'commercial intent words',
          informational: 'informational intent words',
        },
        url: {
          empty: 'empty',
          too_long: 'too long',
          malformed: 'cannot be parsed',
          unsupported_scheme: 'only http(s) allowed',
          credentials: 'login and password in URL are not allowed',
          missing_host: 'host is missing',
          private_address: 'private or local address',
        },
      },
    },
  },
  ru: {
    heading: 'Бесплатные SEO-инструменты',
    subheading: 'Десять практичных инструментов для ежедневной SEO-работы. Без регистрации.',
    tools: {
      'faq-schema-generator': {
        title: 'FAQ Schema Generator',
        short: 'Вопросы и ответы в JSON-LD FAQPage для сниппетов.',
        description:
          'Вставьте пары «вопрос/ответ» (каждая пара в своём блоке, разделённом пустой строкой). Получите валидный JSON-LD FAQPage.',
        formTitle: 'Вопросы и ответы',
        fields: [{ label: 'Пары «вопрос/ответ»', placeholder: 'Что такое X?\nX — это…' }],
        runLabel: 'Сгенерировать JSON-LD',
        resultLabel: 'JSON-LD',
      },
      'qa-schema-generator': {
        title: 'Q&A Schema Generator',
        short: 'Один вопрос, один ответ — чистый JSON-LD Q&A.',
        description:
          'Для одной пары (например, для Knowledge Panel). Строго один блок: вопрос первой строкой, ответ ниже.',
        formTitle: 'Вопрос и ответ',
        fields: [{ label: 'Пара', placeholder: 'Вопрос?\nОтвет…' }],
        runLabel: 'Сгенерировать JSON-LD',
        resultLabel: 'JSON-LD',
      },
      'article-schema-generator': {
        title: 'Article Schema Generator',
        short: 'JSON-LD Article с автором, издателем, датой и картинкой.',
        description: 'Заполните то, что есть — остальное опционально. Готовый Article JSON-LD можно сразу вставить.',
        formTitle: 'Метаданные статьи',
        fields: [
          { label: 'Заголовок *', placeholder: 'Заголовок статьи' },
          { label: 'Описание', placeholder: 'Короткое резюме' },
          { label: 'Автор', placeholder: 'Иван Иванов' },
          { label: 'Издатель', placeholder: 'ООО «Рога»' },
          { label: 'Дата публикации', placeholder: '2026-01-15' },
          { label: 'URL картинки', placeholder: 'https://…/cover.jpg' },
          { label: 'Канонический URL', placeholder: 'https://…/article' },
        ],
        runLabel: 'Сгенерировать JSON-LD',
        resultLabel: 'JSON-LD',
      },
      'canonical-checker': {
        title: 'Canonical URL Checker',
        short: 'Вставьте HTML — проверим canonical: есть ли, один, абсолютный.',
        description:
          'Дубли и относительные canonical сбивают поисковиков. Вставьте HTML страницы — получим отчёт: что найдено и что исправить.',
        formTitle: 'HTML страницы',
        fields: [{ label: 'HTML', placeholder: '<html>…<link rel="canonical" …>…</html>' }],
        runLabel: 'Проверить canonical',
        resultLabel: 'Отчёт',
      },
      'robots-txt-generator': {
        title: 'Robots.txt Generator',
        short: 'Создаём валидный robots.txt и проверяем существующий.',
        description:
          'Два режима: сгенерировать из полей (user-agents, disallow, sitemap) или вставить готовый файл и получить список проблем.',
        formTitle: 'Генерация',
        fields: [
          { label: 'User-agents (по строке)', placeholder: '*\nGPTBot' },
          { label: 'Путь Disallow', placeholder: '/admin/' },
          { label: 'URL sitemap', placeholder: 'https://…/sitemap.xml' },
        ],
        runLabel: 'Сгенерировать robots.txt',
        resultLabel: 'robots.txt',
      },
      'meta-description-generator': {
        title: 'AI Meta Description Generator',
        short: 'Три варианта meta description в пределах 160 символов.',
        description:
          'Честно: «AI» здесь — шаблон по вашим ключу и бенефиту, без внешнего LLM-вызова. Выбирайте лучший вариант.',
        formTitle: 'Ключевое слово',
        fields: [
          { label: 'Ключ *', placeholder: 'эргономичный стул' },
          { label: 'Бенефит', placeholder: 'облегчение боли в спине' },
        ],
        runLabel: 'Сгенерировать',
        resultLabel: 'Варианты',
        disclaimer: 'Эвристика по вашим словам, не LLM.',
      },
      'seo-title-generator': {
        title: 'SEO Title Generator',
        short: 'Три варианта title в пределах 60 символов.',
        description: 'Тот же честный подход: шаблон по ключу и бренду. Выберите тот, что впишется в выдачу.',
        formTitle: 'Ключевое слово',
        fields: [
          { label: 'Ключ *', placeholder: 'эргономичный стул' },
          { label: 'Бренд', placeholder: 'SEOArt' },
        ],
        runLabel: 'Сгенерировать',
        resultLabel: 'Варианты',
        disclaimer: 'Эвристика по вашим словам, не LLM.',
      },
      'sitemap-url-extractor': {
        title: 'Sitemap URL Extractor',
        short: 'Вставьте sitemap.xml — получите список URL.',
        description: 'Достаём все <loc> из вашего sitemap.xml, по порядку, без дублей.',
        formTitle: 'Sitemap XML',
        fields: [{ label: 'sitemap.xml', placeholder: '<?xml …><urlset>…' }],
        runLabel: 'Извлечь URL',
        resultLabel: 'URL',
      },
      'broken-link-checker': {
        title: 'Broken Link Checker',
        short: 'До 20 URL, server-side HEAD с таймаутом 5 секунд.',
        description:
          'Проверяем каждый URL с нашего сервера (HEAD, fallback на GET). Приватные IP, localhost и не-http схемы отклоняются.',
        formTitle: 'URL (по строке, максимум 20)',
        fields: [{ label: 'URL', placeholder: 'https://example.com\nhttps://…' }],
        runLabel: 'Проверить ссылки',
        resultLabel: 'Результаты',
      },
      'keyword-difficulty-checker': {
        title: 'Keyword Difficulty Checker',
        short: 'Честная эвристика: длина, цифры, слова намерения. Оценка 0–100.',
        description:
          'У нас нет данных бэлинков и выдачи — это эвристика только по самому слову. Реальный difficulty требует данных класса Ahrefs/Semrush.',
        formTitle: 'Ключевое слово',
        fields: [{ label: 'Ключ *', placeholder: 'купить эргономичный стул' }],
        runLabel: 'Оценить',
        resultLabel: 'Оценка',
        disclaimer: 'Эвристика по слову, не по данным выдачи.',
      },
    },
    output: {
      result: {
        canonicalFound: 'Найдено canonical-тегов: {count}',
        canonicalStatusOk: 'Статус: OK — один абсолютный canonical.',
        issues: 'Проблемы:',
        validationOk: 'Проблем валидации нет',
        validationIssues: 'Проблемы валидации: {codes}',
        foundUrls: 'Найдено URL: {count}',
        score: 'Оценка: {score}/100 ({level})',
        level: { low: 'низкая', medium: 'средняя', high: 'высокая' },
        reasons: 'Причины:',
        keywordNote: 'Примечание: эвристика по самому слову, не по данным выдачи и бэлинков.',
        linkError: 'ошибка',
        network: 'сеть',
        timeout: 'таймаут',
        blocked: 'заблокированный адрес',
        unknownTool: 'Инструмент не найден: {slug}',
      },
      errors: {
        run: {
          empty_keyword: 'Сначала введите ключевое слово.',
          no_urls_found: 'В sitemap не найдено ни одного <loc> URL.',
          empty: 'Введите хотя бы один URL.',
          too_many: 'Слишком много URL: максимум 20 за запрос.',
          invalid_url: 'Некорректный URL: {detail}',
          invalid_pairs: 'Нужен блок «вопрос», затем «ответ»; блоки разделяют пустой строкой.',
          expected_single_pair: 'Нужна ровно одна пара «вопрос/ответ».',
          empty_title: 'Заголовок обязателен.',
          title_too_long: 'Заголовок слишком длинный.',
          bad_date: 'Дату нужно в формате 2026-01-15.',
          http_status: 'Сервер ответил ошибкой HTTP {status}.',
          unauthorized: 'Войдите, чтобы проверить ссылки.',
          unknown_error: 'Что-то пошло не так. Попробуйте ещё раз.',
        },
        canonical: {
          missing: 'canonical-тег отсутствует',
          multiple: 'больше одного canonical-тега',
          relative_href: 'href относительный, а не абсолютный',
        },
        robots: {
          unknown_directive: 'неизвестная директива',
          missing_value: 'директива без значения',
          bad_sitemap: 'sitemap — не валидный http(s) URL',
          empty: 'файл пуст',
          blocks_everything: 'закрыт весь сайт',
        },
        keyword: {
          empty: 'пустое ключевое слово',
          short: 'короткий запрос — шире охват, выше конкуренция',
          digits: 'есть цифры — запрос конкретнее',
          commercial: 'слова коммерческого намерения (купить, цена)',
          informational: 'слова информационного намерения (что, как, обзор)',
        },
        url: {
          empty: 'пустая строка',
          too_long: 'слишком длинный',
          malformed: 'не разбирается как URL',
          unsupported_scheme: 'разрешены только http(s)',
          credentials: 'логин и пароль в URL запрещены',
          missing_host: 'не указан хост',
          private_address: 'приватный или локальный адрес',
        },
      },
    },
  },
};

export const TOOL_SLUGS: readonly ToolSlug[] = [
  'faq-schema-generator',
  'qa-schema-generator',
  'article-schema-generator',
  'canonical-checker',
  'robots-txt-generator',
  'meta-description-generator',
  'seo-title-generator',
  'sitemap-url-extractor',
  'broken-link-checker',
  'keyword-difficulty-checker',
];
