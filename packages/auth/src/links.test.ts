import { afterEach, describe, expect, it, vi } from 'vitest';
import * as shared from '@seoart/shared';

import { passwordResetLink, verificationLink } from './links';

let envSpy: ReturnType<typeof vi.spyOn> | undefined;

/**
 * getEnv кэширует результат первого вызова. Тестам нужны разные значения
 * PUBLIC_URL на каждом it — шпигуем getEnv, чтобы links.ts видел нужный env.
 * Сбрасываем после каждого теста.
 */
function setEnv(APP_URL: string, PUBLIC_URL?: string) {
  envSpy?.mockRestore();
  envSpy = vi
    .spyOn(shared, 'getEnv')
    .mockReturnValue({ APP_URL, PUBLIC_URL } as unknown as ReturnType<typeof shared.getEnv>);
}

afterEach(() => {
  envSpy?.mockRestore();
  envSpy = undefined;
});

describe('verificationLink', () => {
  it('без origin берёт PUBLIC_URL', () => {
    setEnv('http://localhost:3000', 'https://e9c2-aaaa.ngrok-free.app');
    expect(verificationLink('tok')).toBe(
      'https://e9c2-aaaa.ngrok-free.app/verify?token=tok',
    );
  });

  it('без origin и без PUBLIC_URL берёт APP_URL', () => {
    setEnv('http://localhost:3000');
    expect(verificationLink('tok')).toBe('http://localhost:3000/verify?token=tok');
  });

  it('origin приоритетнее PUBLIC_URL', () => {
    setEnv('http://localhost:3000', 'https://e9c2-aaaa.ngrok-free.app');
    expect(verificationLink('tok', 'https://live.example.com')).toBe(
      'https://live.example.com/verify?token=tok',
    );
  });

  it('origin с завершающим слэшем не даёт //verify', () => {
    setEnv('http://localhost:3000');
    expect(verificationLink('tok', 'https://live.example.com/')).toBe(
      'https://live.example.com/verify?token=tok',
    );
  });
});

describe('passwordResetLink', () => {
  it('без origin берёт PUBLIC_URL', () => {
    setEnv('http://localhost:3000', 'https://e9c2-aaaa.ngrok-free.app');
    expect(passwordResetLink('tok')).toBe(
      'https://e9c2-aaaa.ngrok-free.app/reset-password?token=tok',
    );
  });

  it('origin приоритетнее PUBLIC_URL', () => {
    setEnv('http://localhost:3000', 'https://e9c2-aaaa.ngrok-free.app');
    expect(passwordResetLink('tok', 'https://live.example.com')).toBe(
      'https://live.example.com/reset-password?token=tok',
    );
  });
});
