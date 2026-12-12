import { AppError, isAppError } from '@seoart/shared';
import { describe, expect, it } from 'vitest';

import {
  assertPublicHttpUrl,
  checkPublicHttpUrl,
  isPrivateHost,
  MAX_URL_LENGTH,
} from './urlGuard';

/** Причина отказа — коротко, чтобы проверять её, а не весь результат. */
function reasonOf(raw: string): string {
  const result = checkPublicHttpUrl(raw);
  if (result.ok) {
    return 'ok';
  }
  return result.reason;
}

describe('isPrivateHost', () => {
  it('узнаёт приватные диапазоны IPv4 из раздела 12 дизайна', () => {
    for (const host of [
      '10.0.0.5',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '192.168.1.100',
      '127.0.0.1',
      '127.5.5.5',
      '169.254.169.254',
    ]) {
      expect(isPrivateHost(host)).toBe(true);
    }
  });

  it('дополнительно запрещает «эту сеть», CGNAT и групповые адреса', () => {
    expect(isPrivateHost('0.0.0.0')).toBe(true);
    expect(isPrivateHost('100.64.0.1')).toBe(true);
    expect(isPrivateHost('224.0.0.1')).toBe(true);
    expect(isPrivateHost('240.0.0.1')).toBe(true);
  });

  it('не путает публичный 172 и 100 с приватным', () => {
    expect(isPrivateHost('172.15.0.1')).toBe(false);
    expect(isPrivateHost('172.32.0.1')).toBe(false);
    expect(isPrivateHost('100.63.0.1')).toBe(false);
    expect(isPrivateHost('100.128.0.1')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
  });

  it('разбирает IPv6: loopback, unique local и link-local', () => {
    expect(isPrivateHost('[::1]')).toBe(true);
    expect(isPrivateHost('::1')).toBe(true);
    expect(isPrivateHost('[fd00::1234]')).toBe(true);
    expect(isPrivateHost('[fc12::1]')).toBe(true);
    expect(isPrivateHost('[fe80::1]')).toBe(true);
    expect(isPrivateHost('[febf::1]')).toBe(true);
    expect(isPrivateHost('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateHost('[2001:db8::1]')).toBe(false);
  });

  it('заглядывает внутрь отображённого IPv4 (::ffff:127.0.0.1)', () => {
    expect(isPrivateHost('[::ffff:7f00:1]')).toBe(true);
    expect(isPrivateHost('[::ffff:a9fe:a9fe]')).toBe(true);
    expect(isPrivateHost('[::ffff:8888:8888]')).toBe(false);
  });

  it('служебные домены — приватные, обычные DNS-имена — нет', () => {
    expect(isPrivateHost('localhost')).toBe(true);
    expect(isPrivateHost('api.localhost')).toBe(true);
    expect(isPrivateHost('db.internal')).toBe(true);
    expect(isPrivateHost('printer.local')).toBe(true);
    expect(isPrivateHost('example.com')).toBe(false);
    expect(isPrivateHost('xn--e1aybc.xn--p1ai')).toBe(false);
    expect(isPrivateHost('')).toBe(true);
  });

  it('всё, что похоже на недоразобранный IP, запрещает', () => {
    expect(isPrivateHost('2130706433')).toBe(true);
    expect(isPrivateHost('999.999.999.999')).toBe(true);
  });
});

describe('checkPublicHttpUrl: отказ', () => {
  it('не пускает приватные адреса, включая метаданные облака', () => {
    expect(reasonOf('http://169.254.169.254/latest/meta-data/')).toBe('private_address');
    expect(reasonOf('http://10.0.0.5:5432/')).toBe('private_address');
    expect(reasonOf('http://localhost:3000/admin')).toBe('private_address');
    expect(reasonOf('http://[::1]:6379/')).toBe('private_address');
    expect(reasonOf('http://[fd00::1]/')).toBe('private_address');
    expect(reasonOf('http://192.168.0.153:8000/')).toBe('private_address');
  });

  it('ловит обходные записи IPv4, которые нормализует парсер URL', () => {
    expect(reasonOf('http://0x7f000001/')).toBe('private_address');
    expect(reasonOf('http://2130706433/')).toBe('private_address');
    expect(reasonOf('http://127.1/')).toBe('private_address');
    expect(reasonOf('http://0177.0.0.1/')).toBe('private_address');
    expect(reasonOf('http://[::ffff:127.0.0.1]/')).toBe('private_address');
  });

  it('разрешает только http(s), логин в URL запрещён', () => {
    expect(reasonOf('file:///etc/passwd')).toBe('unsupported_scheme');
    expect(reasonOf('ftp://example.com/file')).toBe('unsupported_scheme');
    expect(reasonOf('gopher://127.0.0.1:4000/')).toBe('unsupported_scheme');
    expect(reasonOf('data:text/html;base64,PHNjcmlwdD4=')).toBe('unsupported_scheme');
    expect(reasonOf('http://user:pass@example.com/')).toBe('credentials');
  });

  it('отказывает пустому, битому и слишком длинному адресу', () => {
    expect(reasonOf('')).toBe('empty');
    expect(reasonOf('   ')).toBe('empty');
    expect(reasonOf('не ссылка')).toBe('malformed');
    expect(reasonOf('http://')).toBe('malformed');
    expect(reasonOf(`https://example.com/${'a'.repeat(MAX_URL_LENGTH)}`)).toBe('too_long');
  });
});

describe('checkPublicHttpUrl: разрешение', () => {
  it('принимает публичные адреса и нормализует схему, хост и путь', () => {
    const result = checkPublicHttpUrl('HTTPS://Example.COM/Guides/Kofemolka?utm=1#top');

    if (!result.ok) {
      throw new Error(`ожидался допуск, получили: ${result.reason}`);
    }
    expect(result.url.href).toBe('https://example.com/Guides/Kofemolka?utm=1#top');
    expect(result.url.hostname).toBe('example.com');
  });

  it('принимает домен с портом и IDN, не требует слэша в конце', () => {
    expect(checkPublicHttpUrl('http://example.org:8080').ok).toBe(true);
    expect(checkPublicHttpUrl('https://xn--e1aybc.xn--p1ai/slug').ok).toBe(true);
    expect(checkPublicHttpUrl('https://8.8.8.8').ok).toBe(true);
  });
});

describe('assertPublicHttpUrl', () => {
  it('возвращает разобранный URL для публичного адреса', () => {
    expect(assertPublicHttpUrl('https://example.com/sitemap.xml').pathname).toBe('/sitemap.xml');
  });

  it('приватный адрес — validation_error без хоста в тексте', () => {
    try {
      assertPublicHttpUrl('http://127.0.0.1:9200/_search');
    } catch (error) {
      expect(isAppError(error)).toBe(true);
      const appError = error as AppError;
      expect(appError.code).toBe('validation_error');
      expect(appError.details).toEqual({ reason: 'private_address' });
      expect(appError.message).not.toContain('127.0.0.1');
      return;
    }
    throw new Error('ожидалась ошибка');
  });
});
