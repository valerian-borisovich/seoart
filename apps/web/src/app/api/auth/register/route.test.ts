/**
 * Тесты POST /api/auth/register: занятый email отвечает так же, как успешная
 * регистрация (пункт 6.3 аудита, «энумерация email»).
 *
 * Ни базы, ни почты нет: `registerAccount` и `requestPasswordReset` из
 * @seoart/auth — шпионы, `getDb` — заглушка. Смотрим на ответ ручки (статус,
 * редирект, тело) и на то, какое письмо она отправляет; сами правила
 * регистрации и отправка писем покрыты тестами в @seoart/auth.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { AppError } from '@seoart/shared';

const EMAIL = 'ivan@example.com';
const PASSWORD = 'Sup3rLongPassw0rd';

/** Успешный ответ `registerAccount`: по нему ручка собирает payload. */
const REGISTERED = {
  userId: 'user-1',
  accountId: 'account-1',
  referral: { status: 'none' },
};

const registerAccount = vi.hoisted(() =>
  vi.fn(async (_db: unknown, _input: unknown): Promise<unknown> => ({ ...REGISTERED })),
);

const requestPasswordReset = vi.hoisted(() =>
  vi.fn(async (_db: unknown, _email: unknown): Promise<void> => {}),
);

const dbStub = vi.hoisted(() => ({ marker: 'db-stub' }));

vi.mock('@seoart/auth', () => ({ registerAccount, requestPasswordReset }));
vi.mock('@seoart/db', () => ({ getDb: () => dbStub }));

const { POST } = await import('./route');

/** Форма как на `/register`: браузер ждёт redirect 303. */
function formRequest(email = EMAIL): NextRequest {
  return new NextRequest('http://localhost:3000/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, password: PASSWORD, accountName: 'Acme' }),
  });
}

/** Тот же запрос от API-клиента: вместо редиректа ждём JSON. */
function jsonRequest(email = EMAIL): NextRequest {
  return new NextRequest('http://localhost:3000/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
}

/** Статус + адрес редиректа — всё, что видит браузер по форме. */
async function redirectOf(response: Response): Promise<{ status: number; location: string | null }> {
  return { status: response.status, location: response.headers.get('location') };
}

beforeEach(() => {
  registerAccount.mockReset();
  registerAccount.mockResolvedValue({ ...REGISTERED });
  requestPasswordReset.mockReset();
  requestPasswordReset.mockResolvedValue(undefined);
});

describe('POST /api/auth/register — успех', () => {
  it('аккаунт создан: 303 на /login?registered=1, письмо со сбросом не нужно', async () => {
    const response = await POST(formRequest());

    expect(await redirectOf(response)).toEqual({
      status: 303,
      location: '/login?registered=1',
    });
    expect(registerAccount).toHaveBeenCalledTimes(1);
    expect(registerAccount.mock.calls[0]?.[0]).toBe(dbStub);
    expect(registerAccount.mock.calls[0]?.[1]).toEqual({
      email: EMAIL,
      password: PASSWORD,
      accountName: 'Acme',
      referralCode: undefined,
    });
    expect(requestPasswordReset).not.toHaveBeenCalled();
  });

  it('JSON-клиент получает тот же единый ответ { ok: true } — без id и прочих полей', async () => {
    const response = await POST(jsonRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});

describe('POST /api/auth/register — email уже занят', () => {
  beforeEach(() => {
    registerAccount.mockRejectedValue(new AppError('conflict', 'Аккаунт с таким email уже существует'));
  });

  it('браузер получает ровно тот же ответ, что при успешной регистрации', async () => {
    registerAccount.mockResolvedValueOnce({ ...REGISTERED });
    const success = await redirectOf(await POST(formRequest()));

    const taken = await redirectOf(await POST(formRequest()));

    expect(taken).toEqual(success);
    expect(taken).toEqual({ status: 303, location: '/login?registered=1' });
  });

  it('перед ответом уходит письмо со ссылкой смены пароля', async () => {
    await POST(formRequest());

    expect(requestPasswordReset).toHaveBeenCalledTimes(1);
    expect(requestPasswordReset.mock.calls[0]?.[0]).toBe(dbStub);
    expect(requestPasswordReset.mock.calls[0]?.[1]).toBe(EMAIL);
  });

  it('сбой почты не меняет ответ: тот же 303, что при успехе', async () => {
    requestPasswordReset.mockRejectedValue(new AppError('external_service_error', 'SMTP лёг'));
    // Ручка обязана залогировать сбой, но не показать его клиенту.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await POST(formRequest());

    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();

    expect(await redirectOf(response)).toEqual({
      status: 303,
      location: '/login?registered=1',
    });
  });

  it('JSON-клиент: ответ байт-в-байт совпадает с успехом — отличить занятый email нельзя', async () => {
    registerAccount.mockResolvedValueOnce({ ...REGISTERED });
    const success = await POST(jsonRequest());
    const successBody = (await success.json()) as Record<string, unknown>;

    const takenResponse = await POST(jsonRequest());
    const takenBody = (await takenResponse.json()) as Record<string, unknown>;

    expect(takenResponse.status).toBe(success.status);
    expect(takenBody).toEqual(successBody);
    expect(takenBody).toEqual({ ok: true });

    const serialised = JSON.stringify(takenBody).toLowerCase();
    expect(serialised).not.toContain('conflict');
    expect(serialised).not.toContain('существует');
  });
});

describe('POST /api/auth/register — прочие отказы как раньше', () => {
  it('кривые данные: 303 на /register?error=validation_error, письмо не отправляется', async () => {
    registerAccount.mockRejectedValue(new AppError('validation_error', 'Некорректные данные'));

    const response = await POST(formRequest());

    expect(await redirectOf(response)).toEqual({
      status: 303,
      location: '/register?error=validation_error',
    });
    expect(requestPasswordReset).not.toHaveBeenCalled();
  });

  it('JSON-клиент на кривые данные: 400 с кодом ошибки', async () => {
    registerAccount.mockRejectedValue(new AppError('validation_error', 'Некорректные данные'));

    const response = await POST(jsonRequest());

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: 'validation_error', message: 'Некорректные данные' },
    });
  });

  it('внутренняя ошибка: 303 на /register?error=internal_error, письма нет', async () => {
    registerAccount.mockRejectedValue(new Error('база легла'));

    const response = await POST(formRequest());

    expect(await redirectOf(response)).toEqual({
      status: 303,
      location: '/register?error=internal_error',
    });
    expect(requestPasswordReset).not.toHaveBeenCalled();
  });
});
