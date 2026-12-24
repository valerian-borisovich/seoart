import { describe, expect, it } from 'vitest';

import { secureCookies } from './cookie-security';

describe('secureCookies', () => {
  it('https — ставит Secure', () => {
    expect(secureCookies('https://seobotai.com')).toBe(true);
    expect(secureCookies('https://app.example.com:8443')).toBe(true);
    expect(secureCookies('HTTPS://app.example.com')).toBe(true);
  });

  it('http — без Secure: иначе cookie не сохранится (прод на IP без домена)', () => {
    expect(secureCookies('http://144.31.227.96')).toBe(false);
    expect(secureCookies('http://localhost:3000')).toBe(false);
  });

  it('кривое значение — без Secure, и не бросает', () => {
    for (const value of ['', '   ', 'seobotai.com', '//seobotai.com', 'https://']) {
      expect(secureCookies(value)).toBe(false);
    }
  });

  it('не-http(s) схемы — без Secure', () => {
    expect(secureCookies('ftp://app.example.com')).toBe(false);
    expect(secureCookies('mailto:ivan@example.com')).toBe(false);
    expect(secureCookies('javascript:alert(1)')).toBe(false);
  });
});
