/**
 * Проверка пользовательского URL на публичность (защита от SSRF).
 *
 * `@seoart/web` не зависит от `@seoart/agents` (и это правильно: web — слой
 * оркестрации, доменная логика в пакетах), поэтому копия той же функции
 * живёт здесь. Поведение совпадает с `packages/agents/src/serp/urlGuard.ts`:
 * только http/https, длина до 2048, без логина/пароля, без приватных и
 * служебных адресов.
 *
 * Чистая функция: исключений не бросает, отказ приходит значением — так
 * удобнее валидировать форму ввода.
 */

/** Максимальная длина URL: больше — либо атака, либо ошибка генерации. */
const MAX_URL_LENGTH = 2048;

/** Ходить умеем только по HTTP(S). */
const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:']);

/** Служебные домены, резолвящиеся в приватные адреса. */
const PRIVATE_SUFFIXES: readonly string[] = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
];

export type PublicUrlRejection = {
  readonly ok: false;
  readonly reason:
    | 'empty'
    | 'too_long'
    | 'malformed'
    | 'unsupported_scheme'
    | 'credentials'
    | 'missing_host'
    | 'private_address';
};

export type PublicUrlAcceptance = { readonly ok: true; readonly url: URL };

export type PublicUrlResult = PublicUrlAcceptance | PublicUrlRejection;

/** Хост из `URL.hostname`: без скобок IPv6, строчными, без завершающей точки. */
function normalizeHost(rawHost: string): string {
  const lowered = rawHost.trim().toLowerCase().replace(/\.$/, '');
  if (lowered.startsWith('[') && lowered.endsWith(']')) {
    return lowered.slice(1, -1);
  }
  return lowered;
}

/** Разложить IPv4 в октеты; `undefined` — если это не «четыре числа». */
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

/** Приватные и служебные диапазоны IPv4 (маски кратны /8, /12, /16, /10). */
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

/** Две hex-группы IPv6 → IPv4 для отображённых адресов `::ffff:x.x.x.x`. */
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
  return [
    (packed >>> 24) & 0xff,
    (packed >>> 16) & 0xff,
    (packed >>> 8) & 0xff,
    packed & 0xff,
  ];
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
  // fe80::/10 — link-local.
  if (/^fe[89ab][0-9a-f]:/.test(address)) {
    return true;
  }
  const mapped = /^::ffff:([0-9a-f:.]+)$/.exec(address);
  const embedded = mapped?.[1];
  if (embedded !== undefined) {
    const octets = embedded.includes('.') ? ipv4Octets(embedded) : ipv4FromMappedGroups(embedded);
    return octets === undefined ? true : isPrivateIpv4(octets);
  }
  return false;
}

/** Приватный ли хост: IP-литерал из запрещённого диапазона или служебное имя. */
function isPrivateHost(rawHost: string): boolean {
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
  // Хост из одних цифр и точек — недоразобранное представление IPv4.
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
 *
 * Нормализация адреса (hex/окт/десятичные записи IPv4, лишние точки,
 * punycode) — на совести стандартного парсера `URL`.
 */
export function checkPublicHttpUrl(raw: string, maxUrlLength: number = MAX_URL_LENGTH): PublicUrlResult {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: false, reason: 'empty' };
  }
  if (trimmed.length > maxUrlLength) {
    return { ok: false, reason: 'too_long' };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return { ok: false, reason: 'unsupported_scheme' };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'credentials' };
  }

  const host = normalizeHost(url.hostname);
  if (host === '') {
    return { ok: false, reason: 'missing_host' };
  }
  if (isPrivateHost(url.hostname)) {
    return { ok: false, reason: 'private_address' };
  }

  return { ok: true, url };
}
