import { describe, expect, it } from 'vitest';

import { checkPublicHttpUrl, isPrivateAddress, isPrivateHost } from './public-url';

describe('isPrivateAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '169.254.1.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    'fe80::1',
    'fc00::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::',
    '2001:db8::1',
    '64:ff9b::1',
    'fe80::1%eth0',
    // 6to4 (2002::/16), Teredo (2001:0000::/32) и multicast (ff00::/8).
    '2002:c000:0204::1',
    '2001:0000:0:0:0:0:0:1',
    'ff02::1',
    // NAT64 well-known (64:ff9b::/96) в развёрнутых записях: каноническая,
    // с ведущими нулями, IPv4-хвостом и неполным сжатием.
    '0064:ff9b:0000:0000:0000:0000:0808:0808',
    '64:ff9b:0:0:0:0:1.2.3.4',
    '64:ff9b::808:808',
    // Отображённый адрес в hex-форме (127.0.0.1).
    '::ffff:7f00:1',
  ])('%s — приватный', (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each([
    '93.184.216.34',
    '8.8.8.8',
    '2606:4700:4700::1111',
    '2606:4700:4700:0:0:0:0:1111',
    // Отображённый адрес следует за вложенным IPv4: здесь он публичный.
    '::ffff:8.8.8.8',
  ])('%s — публичный', (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });

  // Нераспарсиваемое значение с двоеточием — не «не приватный», а «не пригоден»:
  // отсутствие совпадения с приватным диапазоном не должно открывать доступ.
  it.each(['foo:bar', '2001:db8', ':::', '1:2:3', 'fe80:1', 'http://[::1]', ':', '::ffff:999.1.1.1'])(
    '%s — не IPv6, fail-closed',
    (address) => {
      expect(isPrivateAddress(address)).toBe(true);
    },
  );

  it('пустая строка — fail-closed', () => {
    expect(isPrivateAddress('')).toBe(true);
    expect(isPrivateAddress('   ')).toBe(true);
  });
});

describe('isPrivateHost', () => {
  it('отклоняет литералы и служебные имена', () => {
    expect(isPrivateHost('localhost')).toBe(true);
    expect(isPrivateHost('127.0.0.1')).toBe(true);
    expect(isPrivateHost('192.168.1.1')).toBe(true);
    expect(isPrivateHost('::ffff:10.0.0.1')).toBe(true);
    expect(isPrivateHost('foo.local')).toBe(true);
    expect(isPrivateHost('foo:bar')).toBe(true);
    expect(isPrivateHost('[2001:db8]')).toBe(true);
  });

  it('принимает публичные хосты', () => {
    expect(isPrivateHost('example.com')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('[2606:4700:4700::1111]')).toBe(false);
  });
});

describe('checkPublicHttpUrl', () => {
  it('http/https — ok', () => {
    expect(checkPublicHttpUrl('https://example.com/path').ok).toBe(true);
    expect(checkPublicHttpUrl('http://example.com/path').ok).toBe(true);
  });

  it('успешный разбор отдаёт объект URL с разложенным хостом', () => {
    const result = checkPublicHttpUrl('https://example.com:8443/path?x=1');
    if (!result.ok) {
      throw new Error(`ожидался успешный разбор, получили отказ: ${result.reason}`);
    }
    expect(result.url).toBeInstanceOf(URL);
    expect(result.url.hostname).toBe('example.com');
    expect(result.url.pathname).toBe('/path');
    expect(result.url.search).toBe('?x=1');
  });

  it('отклоняет URL длиннее лимита', () => {
    const long = `https://example.com/${'a'.repeat(2048)}`;
    expect(long.length).toBeGreaterThan(2048);
    expect(checkPublicHttpUrl(long)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('отклоняет не-http схемы', () => {
    const result = checkPublicHttpUrl('file:///etc/passwd');
    expect(result).toEqual({ ok: false, reason: 'unsupported_scheme' });
  });

  it('отклоняет логин/пароль в URL', () => {
    const result = checkPublicHttpUrl('https://user:pass@example.com/');
    expect(result).toEqual({ ok: false, reason: 'credentials' });
  });

  it('отклоняет localhost и приватный литерал', () => {
    expect(checkPublicHttpUrl('http://localhost:3000/x')).toEqual({
      ok: false,
      reason: 'private_address',
    });
    expect(checkPublicHttpUrl('http://127.0.0.1:8080')).toEqual({
      ok: false,
      reason: 'private_address',
    });
  });

  it('отклоняет javascript:', () => {
    expect(checkPublicHttpUrl('javascript:alert(1)')).toEqual({
      ok: false,
      reason: 'unsupported_scheme',
    });
  });
});
