import type { NextConfig } from "next";

/**
 * Заголовки безопасности. Одно место — `headers()` здесь: их получает каждый
 * ответ приложения (страницы, `/api`, `/media`), поэтому route-хендлам и Caddy
 * добавлять нечего. В `docker/Caddyfile` заголовки намеренно НЕ дублируются —
 * там комментарий, почему.
 *
 * Формулировки подобраны под это приложение: своих внешних скриптов, шрифтов и
 * аналитики нет, картинки и файлы — только наши (`/media`, `/_next/static`) плюс
 * `data:`/`blob:` (превью и canvas), запросы из клиента — только к своему
 * же origin.
 */

/**
 * CSP (Content Security Policy — политика источников: что браузеру можно
 * исполнять, грузить и куда отправлять запросы).
 *
 * Общая часть для dev и прод. Директивы:
 * - `default-src 'self'` — всё неперечисленное только с нашего origin;
 * - `img-src 'self' data: blob: https:` — обложки из `/media`, data-URL и
 *   blob'ы, а также внешние картинки по https из текста статей и pSEO-шаблонов
 *   (их вставляют редакторы; без `https:` браузер показывал бы вместо них
 *   пустое место);
 * - `font-src 'self' data:` — шрифты только локальные (Tailwind `font-sans` —
 *   системный стек, внешних хостов в приложении нет);
 * - `object-src 'none'`, `frame-src 'none'` — плагинов и встраиваемых фреймов
 *   в приложении нет (санитайзер из `lib/sanitize-html.ts` выкидывает `iframe`
 *   и `object` из текста статей, так что ничего не «почернеет»);
 * - `frame-ancestors 'none'` — нас нельзя посадить в iframe (клики в обманке);
 * - `base-uri 'self'`, `form-action 'self'` — нельзя переопределить базу ссылок
 *   и адрес приёма формы, то есть увести данные с нашей страницы на чужой хост.
 */
const CSP_SHARED = [
  "default-src 'self'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "object-src 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
];

/**
 * Скрипты и стили: `style={{ height: '…' }}` в дашборде и inline-стили Next, а
 * главное — payload серверных компонентов (`self.__next_f.push(...)`), который
 * App Router кладёт в каждый HTML-ответ инлайновым `<script>`. Без
 * `'unsafe-inline'` браузер запретил бы его, и гидратация не началась бы:
 * страница осталась бы картинкой без кнопок.
 *
 * Настоящая замена — nonce (одноразовая метка на каждом скрипте), но он бьётся
 * с `cacheComponents`: заготовленный HTML отдаётся из кэша разным людям, а nonce
 * обязан быть новым на каждый ответ, то есть каждую страницу пришлось бы
 * рендерить заново. Пока nonce не включён, XSS-защиту держит allowlist-санитайзер
 * (`lib/sanitize-html.ts`, пункт П4), а CSP закрывает остальное: чужие домены,
 * фреймы, формы и `base`.
 */
const CSP_SCRIPTS_PROD = "script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'";

/**
 * Dev-набор скриптов: к inline добавляется `'unsafe-eval'`. В разработке React
 * (для сборки стека вызовов) и hot reload собирают модули через eval/`new
 * Function`; без директивы консоль на каждой странице пестит «eval() is not
 * supported in this environment», а отладочные подсказки React отключаются.
 * В прод-бандле eval не используется — там `'unsafe-eval'` нет.
 */
const CSP_SCRIPTS_DEV = "script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'";

/**
 * Dev-вариант CSP: `connect-src … ws: wss:` — hot reload ходит по WebSocket на
 * свой порт, а `'self'` под ws-схему не подпадает (схема отличается).
 */
const CSP_DEV = [
  CSP_SHARED.join('; '),
  CSP_SCRIPTS_DEV,
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
].join('; ');

/** Прод-вариант CSP: запросы клиента — только к своему origin (fetch к `/api`). */
const CSP_PROD = [
  CSP_SHARED.join('; '),
  CSP_SCRIPTS_PROD,
  "connect-src 'self'",
  "worker-src 'self' blob:",
].join('; ');

/**
 * Одинаковые для dev и прод. Значения — из списка находок аудита (П13):
 * - `X-Content-Type-Options: nosniff` — браузер не угадывает тип файла вместо
 *   заявленного (текст с магическими байтами HTML не станет страницей);
 * - `Referrer-Policy: strict-origin-when-cross-origin` — на чужие сайты уходит
 *   только наш origin, а не полный адрес с токеном в строке запроса;
 * - `X-Frame-Options: DENY` — то же, что `frame-ancestors 'none'`, для старых
 *   браузеров;
 * - `Permissions-Policy` — камера, микрофон, геолокация, платёжные и системные
 *   API выключены: они не нужны. Буфер обмена оставляем своему origin — кнопки
 *   «скопировать ссылку/ключ» работают через `navigator.clipboard`.
 */
const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Permissions-Policy',
    value:
      'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), ' +
      'magnetometer=(), gyroscope=(), ambient-light-sensor=(), fullscreen=(self), ' +
      'clipboard-read=(self), clipboard-write=(self)',
  },
];

/** NODE_ENV читаем один раз: `headers()` применяется и в dev, и к собранному прод-бандлу. */
const isDev = process.env.NODE_ENV !== 'production';

const nextConfig: NextConfig = {
  /* config options here */
  // Хосты, которые dev-сервер обязан принять при запросе с чужого хоста
  // (ngrok, nginx-прокси). Без этого Next.js 16 отвечает 404 page not found.
  // Записи — hostname без схемы и порта; поддерживается *.domain.tld.
  allowedDevOrigins: (process.env.DEV_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== ''),
  cacheComponents: true,
  partialPrefetching: true,
  // BullMQ и ioredis оставляем внешними (не бандлим): их тянет серверный
  // `src/instrumentation.ts` — воркер очереди webhook'ов. Оба пакета живут на
  // node-модулях (net/tls, нативные опции Lua-скриптов) и сломались бы после
  // бандлинга, а сборка Next 16 сама предупреждает о таких зависимостях.
  serverExternalPackages: ['bullmq', 'ioredis'],
  experimental: {
    // `forbidden()` из server-компонента (страница /admin) и ответ 403
    // вместе с src/app/forbidden.tsx. Без флага вызов forbidden() роняет
    // рендер в 500.
    authInterrupts: true,
  },
  async headers() {
    return [
      {
        // `/:path*` — все ответы приложения, включая `/api` и `/media`.
        // У `/media/*` свой `X-Content-Type-Options` в route-хендле
        // (`app/media/[...key]/route.ts`): дубля нет, Next отдаёт одно значение
        // заголовка — проверено на ответе этого хендла.
        source: '/:path*',
        headers: [...SECURITY_HEADERS, { key: 'Content-Security-Policy', value: isDev ? CSP_DEV : CSP_PROD }],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
