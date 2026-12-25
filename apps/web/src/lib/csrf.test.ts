/**
 * Тесты правила CSRF (пункт П13): изменяющий запрос к `/api` с cookie сессии
 * обязан прийти с настроенного origin.
 *
 * Проверяем чистую функцию `csrfVerdict` — без Next, без сервера и без
 * окружения: разрешённые origins передаются аргументом, поэтому тест не зависит
 * от `.env`. Сборку запроса (заголовки, cookie) под `middleware.ts` покрывает
 * `src/middleware.test.ts`.
 */

import { describe, expect, it } from 'vitest';

import {
  configuredOrigins,
  csrfVerdict,
  isApiPath,
  isCsrfExempt,
  isMutatingMethod,
  originOf,
  requestOrigin,
  type CsrfRequest,
} from './csrf';

const OURS = 'http://localhost:3000';
const EVIL = 'https://evil.example';

/** Запрос «по умолчанию» — тот самый опасный: POST в API из-под логина. */
function request(overrides: Partial<CsrfRequest> = {}): CsrfRequest {
  return {
    method: 'POST',
    pathname: '/api/projects',
    originHeader: OURS,
    refererHeader: null,
    hasSessionCookie: true,
    ...overrides,
  };
}

describe('isMutatingMethod', () => {
  it('меняющие методы — в списке', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(isMutatingMethod(method)).toBe(true);
    }
  });

  it('читающие методы — мимо', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(isMutatingMethod(method)).toBe(false);
    }
  });

  it('регистр не важен', () => {
    expect(isMutatingMethod('post')).toBe(true);
    expect(isMutatingMethod('get')).toBe(false);
  });
});

describe('isApiPath', () => {
  it('сам /api и всё под ним — наши ручки', () => {
    expect(isApiPath('/api')).toBe(true);
    expect(isApiPath('/api/projects')).toBe(true);
    expect(isApiPath('/api/articles/42/approve')).toBe(true);
  });

  it('страницы и похожие префиксы — не /api', () => {
    expect(isApiPath('/')).toBe(false);
    expect(isApiPath('/app/projects')).toBe(false);
    expect(isApiPath('/apiv1')).toBe(false);
    expect(isApiPath('/media/covers/a.png')).toBe(false);
  });
});

describe('isCsrfExempt', () => {
  it('вебхук Stripe и весь публичный API v1 — исключения', () => {
    expect(isCsrfExempt('/api/billing/webhook')).toBe(true);
    expect(isCsrfExempt('/api/billing/webhook/')).toBe(true);
    expect(isCsrfExempt('/api/v1')).toBe(true);
    expect(isCsrfExempt('/api/v1/articles')).toBe(true);
    expect(isCsrfExempt('/api/v1/articles/my-slug')).toBe(true);
  });

  it('исключение не расползается по префиксу', () => {
    expect(isCsrfExempt('/api/billing/webhooks')).toBe(false);
    expect(isCsrfExempt('/api/billing/checkout')).toBe(false);
    expect(isCsrfExempt('/api/v1old')).toBe(false);
    expect(isCsrfExempt('/api/projects')).toBe(false);
  });
});

describe('originOf', () => {
  it('из URL остаётся только протокол, хост и порт', () => {
    expect(originOf('https://seoart.example.com/blog/a')).toBe('https://seoart.example.com');
    expect(originOf('http://localhost:3000/app/')).toBe('http://localhost:3000');
  });

  it('стандартный порт не попадает в origin', () => {
    expect(originOf('http://localhost:80')).toBe('http://localhost');
  });

  it('обрезка пробелов', () => {
    expect(originOf(`  ${OURS}  `)).toBe(OURS);
  });

  it('пусто, мусор и непрозрачный origin „null“ дают null', () => {
    expect(originOf(null)).toBeNull();
    expect(originOf(undefined)).toBeNull();
    expect(originOf('')).toBeNull();
    expect(originOf('   ')).toBeNull();
    expect(originOf('null')).toBeNull();
    expect(originOf('localhost:3000')).toBeNull();
    expect(originOf('не url')).toBeNull();
  });
});

describe('requestOrigin', () => {
  it('Origin важнее Referer', () => {
    expect(requestOrigin(EVIL, OURS)).toBe(EVIL);
  });

  it('без Origin откатываемся на Referer', () => {
    expect(requestOrigin(null, `${OURS}/app/settings?tab=1`)).toBe(OURS);
  });

  it('Origin пришёл, но его нельзя разобрать — на Referer не откатываемся', () => {
    // `Origin: null` — sandbox-iframe или file://; доверять в таком случае
    // чужому же Referer значило бы открывать дверь той же атаке.
    expect(requestOrigin('null', `${OURS}/app`)).toBeNull();
    expect(requestOrigin('', `${OURS}/app`)).toBeNull();
  });

  it('нет ни того, ни другого — происхождение неизвестно', () => {
    expect(requestOrigin(null, null)).toBeNull();
  });
});

describe('configuredOrigins', () => {
  it('без PUBLIC_URL берётся APP_URL', () => {
    expect(configuredOrigins({ APP_URL: 'http://localhost:3000/app' })).toEqual(['http://localhost:3000']);
  });

  it('PUBLIC_URL и APP_URL разрешены оба', () => {
    const origins = configuredOrigins({
      APP_URL: 'http://localhost:3000',
      PUBLIC_URL: 'https://seoart.example.com',
    });
    expect(origins).toEqual(['https://seoart.example.com', 'http://localhost:3000']);
  });

  it('одинаковые значения не дублируются', () => {
    const origins = configuredOrigins({ APP_URL: OURS, PUBLIC_URL: `${OURS}/` });
    expect(origins).toEqual([OURS]);
  });

  it('кривое значение пропускается, валидное остаётся', () => {
    expect(configuredOrigins({ APP_URL: 'не url', PUBLIC_URL: 'https://seoart.example.com' })).toEqual([
      'https://seoart.example.com',
    ]);
  });

  it('обе настройки кривые — список пуст (и это «запретить всё», см. csrfVerdict)', () => {
    expect(configuredOrigins({ APP_URL: 'не url' })).toEqual([]);
  });
});

describe('csrfVerdict — основное правило', () => {
  const allowed = [OURS];

  it('наш Origin — принимаем', () => {
    expect(csrfVerdict(request(), allowed)).toEqual({ ok: true });
  });

  it('сравниваем origin, а не строку целиком: путь и слэш в APP_URL помехой', () => {
    const urls = configuredOrigins({ APP_URL: `${OURS}/app/` });
    expect(csrfVerdict(request({ originHeader: OURS }), urls)).toEqual({ ok: true });
  });

  it('PUBLIC_URL разрешён наравне с APP_URL (туннель ngrok)', () => {
    const urls = configuredOrigins({ APP_URL: OURS, PUBLIC_URL: 'https://tunnel.ngrok-free.app' });
    expect(csrfVerdict(request({ originHeader: 'https://tunnel.ngrok-free.app' }), urls)).toEqual({ ok: true });
  });

  it('чужой Origin — 403 forbidden_origin', () => {
    expect(csrfVerdict(request({ originHeader: EVIL }), allowed)).toEqual({
      ok: false,
      reason: 'forbidden_origin',
    });
  });

  it('другой порт того же хоста — чужой origin', () => {
    expect(csrfVerdict(request({ originHeader: 'http://localhost:3001' }), allowed)).toMatchObject({
      ok: false,
    });
  });

  it('http вместо https — чужой origin', () => {
    const urls = configuredOrigins({ APP_URL: 'https://seoart.example.com' });
    expect(csrfVerdict(request({ originHeader: 'http://seoart.example.com' }), urls)).toMatchObject({
      ok: false,
    });
  });

  it('ни Origin, ни Referer — 403: происхождение неизвестно', () => {
    expect(csrfVerdict(request({ originHeader: null }), allowed)).toMatchObject({ ok: false });
  });

  it('Origin отсутствует, Referer наш — принимаем (fallback)', () => {
    expect(csrfVerdict(request({ originHeader: null, refererHeader: `${OURS}/app/projects` }), allowed)).toEqual({
      ok: true,
    });
  });

  it('Origin отсутствует, Referer чужой — 403', () => {
    expect(csrfVerdict(request({ originHeader: null, refererHeader: `${EVIL}/page` }), allowed)).toMatchObject({
      ok: false,
    });
  });

  it('Origin „null“ (sandbox) не спасается нашим Referer', () => {
    expect(csrfVerdict(request({ originHeader: 'null', refererHeader: OURS }), allowed)).toMatchObject({
      ok: false,
    });
  });

  it('метод в нижнем регистре всё равно проверяется', () => {
    expect(csrfVerdict(request({ method: 'delete', originHeader: null }), allowed)).toMatchObject({ ok: false });
  });

  it('PUT и PATCH проверяются так же, как POST', () => {
    for (const method of ['PUT', 'PATCH']) {
      expect(csrfVerdict(request({ method, originHeader: EVIL }), allowed)).toMatchObject({ ok: false });
    }
  });

  it('сам /api без Origin тоже под проверкой', () => {
    expect(csrfVerdict(request({ pathname: '/api', originHeader: null }), allowed)).toMatchObject({ ok: false });
  });

  it('пустой список разрешённых origins — запрет всего (кривое окружение не открывает API)', () => {
    expect(csrfVerdict(request({ originHeader: OURS }), [])).toMatchObject({ ok: false });
  });
});

describe('csrfVerdict — кого не проверяем', () => {
  const allowed = [OURS];

  it('без cookie сессии чужой Origin не причина для 403: вход, регистрация, сброс', () => {
    const anonymous = request({ originHeader: EVIL, hasSessionCookie: false });
    expect(csrfVerdict(anonymous, allowed)).toEqual({ ok: true });
  });

  it('GET с чужим Origin и сессией — не трогаем', () => {
    expect(csrfVerdict(request({ method: 'GET', originHeader: EVIL }), allowed)).toEqual({ ok: true });
  });

  it('HEAD и OPTIONS — не трогаем (preflight CORS вообще без Origin-сверки)', () => {
    for (const method of ['HEAD', 'OPTIONS']) {
      expect(csrfVerdict(request({ method, originHeader: null }), allowed)).toEqual({ ok: true });
    }
  });

  it('пути не из /api — не наша забота (их охраняет requireActor)', () => {
    expect(csrfVerdict(request({ pathname: '/app/projects', originHeader: EVIL }), allowed)).toEqual({ ok: true });
  });

  it('вебхук Stripe: чужой Origin сессии не помеха — там подпись HMAC', () => {
    const stripe = request({
      pathname: '/api/billing/webhook',
      originHeader: 'https://hooks.stripe.com',
      refererHeader: null,
    });
    expect(csrfVerdict(stripe, allowed)).toEqual({ ok: true });
  });

  it('публичный API v1 по ключу: Origin не сверяем (клиент — не браузер)', () => {
    for (const pathname of ['/api/v1', '/api/v1/articles', '/api/v1/articles/my-slug']) {
      expect(csrfVerdict(request({ pathname, originHeader: null, refererHeader: null }), allowed)).toEqual({
        ok: true,
      });
    }
  });
});
