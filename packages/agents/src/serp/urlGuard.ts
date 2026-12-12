/**
 * Проверка пользовательского URL на публичность (защита от SSRF).
 *
 * SSRF (server-side request forgery) — ситуация, когда наш сервер по URL от
 * клиента ходит туда, куда клиенту ходить нельзя: в метаданные облака
 * (`169.254.169.254`), в базу или админку внутри сети (`10.0.0.5:5432`), на
 * файловый сервис (`file:///etc/passwd`). Краулить можно только публичные
 * HTTP(S)-адреса.
 *
 * Здесь проверяется то, что видно из самой строки: схема, длина, логин/пароль,
 * адрес хоста в любом из его представлений. Осталось за рамками и лежит на
 * шаге `crawl`: разрешить DNS-имя и прогнать через `isPrivateHost` каждый
 * полученный A/AAAA-адрес, а затем повторить проверку на каждом редиректе
 * (раздел 12 docs/design/mvp-design.md).
 */

import { AppError } from '@seoart/shared';

/** Максимальная длина URL: больше — это либо атака, либо ошибка генерации. */
export const MAX_URL_LENGTH = 2048;

/** Ходить умеем только по HTTP(S): `file:`, `gopher:`, `data:` — всегда отказ. */
const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/**
 * Служебные домены: они резолвятся в приватные адреса через hosts/mDNS,
 * поэтому запрещаем их по суффиксу, не дожидаясь DNS.
 */
const PRIVATE_SUFFIXES: readonly string[] = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
];

/** Причина отказа — короткая и машинночитаемая. */
export type UrlGuardReason =
  | 'empty'
  | 'too_long'
  | 'malformed'
  | 'unsupported_scheme'
  | 'credentials'
  | 'missing_host'
  | 'private_address';

export interface UrlGuardAcceptance {
  readonly ok: true;
  /** Разобранный адрес: host в нём уже нормализован парсером URL. */
  readonly url: URL;
}

export interface UrlGuardRejection {
  readonly ok: false;
  readonly reason: UrlGuardReason;
  readonly hint: string;
}

export type UrlGuardResult = UrlGuardAcceptance | UrlGuardRejection;

/** Хост из `URL.hostname`: без скобок IPv6, строчными, без завершающей точки. */
function normalizeHost(rawHost: string): string {
  const lowered = rawHost.trim().toLowerCase().replace(/\.$/, '');
  if (lowered.startsWith('[') && lowered.endsWith(']')) {
    return lowered.slice(1, -1);
  }
  return lowered;
}

/** Разложить IPv4 в октеты; false — если это не «четыре числа». */
function ipv4Octets(host: string): number[] | undefined {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return undefined;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return undefined;
    }
    const value = Number.parseInt(part, 10);
    if (value > 255) {
      return undefined;
    }
    octets.push(value);
  }
  return octets;
}

/**
 * Приватные и служебные диапазоны IPv4. Первый октет (и второй, где нужно)
 * решает всё — маски кратны /8, /12, /16, /10.
 *
 * Сверх списка из раздела 12 дизайна добавлены `0.0.0.0/8` («эта сеть»),
 * `100.64.0.0/10` (CGNAT, изнутри провайдера), `224.0.0.0/4` и `240.0.0.0/4`
 * (групповой рассылка и резерв): они не встречаются у реальных сайтов, а
 * запрос к ним — всегда разведка.
 */
function isPrivateIpv4(octets: readonly number[]): boolean {
  const [first = 0, second = 0] = octets;
  if (first === 0 || first === 10 || first === 127) {
    return true;
  }
  if (first === 169 && second === 254) {
    return true;
  }
  if (first === 172 && second >= 16 && second <= 31) {
    return true;
  }
  if (first === 192 && second === 168) {
    return true;
  }
  if (first === 100 && second >= 64 && second <= 127) {
    return true;
  }
  return first >= 224;
}

/**
 * Две hex-группы IPv6 (`7f00`, `1`) → IPv4 для отображённых адресов вида
 * `::ffff:127.0.0.1`. Парсер URL приводит их к форме `::ffff:7f00:1`.
 */
function ipv4FromMappedGroups(tail: string): number[] | undefined {
  const groups = tail.split(':');
  if (groups.length !== 2) {
    return undefined;
  }
  const hexA = groups[0] ?? '';
  const hexB = groups[1] ?? '';
  if (!/^[0-9a-f]{1,4}$/.test(hexA) || !/^[0-9a-f]{1,4}$/.test(hexB)) {
    return undefined;
  }
  const packed = (Number.parseInt(hexA, 16) << 16) | Number.parseInt(hexB, 16);
  const octets = [
    (packed >>> 24) & 0xff,
    (packed >>> 16) & 0xff,
    (packed >>> 8) & 0xff,
    packed & 0xff,
  ];
  return octets;
}

/** Приватные и служебные адреса IPv6 (после нормализации парсером URL). */
function isPrivateIpv6(host: string): boolean {
  const address = host.split('%')[0] ?? '';
  if (address === '::1' || address === '::') {
    return true;
  }
  // fc00::/7 — unique local: первая группа начинается с fc или fd.
  if (/^f[cd][0-9a-f]{2}:/.test(address)) {
    return true;
  }
  // fe80::/10 — link-local: fe8…feb.
  if (/^fe[89ab][0-9a-f]:/.test(address)) {
    return true;
  }
  const mapped = /^::ffff:([0-9a-f:.]+)$/.exec(address);
  const embedded = mapped?.[1];
  if (embedded !== undefined) {
    const octets = embedded.includes('.') ? ipv4Octets(embedded) : ipv4FromMappedGroups(embedded);
    // Отображённый IPv4, который не удалось разобрать, считаем приватным:
    // непонятное лучше отклонить.
    return octets === undefined ? true : isPrivateIpv4(octets);
  }
  return false;
}

/**
 * Приватный ли хост: IP-литерал из запрещённого диапазона или служебное имя.
 *
 * Обычные DNS-имена возвращают false — их адрес становится известен только
 * после DNS-резолва, и там проверку делает вызывающий код (шаг `crawl`).
 */
export function isPrivateHost(rawHost: string): boolean {
  const host = normalizeHost(rawHost);
  if (host === '') {
    return true;
  }
  if (host.includes(':')) {
    return isPrivateIpv6(host);
  }

  const octets = ipv4Octets(host);
  if (octets !== undefined) {
    return isPrivateIpv4(octets);
  }
  // Хост из одних цифр и точек — это недоразобранное представление IPv4
  // (например `2130706433.` или `10`): не угадываем, запрещаем.
  if (/^[\d.]+$/.test(host)) {
    return true;
  }

  if (host === 'localhost') {
    return true;
  }
  return PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Проверить строку и сказать, можно ли по ней ходить.
 * Чистая функция: исключений не бросает, отказ приходит значением — так
 * удобнее валидировать форму ввода.
 *
 * Нормализация адреса (шестнадцатеричные, восьмеричные и «десятые» записи
 * IPv4, лишние точки, punycode) — на совести стандартного парсера `URL`:
 * `http://0x7f000001/` он превращает в `127.0.0.1`, и мы ловим это как
 * приватный адрес.
 */
export function checkPublicHttpUrl(raw: string, maxUrlLength = MAX_URL_LENGTH): UrlGuardResult {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: false, reason: 'empty', hint: 'URL пустой' };
  }
  if (trimmed.length > maxUrlLength) {
    return {
      ok: false,
      reason: 'too_long',
      hint: `URL длиннее ${maxUrlLength} символов`,
    };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'malformed', hint: 'URL не разбирается' };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return {
      ok: false,
      reason: 'unsupported_scheme',
      hint: `схема ${url.protocol} запрещена, нужен http или https`,
    };
  }
  if (url.username !== '' || url.password !== '') {
    return {
      ok: false,
      reason: 'credentials',
      hint: 'логин и пароль в URL запрещены',
    };
  }

  const host = normalizeHost(url.hostname);
  if (host === '') {
    return { ok: false, reason: 'missing_host', hint: 'в URL нет хоста' };
  }
  if (isPrivateHost(url.hostname)) {
    return {
      ok: false,
      reason: 'private_address',
      hint: `хост ${host} — приватный или служебный адрес`,
    };
  }

  return { ok: true, url };
}

/**
 * То же, но отказ — исключение `AppError` с кодом `validation_error`.
 * В текст ошибки хост не попадаем: он пользовательские данные, достаточно
 * причины в `details`.
 */
export function assertPublicHttpUrl(raw: string, maxUrlLength = MAX_URL_LENGTH): URL {
  const result = checkPublicHttpUrl(raw, maxUrlLength);
  if (result.ok) {
    return result.url;
  }
  throw new AppError('validation_error', 'Нельзя краулить этот адрес', {
    details: { reason: result.reason },
  });
}
