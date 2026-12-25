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
  '.lan',
  '.intra',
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

/** Hex-группа IPv6: от одной до четырёх шестнадцатеричных цифр. */
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/;

/**
 * Разобрать перечисление групп IPv6; последний токен может быть IPv4-хвостом
 * вида `a.b.c.d` — он занимает сразу две группы (младшие 32 бита).
 *
 * `allowIpv4Tail` — `false` для начала адреса: IPv4-хвост бывает только в конце.
 */
function parseIpv6GroupList(tokens: readonly string[], allowIpv4Tail: boolean): number[] | undefined {
  const groups: number[] = [];
  const lastIndex = tokens.length - 1;
  for (const [index, token] of tokens.entries()) {
    if (allowIpv4Tail && index === lastIndex && token.includes('.')) {
      const octets = ipv4Octets(token);
      if (octets === undefined) {
        return undefined;
      }
      const [a = 0, b = 0, c = 0, d = 0] = octets;
      groups.push((a << 8) | b, (c << 8) | d);
      continue;
    }
    if (!IPV6_GROUP_RE.test(token)) {
      return undefined;
    }
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

/**
 * Разложить IPv6-литерал (без скобок, зона `%eth0` уже отброшена) в 8 групп по 16 бит.
 *
 * Собственный парсер — без `node:*`, модуль остаётся чистым и работает и в web,
 * и в worker. Принимаются полная и сжатая форма (`::` не более одного раза),
 * hex-группы по 1–4 цифры и IPv4-хвост в последних 32 битах. Всё IPv6-подобное,
 * что не складывается ровно в 8 групп («`foo:bar`», «`2001:db8`», «`:::`»,
 * «`1:2:3`», «`::ffff:999.1.1.1`»), — `undefined`.
 */
function parseIpv6Groups(address: string): number[] | undefined {
  if (address === '') {
    return undefined;
  }
  const compressed = address.indexOf('::');
  if (compressed === -1) {
    const groups = parseIpv6GroupList(address.split(':'), true);
    return groups !== undefined && groups.length === 8 ? groups : undefined;
  }
  if (address.indexOf('::', compressed + 1) !== -1) {
    return undefined;
  }
  const headText = address.slice(0, compressed);
  const tailText = address.slice(compressed + 2);
  const head = parseIpv6GroupList(headText === '' ? [] : headText.split(':'), false);
  if (head === undefined) {
    return undefined;
  }
  const tail = parseIpv6GroupList(tailText === '' ? [] : tailText.split(':'), true);
  if (tail === undefined) {
    return undefined;
  }
  if (head.length + tail.length > 8) {
    return undefined;
  }
  const zeros = Array.from({ length: 8 - head.length - tail.length }, () => 0);
  return [...head, ...zeros, ...tail];
}

/**
 * Приватные и служебные диапазоны IPv6 — сравнение по группам, поэтому форма
 * записи (сжатая, полная, с ведущими нулями, IPv4-хвостом) на результат не влияет.
 */
function isPrivateIpv6Groups(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  // Нули в группах g1..g4 — они разделяют первую группу и младшие 32 бита,
  // в которых живёт вложенный IPv4 (правила :: и ::ffff: ниже).
  const quiet = (g1 | g2 | g3 | g4) === 0;

  // :: — недействительный адрес, ::1 — петлевой (любая запись: 0:0:0:0:0:0:0:1).
  if (g0 === 0 && quiet && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
    return true;
  }
  // ::ffff:a.b.c.d и ::ffff:xxxx:yyyy — IPv4-отображённые: решение за вложенным IPv4.
  if (g0 === 0 && quiet && g5 === 0xffff) {
    return isPrivateIpv4([(g6 >>> 8) & 0xff, g6 & 0xff, (g7 >>> 8) & 0xff, g7 & 0xff]);
  }
  // fc00::/7 — unique local.
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 — link-local.
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // ff00::/8 — multicast (ff02::1 и прочие групповые адреса).
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }
  // 2001:db8::/32 — документация (IANA special purpose).
  if (g0 === 0x2001 && g1 === 0x0db8) {
    return true;
  }
  // 64:ff9b::/96 — well-known префикс NAT64: старшие 96 бит фиксированы,
  // в младших 32 лежит IPv4, на принадлежность диапазона он не влияет.
  if (g0 === 0x0064 && g1 === 0xff9b && (g2 | g3 | g4 | g5) === 0) {
    return true;
  }
  // 2002::/16 — 6to4: в адрес упакован IPv4, туннель к собственной сети.
  if (g0 === 0x2002) {
    return true;
  }
  // 2001:0000::/32 — Teredo: IPv6 поверх UDP по IPv4.
  if (g0 === 0x2001 && g1 === 0x0000) {
    return true;
  }
  return false;
}

/**
 * Приватные и служебные адреса IPv6.
 *
 * Нераспарсиваемое значение — `true` (fail-closed): отсутствие совпадения с
 * приватным диапазоном не означает, что адрес публичный.
 */
function isPrivateIpv6(host: string): boolean {
  const address = (host.split('%')[0] ?? '').toLowerCase();
  const groups = parseIpv6Groups(address);
  if (groups === undefined) {
    return true;
  }
  return isPrivateIpv6Groups(groups);
}

/**
 * Приватный ли IP-литерал (IPv4 или IPv6, без скобок и зоны `%eth0`).
 *
 * Не-IP значения сюда не подходят: `checkPublicHttpUrl` для доменных имён
 * смотрит суффиксы, а `safe-fetch` резолвит домен и проверяет каждый адрес
 * через эту функцию. IPv6 сравнивается по группам, поэтому диапазон опознаётся
 * в любой записи; для отображённых `::ffff:a.b.c.d` и `::ffff:xxxx:yyyy`
 * проверяем вложенный IPv4 по тем же диапазонам, что и обычные IPv4.
 *
 * Всё, что не распаралось (в том числе IPv6-подобный мусор вроде `foo:bar`),
 * — `true` (fail-closed).
 */
export function isPrivateAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase();
  if (normalized === '') {
    return true;
  }
  const octets = ipv4Octets(normalized);
  if (octets !== undefined) {
    return isPrivateIpv4(octets);
  }
  if (normalized.includes(':')) {
    return isPrivateIpv6(normalized);
  }
  // Не удалось распарсить — считаем непригодным (fail-closed).
  return true;
}

/** Приватный ли хост: IP-литерал из запрещённого диапазона или служебное имя. */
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
