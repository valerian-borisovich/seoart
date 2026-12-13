/**
 * Английский словарь — источник истины для типа `Dictionary`.
 *
 * Структура выведена отсюда (`type Dictionary = typeof en`), поэтому любой
 * пропущенный или лишний ключ в `ru.ts` ловит TypeScript: ключи обязаны
 * совпасть, иначе файл не соберётся.
 *
 * Строки интерфейса живут только в `en.ts` и `ru.ts`. В JSX и на страницах
 * своих строк не пишем: страницы берут текст из словаря.
 *
 * Названия тарифов и лимиты — стартовая гипотеза из docs/design/mvp-design.md
 * (раздел 9 «Кредиты, тарифы, оплата»), меняются без релиза.
 */
import type { AppErrorCode } from '@seoart/shared';

export const en = {
  meta: {
    title: 'SEOArt — the AI agent that runs your SEO blog',
    description:
      'Point the agent at your site: it crawls the pages, builds a content plan and writes SEO articles you publish through the API.',
  },

  product: {
    name: 'SEOArt',
  },

  nav: {
    /** Ссылка «перейти к содержимому» для клавиатуры: видна только в фокусе. */
    skipToContent: 'Skip to content',
    home: 'Home',
    dashboard: 'Dashboard',
    pricing: 'Pricing',
    blog: 'Blog',
    news: 'News',
    faq: 'FAQ',
    login: 'Log in',
    register: 'Create account',
    logout: 'Log out',
    /** Подпись группы переключателя языка для скринридеров. */
    localeLabel: 'Language',
    /** Кнопки переключателя: код языка одинаков в обоих словарях. */
    localeNames: {
      en: 'EN',
      ru: 'RU',
    },
  },

  home: {
    heading: 'Your SEO blog runs itself',
    subheading:
      'Give the agent one URL. It studies your site, decides which topics deserve an article and writes them — you take the finished text through the API.',
    /** Кнопка «в кабинет» для авторизованного: вместо Login/Register. */
    openDashboard: 'Open dashboard',
    /**
     * Строка спецификации под главной кнопкой hero: три пары «число + подпись».
     * Значения — проверяемые свойства продукта: один URL в форме добавления
     * сайта, восемь шагов `PIPELINE_STEPS`, один кредит за готовую статью.
     */
    specs: {
      items: [
        { value: '1', label: 'URL' },
        { value: '8', label: 'steps' },
        { value: '1', label: 'credit' },
      ],
    },
    howItWorksHeading: 'How it works',
    steps: [
      {
        title: '1. Crawl the site',
        text: 'The agent walks through your pages, learns what you offer, which words you use and where the gaps are.',
      },
      {
        title: '2. Content plan',
        text: 'Ideas and keywords become an ordered plan: which article answers which question, and in what order to publish it.',
      },
      {
        title: '3. Articles through the API',
        text: 'Finished articles come back with a slug, headings, tables and internal links. Pull them over REST and publish where you like.',
      },
    ],

    /**
     * Полоса «в цифрах». Первые три значения — свойства продукта, которые
     * можно проверить по коду: один URL в форме добавления сайта, восемь шагов
     * `PIPELINE_STEPS` (packages/agents/src/pipeline/types.ts) и один кредит за
     * генерацию с возвратом при провале. Выдуманного «+38 % трафика» тут нет.
     */
    stats: {
      heading: 'What you actually sign up for',
      items: [
        {
          value: '1',
          label: 'URL instead of a brief: the agent reads the site itself',
        },
        {
          value: '8',
          label: 'steps per article — crawl, research, outline, write, fact-check, links, cover, meta',
        },
        {
          value: '1',
          label: 'credit per finished article, returned if the run fails',
        },
      ],
      /**
       * Подпись четвёртого числа, которое подставляет страница: реальное
       * количество готовых статей в нашей базе (тот же запрос, что у `/blog`).
       */
      articlesLabel: 'finished articles from our own agent that you can read here right now',
    },

    features: {
      heading: 'What the agent does on every run',
      subheading:
        'One generation is eight deliberate steps, not one prompt. Each one leaves an artifact you can look at in the dashboard.',
      items: [
        {
          title: 'Research before writing',
          text: 'The crawl reads your real pages and research adds the questions people actually search for. Topics come out of that mix, not out of a keyword spreadsheet you paste in.',
        },
        {
          title: 'An ordered plan',
          text: 'Every idea carries the question it answers and a place in the queue, so the next article builds on the ones published before it instead of repeating them.',
        },
        {
          title: 'A fact-check pass',
          text: 'After the draft, a separate pass replaces claims it cannot support and keeps only citations whose address the agent really fetched. What survives becomes a Sources block at the end.',
        },
        {
          title: 'Internal links',
          text: 'A dedicated step inserts links to pages the crawler found on your site, skips the article itself and caps how many go into one text.',
        },
        {
          title: 'Ready-to-render text',
          text: 'You get markdown and HTML with headings, tables and lists, plus meta title and description and a reading time. A cover image is generated when image generation is enabled.',
        },
        {
          title: 'Delivery over API',
          text: 'Create a key in Settings, call the articles endpoint, take the JSON. Keys are shown once, remember when they were last used and can be revoked.',
        },
      ],
    },

    /**
     * Куда контент доезжает. Честно: работает сегодня только pull API,
     * адаптеры CMS — дорожная карта (этап P3 плана parity), поэтому у блока
     * есть сноска.
     */
    integrations: {
      heading: 'Where the articles land',
      subheading:
        'The pipeline always hands the text over the same way; publishing into a specific system is an adapter on top of it.',
      items: [
        {
          title: 'Any site — REST API',
          text: 'Works today. GET the list or one article by slug with an API key, then publish where you like.',
        },
        { title: 'WordPress', text: 'Planned adapter: push the article with its slug, meta fields and cover.' },
        { title: 'Ghost', text: 'Planned adapter: publish straight into a Ghost collection.' },
        { title: 'Webflow', text: 'Planned adapter: write into your CMS collection items.' },
        { title: 'Shopify', text: 'Planned adapter: blog articles for a Shopify store.' },
        { title: 'Notion', text: 'Planned adapter: pages and databases as a draft destination.' },
        { title: 'HubSpot', text: 'Planned adapter: blog posts in the HubSpot CMS.' },
        { title: 'Framer', text: 'Planned adapter: published Framer blog pages.' },
        { title: 'Wix', text: 'Planned adapter: blog posts through the Wix content API.' },
      ],
      note: 'Until an adapter for your CMS is live, the API payload already carries everything an editor needs: slug, title, meta title and description, HTML, markdown and publication date.',
    },

    languages: {
      heading: 'Languages',
      text: 'You choose the content language when you add a site, and the whole pipeline writes in it. The interface switches with one click in the header and remembers the choice.',
      items: [
        {
          title: 'English',
          text: 'Headings, tables, sources and meta description in English.',
        },
        {
          title: 'Russian',
          text: 'The same pipeline in Russian, including the dates and reading-time labels on this site.',
        },
      ],
      note: 'More content languages are on the roadmap. We would rather ship two properly than fifty badly, so we only promise the ones that work today.',
    },

    examples: {
      heading: 'Articles our own agent wrote',
      subheading:
        'This blog runs on the same pipeline we sell: a topic from the plan, a draft, a fact-check, internal links and sources. Nothing here was typed by hand as a demo.',
      cta: 'Read the blog',
      newsCta: 'See the freshest',
      empty: 'The agent has not published anything yet — finished articles will appear in this section as soon as they are ready.',
    },

    faqTeaser: {
      heading: 'The questions we get asked',
      text: 'How much the agent does alone, what you approve before it goes live, how credits are spent, which languages it writes in — and what we have not built yet.',
      topics: ['Autonomy and control', 'Credits and account', 'Publishing, API and CMS'],
      cta: 'Open the FAQ',
    },

    finalCta: {
      heading: 'Start with one article',
      text: 'One URL, one credit, no card: the trial goes through the same pipeline as a paid run, from crawl to the API response.',
      /** У авторизованного первая кнопка ведёт в кабинет — подпись берётся из `openDashboard`. */
      primary: 'Create account',
      secondary: 'Read the examples',
    },
  },

  faq: {
    heading: 'FAQ',
    subheading:
      'Straight answers about how autonomous the agent is, what stays under your control, how credits work and what we have not built yet.',
    groups: [
      {
        title: 'Autonomy and control',
        items: [
          {
            q: 'How much does the agent do without me?',
            a: 'It crawls the site, keeps the content plan, writes the article and runs its own checks. What it does not decide is whether the text goes live: a project runs either in review mode, where you approve each article in the dashboard, or in autopilot, where a finished article is published on the schedule you set. New projects start in review mode.',
          },
          {
            q: 'Can an article reach my site without my approval?',
            a: 'In review mode, no. The public API returns only articles marked ready or published, so drafts, articles waiting for review and failed runs are simply invisible to your integration. Approval is a button in the dashboard.',
          },
          {
            q: 'What happens when a generation fails?',
            a: 'The worker retries the run, and when the last attempt fails too the article is marked failed and the credit goes back to your balance. Every step is recorded with its cost, so you can see where the run stopped.',
          },
          {
            q: 'Can I edit the text or move the publication date?',
            a: 'You get markdown and HTML, so editing happens in your own CMS after you pull the article. A built-in editor with versions and date editing is on our roadmap; today the API gives you the text, the slug, the meta fields and the date as they are stored.',
          },
        ],
      },
      {
        title: 'Quality and facts',
        items: [
          {
            q: 'How do you keep articles factual?',
            a: 'A separate pass re-reads the draft against the sources the agent actually fetched: claims it cannot support are rewritten, and a citation is dropped if the address was not in that list. The remaining sources become a Sources block at the end of the article.',
          },
          {
            q: 'Will the text read like generic boilerplate?',
            a: 'The plan is built from your own pages, and the outline and writing steps run on a stronger model than the technical ones, so the text is anchored in what your site actually offers. We still recommend a human look before publishing: we promise a solid draft, not a ranking.',
          },
          {
            q: 'Does it work in a regulated niche?',
            a: 'The agent can write about any public site, but it does not know your compliance rules. For medical, financial and legal topics keep the project in review mode and let a specialist sign the text.',
          },
        ],
      },
      {
        title: 'Languages',
        items: [
          {
            q: 'Which languages does the agent write in?',
            a: 'English and Russian today, chosen per site when you add it; the whole pipeline, including meta fields and the Sources heading, writes in that language. More languages are planned, and we only advertise the ones that work.',
          },
          {
            q: 'Which language is the interface in?',
            a: 'Both the dashboard and this site come in English and Russian. The switch sits in the header, the choice is kept in a cookie for a year, and ?lang=en or ?lang=ru overrides it for a single request.',
          },
        ],
      },
      {
        title: 'Publishing, API and CMS',
        items: [
          {
            q: 'How do I take the articles?',
            a: 'Over REST. Create a key under Settings → API keys and call GET /api/v1/articles with it; one article is also available by its slug. The response carries the slug, title, meta title and description, HTML, markdown, reading time and publication date.',
          },
          {
            q: 'Do you publish straight into WordPress or Ghost?',
            a: 'Not yet. Delivery today is the pull API, and CMS adapters are added one by one. Until yours is live, take the article through the API and publish it there — the payload already has everything an editor needs.',
          },
          {
            q: 'How do internal links work?',
            a: 'The crawler keeps a list of your site pages, and a dedicated step inserts links to the relevant ones into the finished text. The article never links to itself, the number of links per article is capped, and if the crawl found too few pages the article is left without internal links.',
          },
          {
            q: 'Is there a webhook so I do not have to poll?',
            a: 'Not yet: outbound webhooks and their delivery log are the next thing we are building around the API. Today you poll the articles endpoint.',
          },
        ],
      },
      {
        title: 'Credits and account',
        items: [
          {
            q: 'How are credits spent?',
            a: 'Starting one generation spends one credit, whatever the length of the article or the number of steps it took. A failed generation returns it. Credits do not roll over between periods; the monthly numbers are on the pricing page.',
          },
          {
            q: 'Do I need a card to try it?',
            a: 'No. Registration gives you a trial article: the agent crawls your site, drafts the plan and writes one piece you can pull through the API.',
          },
          {
            q: 'What stays mine if I stop paying?',
            a: 'Everything you have already published on your site stays there and stays yours. What we keep and what we delete when an account closes is written out in the privacy policy and the terms.',
          },
        ],
      },
    ],
    backHome: 'Back to the home page',
  },

  /**
   * Тексты реферальной программы: витрина `/referral`, поле кода на `/register`
   * и раздел `/app/referral` в личном кабинете.
   *
   * Программа работает: код выдаётся при создании аккаунта, приглашение
   * считается по колонке `accounts.referred_by`, награда — константа
   * `REFERRAL_BONUS_CREDITS` из `@seoart/auth`. Числа в тексты не вписываем:
   * где сумма нужна, там стоит токен `{{bonus}}`, а его подставляет
   * `fillTemplate` в `lib/referral.ts`.
   */
  referral: {
    heading: 'Refer a friend',
    subheading:
      'Send a friend a link with your code. When they register through it, both balances grow.',
    notice:
      'The programme is live. Every account has its own eight-character code, a signup through your link credits both of you, and the list of everyone who came through it sits in your dashboard.',
    shareHeading: 'Your invite link',
    shareText:
      'Copy the link and send it anywhere — a message, a post, the footer of your own blog.',
    codeLabel: 'Referral code',
    codePlaceholder: 'your-code',
    codeHint:
      'Your personal code lives in the dashboard, under Referrals, and never changes. Here you can paste any code — including a friend’s — to build the signup link.',
    codeFormat: 'A real code is 8 characters: capital letters A–Z and digits.',
    linkLabel: 'Invite link',
    copyCta: 'Copy link',
    copiedText: 'Link copied.',
    copyInvalidText: 'Enter a code first — only then is there a link to copy.',
    copyFailedText:
      'The browser would not let us write to the clipboard. The link is selected: press Ctrl+C, or Cmd+C on macOS.',
    checkHeading: 'Got a code from a friend?',
    checkText:
      'Paste it here to check the format and open the signup form with the code already filled in.',
    checkLabel: 'Code from a friend',
    checkCta: 'Check code',
    checkOkText: 'The format is right. Sign up with it — the form tells you whether the code is ours.',
    checkBadText: 'This does not look like a referral code.',
    registerCta: 'Sign up with this code',
    howHeading: 'How it works',
    how: [
      {
        title: 'You send the link',
        text: 'Each account gets one code the day it is created. It belongs to nobody else, and the link carries nothing but that code.',
      },
      {
        title: 'Your friend signs up',
        text: 'They open the link and create an account: the code is attached to the new account in the very first request.',
      },
      {
        title: 'Both of you get credits',
        text: 'A code we recognise adds credits to your friend’s balance and the same amount to yours — in one database transaction, so one half never appears without the other.',
      },
    ],
    /** Витрина ведёт в ЛК: именно там лежит настоящий код аккаунта. */
    dashboardCta: 'Open your code in the dashboard',
    faqCta: 'Read the FAQ',
    backHome: 'Back to the home page',

    /**
     * Поле «код друга» на `/register`. Значение приходит из `?ref=`, и ни один
     * из ответов не запрещает регистрацию: опечатка в восьми символах не должна
     * стоить нам клиента.
     */
    register: {
      label: 'Friend’s code (optional)',
      hint: 'Filled in by itself when you arrive from an invite link.',
      appliedText:
        'Code {{code}} checks out: you and the friend who invited you each get {{bonus}} credits.',
      unknownText:
        'We have no account with code {{code}}, so nothing is credited. You can register anyway.',
      invalidText:
        'That is not one of our codes: eight characters, A–Z and digits. You can register anyway.',
    },

    /** `/app/referral` — раздел личного кабинета: свой код и приглашённые. */
    app: {
      heading: 'Referrals',
      lead: 'Your code, your invite link and everyone who registered through it. Each accepted invite is worth {{bonus}} credits for both sides.',
      codeHeading: 'Your code',
      linkHeading: 'Invite link',
      copyCodeCta: 'Copy code',
      copyLinkCta: 'Copy link',
      copiedText: 'Copied.',
      copyFailedText:
        'This browser would not give us the clipboard. The text is selected: press Ctrl+C, or Cmd+C on macOS.',
      balanceHeading: 'What it brought you',
      balanceLabel: 'Credits on the account',
      invitedLabel: 'Invited accounts',
      bonusLabel: 'Referral credits',
      listHeading: 'Who came through your link',
      listEmpty:
        'Nobody yet. Copy the link above and send it to someone who would rather not write a blog by hand.',
      columnEmail: 'Email',
      columnDate: 'Registered',
      footnote:
        'Every bonus is its own row in your credit journal, next to the trial credit — so «where did these credits come from» always has an answer.',
    },
  },

  pricing: {
    heading: 'Pricing',
    subheading:
      'Every plan starts with a free trial — one article, no card. A generation spends one credit; a failed run gives it back.',
    note: 'Prices and limits are a starting hypothesis and may change without a release.',
    articlesLabel: 'Articles',
    projectsLabel: 'Projects',
    plans: [
      {
        name: 'Free',
        price: '$0',
        period: '/ month',
        articles: '1 article',
        projects: '1 project',
        cta: 'Start free',
        tooltip: 'One article and one project — enough to test the pipeline end to end. No card required.',
        highlighted: false,
      },
      {
        name: 'Starter',
        price: '$49',
        period: '/ month',
        articles: '30 articles',
        projects: '1 project',
        cta: 'Choose Starter',
        tooltip: 'Thirty articles a month for a single site: a steady weekly content cadence with one project to manage.',
        highlighted: true,
      },
      {
        name: 'Growth',
        price: '$99',
        period: '/ month',
        articles: '100 articles',
        projects: '3 projects',
        cta: 'Choose Growth',
        tooltip: 'One hundred articles and three projects — for teams that run several sites or clients from one account.',
        highlighted: false,
      },
    ],
  },

  terms: {
    heading: 'Terms of service',
    lead: 'Plain-language draft. This page is a placeholder: the legal text is written before the first paying customer.',
    paragraphs: [
      'You sign up for an account, pick a plan and get a monthly credit balance. Starting an article generation spends one credit; a generation that fails returns it. Credits do not roll over between periods.',
      'You keep ownership of the content you publish and are responsible for what your site publishes. Automated generations are filtered, but the final call to publish is yours.',
      'We may change prices and limits with notice, and may suspend an account that abuses the service — mass sign-ups, scraping beyond the agreed limits, or content that breaks the law.',
    ],
  },

  privacy: {
    heading: 'Privacy policy',
    lead: 'Plain-language draft. This page is a placeholder: the legal text is written before the first paying customer.',
    paragraphs: [
      'We store what the service needs to run: your email, the sites you add, the content plans and articles they generate, and billing records from our payment provider.',
      'Crawled pages and generated drafts are processed by third-party language models on our behalf. We do not sell your data and do not use it to train other customers’ content.',
      'You can export or delete a project at any time; deleting an account removes its content apart from records we must keep by law, such as invoices.',
    ],
  },

  footer: {
    rights: '© 2026 SEOArt. All rights reserved.',
    terms: 'Terms',
    privacy: 'Privacy',
    /** Страницу бесплатных инструментов делает параллельная задача (план P1). */
    tools: 'Free tools',
    faq: 'FAQ',
    /**
     * Ссылка ведёт на `/referral`: страница есть, но сама программа включается
     * на этапе P5, поэтому текст страницы честно говорит «наград пока нет».
     */
    referral: 'Referrals',
  },

  /**
   * Строки, которые нужны форматированию: названия месяцев и шаблон даты.
   * Они в словаре, а не в коде, по двум причинам: человеческий текст живёт
   * только в i18n, а вывод не зависит от полноты ICU (International Components
   * for Unicode — библиотека локалей) в образе контейнера.
   */
  common: {
    /** Двенадцать месяцев: индекс 0 — январь. */
    months: [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ],
    /** Шаблон даты публикации: токены `{{day}}`, `{{month}}`, `{{year}}`. */
    dateFormat: '{{month}} {{day}}, {{year}}',
    /** Подпись, когда даты нет или она не читается. */
    noDate: '—',
    /** Время чтения: токен `{{minutes}}`. */
    readingTime: '{{minutes}} min read',
    /** Подпись текущей страницы пагинации: «Page 2 / 5». */
    pageLabel: 'Page',
    /** Ссылка на страницу с более свежими статьями. */
    pagePrevious: 'Previous',
    /** Ссылка на страницу со старыми статьями. */
    pageNext: 'Next',
  },

  blog: {
    heading: 'Blog',
    subheading:
      'Articles our own agent wrote for real sites: how it picks a topic, checks the facts and lays out the text you publish through the API.',
    empty: 'No finished articles here yet. The agent writes them on schedule — check back a little later.',
    emptyCta: 'See how it works',
    backToList: 'All articles',
    notFoundHeading: 'Article not found',
    notFoundText:
      'This address has no finished article: it may still be a draft, or the link may be wrong.',
    backHome: 'Back to the home page',
    /** У текущей версии нет ни HTML, ни markdown — показывать нечего. */
    noText: 'This version has no text yet: neither HTML nor markdown is stored.',
  },

  news: {
    heading: 'News',
    subheading: 'The freshest articles from our blog, newest first.',
    empty: 'Nothing new yet. The first finished articles will appear here as soon as the agent publishes them.',
    emptyCta: 'See how it works',
    backToList: 'All news',
    notFoundHeading: 'Article not found',
    notFoundText:
      'This address has no finished article: it may still be a draft, or the link may be wrong.',
    backHome: 'Back to the home page',
    /**
     * Честная пометка под заголовком: отдельного типа «новость» в базе нет,
     * раздел показывает самые свежие статьи блога (см. public-articles.ts).
     */
    note: 'Ten most recent articles — the database has no separate news type yet.',
    /** У текущей версии нет ни HTML, ни markdown — показывать нечего. */
    noText: 'This version has no text yet: neither HTML nor markdown is stored.',
  },

  auth: {
    register: {
      /** Кнопка OAuth-входа через Google: ведёт на /api/auth/oauth/google. */
      continueWithGoogle: 'Continue with Google',
      /** Кнопка OAuth-входа через GitHub: ведёт на /api/auth/oauth/github. */
      continueWithGithub: 'Continue with GitHub',
      /** Разделитель между кнопками провайдеров и формой email/пароля. */
      orDivider: 'or',
      heading: 'Create your account',
      lead: 'One account, one trial credit, no card. Confirm your email to start publishing.',
      emailLabel: 'Email',
      emailPlaceholder: 'you@example.com',
      passwordLabel: 'Password',
      passwordHint: 'At least 10 characters.',
      submit: 'Create account',
      mailHint: 'We send a confirmation link to your inbox — click it before logging in.',
      trouble: 'Already have an account?',
      signIn: 'Log in',
    },

    login: {
      /** Кнопка OAuth-входа через Google: ведёт на /api/auth/oauth/google. */
      continueWithGoogle: 'Continue with Google',
      /** Кнопка OAuth-входа через GitHub: ведёт на /api/auth/oauth/github. */
      continueWithGithub: 'Continue with GitHub',
      /** Разделитель между кнопками провайдеров и формой email/пароля. */
      orDivider: 'or',
      heading: 'Log in',
      lead: 'Sessions last 30 days and live in an http-only cookie.',
      emailLabel: 'Email',
      passwordLabel: 'Password',
      submit: 'Log in',
      forgot: 'Forgot your password?',
      signUp: 'Create an account',
      verifiedBanner: 'Email confirmed. You can log in now.',
      registeredBanner: 'Account created. Check your inbox to confirm the email.',
      resetBanner: 'Password changed. Log in with the new one.',
      /**
       * Баннер отказа OAuth: ключ — причина из `?oauth_error=`, замкнутый список
       * `OAUTH_ERROR_REASONS` в `src/lib/oauth-flow.ts`.
       */
      oauthErrors: {
        email_not_verified:
          'This email is already registered but not confirmed yet. Open the link from our email first, then continue with Google or GitHub.',
        provider_email_unverified:
          'Your provider did not confirm this email address. Log in with a password or pick another provider.',
        invalid_state: 'This sign-in attempt expired or was already used. Please try again.',
        provider_declined: 'You cancelled the sign-in at the provider. Try again whenever you are ready.',
        not_configured: 'Sign-in with this provider is not set up yet. Please use email and password.',
        generic: 'Something went wrong during sign-in. Please try again in a moment.',
      },
    },

    verify: {
      heading: 'Confirm your email',
      lead: 'Open the link from our email to confirm your address.',
      withTokenLead: 'Your email is not confirmed yet. Use the button below to confirm it now.',
      confirmCta: 'Confirm email',
      tokenMissing:
        'This page has no token. Confirmation happens through the link in the email we sent when you registered.',
      backToLogin: 'Back to log in',
    },

    reset: {
      requestHeading: 'Reset your password',
      requestLead: 'We email a one-hour link that lets you set a new password.',
      emailLabel: 'Email',
      submit: 'Send reset link',
      backToLogin: 'Back to log in',
      confirmHeading: 'Choose a new password',
      confirmLead: 'The link below works once. After a reset every session is logged out.',
      newPasswordLabel: 'New password',
      passwordHint: 'At least 10 characters.',
      submitConfirm: 'Save new password',
      sentTitle: 'Check your email',
      sentBody: 'If an account exists for this address, the email is on its way.',
    },

    app: {
      heading: 'Welcome to your dashboard',
      lead: 'Projects, content plans and articles land here — this is the placeholder shell.',
      emailLabel: 'Signed in as',
      accountLabel: 'Account',
      creditsLabel: 'Credits',
      roleLabel: 'Role',
      adminLabel: 'Admin area',
      statisticsLabel: 'Statistics',
      adminDenied: 'Your role does not open the admin area.',
    },

    admin: {
      heading: 'Admin',
      lead: 'Operator tools live here. Only the admin role gets past this door.',
      forbiddenTitle: 'Forbidden',
      forbiddenBody: 'You are logged in, but your role is not allowed to see this page.',
      backToApp: 'Back to the app',
    },

    /** Страница одного проекта: детали, идеи, статьи и кнопка «Generate now». */
    project: {
      back: 'Back to your sites',
      nameLabel: 'Name',
      urlLabel: 'URL',
      languageLabel: 'Language',
      modeLabel: 'Mode',
      statusLabel: 'Status',
      nextRunLabel: 'Next run',
      creditsLabel: 'Credits',
      generateCta: 'Generate now',
      approveCta: 'Approve',
      autoScheduleLabel: 'Auto schedule',
      autoScheduleHint: 'When off, the agent waits for “Generate now”.',
      /** Баннер после редиректа «Generate now» / «Approve»: ?started= / ?approved= / ?error=. */
      banners: {
        started:
          'Queued. The next scheduler tick will create the article — it will appear in the list below.',
        approved: 'Approved: the article is ready and visible through the public API.',
        approveConflict:
          'That article is no longer waiting for review — the list below shows its current status.',
        insufficientCredits:
          'Not enough credits for another generation. Wait for the next period or change your plan.',
        projectNotFound: 'We could not find this project.',
        viewArticles: 'Go to the articles',
      },
      approveHint: 'Approving moves the article to ready; it becomes visible through the public API.',
      generateHint:
        'Queues the project for the next scheduler tick; the agent decides whether to write an article.',
      ideasHeading: 'Content plan',
      ideasEmpty: 'No ideas yet. The agent will draft the content plan after the first run.',
      ideasStatusLabel: 'Status',
      articlesHeading: 'Articles',
      articlesEmpty: 'No articles yet. Press “Generate now” to start the first one.',
      articlesStatusLabel: 'Status',
      articlesDateLabel: 'Date',
      articlesCostLabel: 'Cost',
      /** Отдельная страница одной статьи: метаданные версии и её текст. */
      article: {
        back: 'Back to the project',
        heading: 'Article',
        versionLabel: 'Version',
        readingTimeLabel: 'Reading time',
        readingTimeUnit: 'min',
        slugLabel: 'Slug',
        metaHeading: 'SEO metadata',
        metaTitleLabel: 'Meta title',
        metaDescriptionLabel: 'Meta description',
        metaKeywordsLabel: 'Meta keywords',
        outlineHeading: 'Outline',
        bodyHeading: 'Article text',
        noVersion: 'There is no text yet: this article has no current version with markdown.',
      },
      articleStatuses: {
        planned: 'Planned',
        generating: 'Generating',
        review: 'In review',
        ready: 'Ready',
        published: 'Published',
        failed: 'Failed',
      },
      ideaStatuses: {
        planned: 'Planned',
        used: 'Used',
        skipped: 'Skipped',
      },
      modes: {
        review: 'Review',
        autopilot: 'Autopilot',
      },
      projectStatuses: {
        new: 'New',
        crawling: 'Crawling',
        ready: 'Ready',
        error: 'Error',
      },
    },

    /**
     * Страница настроек: управление ключами публичного API.
     */
    keys: {
      heading: 'API keys',
      lead: 'Use these keys to call /api/v1/articles. Each key is shown in full only once — at creation. After that you will only see its prefix.',
      empty: 'No API keys yet. Create the first one to connect your site to the public API.',
      nameLabel: 'Name',
      prefixLabel: 'Prefix',
      lastUsedLabel: 'Last used',
      statusLabel: 'Status',
      status: {
        active: 'Active',
        revoked: 'Revoked',
      },
      neverUsed: 'Never',
      createHeading: 'Create a key',
      createLead: 'Give the key a name you will recognize in the list. 3 to 60 characters.',
      createNameLabel: 'Name',
      createNameHint: '3 to 60 characters.',
      createSubmit: 'Create key',
      createdHeading: 'Your new key',
      createdLead: 'Copy the full key now and store it somewhere safe. After you hide it, only its prefix stays visible.',
      copyHint: 'Select all and copy.',
      hideCta: 'I copied it — hide the key',
      createdWarning: 'Copy it now. This is the only time the full key is shown — after this page reloads you will only see its prefix.',
      createdKeyLabel: 'Key',
      checkButton: 'Check connection',
      checkBusy: 'Checking…',
      checkOkPrefix: 'Connection works, visible articles:',
      checkBadPrefix: 'Check failed:',
      revokeCta: 'Revoke',
      revokeConfirm: 'Revoke this key? Calls to the public API with it will stop working.',
      /** Баннер после редиректа с формы «Revoke»: ?revoked=1 / ?error=key_not_found. */
      revokedBanner: 'Key revoked: calls to the public API with it no longer work.',
      revokeNotFoundBanner: 'That key is already revoked or gone — reload the list.',
      errorName: 'The name must be 3 to 60 characters.',
    },

    /**
     * Подпись ошибки под кодом из `?error=`. Список замкнутый (APP_ERROR_CODES):
     * в URL мы никогда не пишем человеческий текст, поэтому и показать умеем
     * только то, что могли отправить.
     */
    projects: {
      heading: 'Your sites',
      addCta: 'Add site',
      empty: 'No sites yet. Add the first one — the agent will study it and start a content plan.',
      nameLabel: 'Name',
      urlLabel: 'URL',
      statusLabel: 'Status',
      status: {
        new: 'New',
        ready: 'Ready',
        paused: 'Paused',
        error: 'Error',
      },
      formHeading: 'Add a site',
      formLead: 'The agent crawls this address, learns what the site offers and drafts a content plan.',
      formNameLabel: 'Name',
      formNameHint: 'A short name you will see in the list, 3 to 80 characters.',
      formUrlLabel: 'Site URL',
      formUrlHint: 'Public http(s) address, for example https://example.com.',
      formLanguageLabel: 'Content language',
      language: {
        en: 'English',
        ru: 'Russian',
      },
      formSubmit: 'Add site',
      formErrorGeneric: 'We could not add the site. Check the fields and try again.',
      formSuccess: 'Site added. You are being taken to the dashboard.',
      errors: {
        name: 'The name must be 3 to 80 characters.',
        url_empty: 'Enter the site address.',
        url_invalid: 'This is not a public http(s) address. Use something like https://example.com — no login or password inside.',
        language: 'Choose English or Russian.',
        duplicate: 'You already have a site with this URL. Remove it from the list or add a different one.',
      },
    },

    errors: {
      validation_error: 'Some details are missing or incorrect. Check the fields and try again.',
      unauthorized: 'That email and password combination did not work.',
      forbidden: 'Your role is not allowed to do that.',
      not_found: 'We could not find what you were looking for.',
      conflict: 'An account with this email already exists.',
      rate_limited: 'Too many attempts. Try again in a minute.',
      insufficient_credits: 'Not enough credits for another generation. Wait for the next period or change your plan.',
      plan_limit_reached: 'This plan has run out of its limit. Change the plan to keep going.',
      external_service_error: 'Our email provider did not answer. Try again shortly.',
      internal_error: 'Something broke on our side. Try again shortly.',
    } satisfies Record<AppErrorCode, string>,
  },

  /**
   * Раздел «Statistics» в кабинете: прошлые прогоны по дням, шагам и моделям.
   * Числа текстами не подставляем: значения приходят из /api/usage, подписи —
   * из этого словаря.
   */
  usage: {
    heading: 'Statistics',
    lead: 'Past runs: tokens, cost and articles for the selected period and project.',
    periodLabel: 'Period',
    periods: {
      '7': '7 days',
      '30': '30 days',
      '90': '90 days',
    },
    projectLabel: 'Project',
    projectAll: 'All projects',
    kpi: {
      totalTokens: 'Total tokens',
      promptTokens: 'Prompt tokens',
      completionTokens: 'Completion tokens',
      cost: 'Cost',
      articles: 'Articles',
      averagePerArticle: 'Avg. tokens per article',
    },
    byDay: {
      heading: 'By day',
      tokens: 'Tokens',
      cost: 'Cost',
    },
    byStep: {
      heading: 'By pipeline step',
      step: 'Step',
      promptTokens: 'Prompt tokens',
      completionTokens: 'Completion tokens',
      cost: 'Cost',
      calls: 'Calls',
      empty: 'No LLM calls in this period yet.',
    },
    byModel: {
      heading: 'By model',
      model: 'Model',
      promptTokens: 'Prompt tokens',
      completionTokens: 'Completion tokens',
      cost: 'Cost',
      calls: 'Calls',
      empty: 'No LLM calls in this period yet.',
    },
    articles: {
      heading: 'Articles',
      title: 'Title',
      project: 'Project',
      tokens: 'Tokens',
      cost: 'Cost',
      date: 'Date',
      empty: 'No finished articles in this period yet.',
    },
    costNote: 'Your price = API cost + 20%.',
    empty: 'Nothing to count yet: the agent has not finished a run in this period.',
  },

  /** Прогноз рядом с кнопкой «Generate now» на странице проекта. */
  estimate: {
    title: 'Forecast',
    tokensWord: 'tokens',
    credits: '1 credit',
    basisMedian: 'Median of your successful articles',
    basisFallback: 'Fallback estimate — not enough successful articles yet',
    costNote: 'Your price = API cost + 20%.',
    onboarding: 'First generation includes a one-time onboarding pass.',
  },
};

/**
 * Форма словаря. Выведена от английского текста, поэтому `ru.ts` обязан
 * совпасть с ней ключ в ключ: и пропуск, и лишнее поле ломают сборку.
 */
export type Dictionary = typeof en;
