/**
 * Юнит-тесты формата `webhooks.secret`: круг шифрование → расшифровка,
 * чтение старых plain-значений и поведение, когда шифротекст не читается.
 *
 * Реальная БД не нужна — формат это только строка. Ключ подставляется явным
 * аргументом, а ветки «ключа нет в окружении» проверяются через `vi.stubEnv`
 * (после каждого теста окружение возвращается как было).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  WEBHOOK_SECRET_PREFIX,
  WebhookSecretError,
  generateWebhookSecret,
  isSealedWebhookSecret,
  openWebhookSecret,
  sealWebhookSecret,
} from './webhook-secret';

/** Детерминированный 32-байтовый ключ (hex — как `CREDENTIAL_ENCRYPTION_KEY`). */
const KEY_HEX = '11'.repeat(32);
const KEY = Buffer.from(KEY_HEX, 'hex');
const OTHER_KEY = Buffer.alloc(32, 0x99);
const BASE64_FIELD = /^[A-Za-z0-9+/]+={0,2}$/;

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Заменить в шифротексте один символ в середине — значение станет нечитаемым. */
function corruptCiphertext(stored: string): string {
  const parts = stored.split(':');
  const cipher = parts[3] ?? '';
  const index = Math.floor(cipher.length / 2);
  const replacement = cipher[index] === 'A' ? 'B' : 'A';
  parts[3] = `${cipher.slice(0, index)}${replacement}${cipher.slice(index + 1)}`;
  return parts.join(':');
}

describe('generateWebhookSecret', () => {
  it('64 hex-символа, значения не повторяются', () => {
    const first = generateWebhookSecret();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(generateWebhookSecret()).not.toBe(first);
  });

  it('сгенерированный секрет — не шифротекст, но проходит круг', () => {
    const plain = generateWebhookSecret();
    expect(isSealedWebhookSecret(plain)).toBe(false);
    expect(openWebhookSecret(sealWebhookSecret(plain, KEY), KEY)).toBe(plain);
  });
});

describe('sealWebhookSecret — формат колонки', () => {
  it('v1:<iv>:<authTag>:<ciphertext>, все части base64', () => {
    const stored = sealWebhookSecret('super-secret-value', KEY);
    expect(stored.startsWith(WEBHOOK_SECRET_PREFIX)).toBe(true);

    const parts = stored.split(':');
    expect(parts).toHaveLength(4);
    expect(BASE64_FIELD.test(parts[1] ?? '')).toBe(true);
    expect(BASE64_FIELD.test(parts[2] ?? '')).toBe(true);
    expect(BASE64_FIELD.test(parts[3] ?? '')).toBe(true);
  });

  it('open-текст секрета в значение не попадает', () => {
    const plain = 'do-not-store-me-in-the-clear';
    expect(sealWebhookSecret(plain, KEY)).not.toContain(plain);
  });

  it('одно и то же значение шифруется по-разному (случайный IV), оба читаются', () => {
    const first = sealWebhookSecret('same-input', KEY);
    const second = sealWebhookSecret('same-input', KEY);
    expect(first).not.toBe(second);
    expect(openWebhookSecret(first, KEY)).toBe('same-input');
    expect(openWebhookSecret(second, KEY)).toBe('same-input');
  });

  it('без явного ключа ключ берётся из окружения', () => {
    vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', KEY_HEX);
    expect(openWebhookSecret(sealWebhookSecret('from-env'), KEY)).toBe('from-env');
  });
});

describe('openWebhookSecret — старые и новые значения', () => {
  it('plain без префикса возвращается как есть', () => {
    const legacy = 'b0f94e0c8d6a4f1e9c2b7a5d3e1f0a9c8b7a6d5e4f3c2b1a0f9e8d7c6b5a4938';
    expect(isSealedWebhookSecret(legacy)).toBe(false);
    expect(openWebhookSecret(legacy)).toBe(legacy);
    expect(openWebhookSecret(legacy, KEY)).toBe(legacy);
  });

  it('старое plain-значение читается, когда ключа в окружении вообще нет', () => {
    vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', '');
    vi.stubEnv('SESSION_SECRET', '');
    expect(openWebhookSecret('legacy-plain-secret')).toBe('legacy-plain-secret');
  });

  it('ключ из окружения по умолчанию: v1-значение читается без явного ключа', () => {
    vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', KEY_HEX);
    expect(openWebhookSecret(sealWebhookSecret('round-trip', KEY))).toBe('round-trip');
  });

  it('чужой ключ → secret_unreadable, в сообщении нет секрета', () => {
    const stored = sealWebhookSecret('the-real-secret', KEY);
    let error: unknown;
    try {
      openWebhookSecret(stored, OTHER_KEY);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(WebhookSecretError);
    expect((error as WebhookSecretError).code).toBe('secret_unreadable');
    expect(String(error)).not.toContain('the-real-secret');
    expect(String(error)).not.toContain(stored);
  });

  it('испорченный шифротекст → secret_unreadable', () => {
    const stored = sealWebhookSecret('the-real-secret', KEY);
    const broken = corruptCiphertext(stored);
    expect(() => openWebhookSecret(broken, KEY)).toThrowError(WebhookSecretError);
    try {
      openWebhookSecret(broken, KEY);
    } catch (err) {
      expect((err as WebhookSecretError).code).toBe('secret_unreadable');
      expect(String(err)).not.toContain('the-real-secret');
    }
  });

  it.each([
    ['пусто после префикса', 'v1:'],
    ['не хватает полей', 'v1:YQ==:Yg=='],
    ['лишние поля', 'v1:YQ==:Yg==:Yw==:ZA=='],
    ['не base64', 'v1:@@@:Yg==:Yw=='],
  ])('битая форма (%s) → secret_unreadable', (_label, stored) => {
    try {
      openWebhookSecret(stored, KEY);
      expect.unreachable('ожидался WebhookSecretError');
    } catch (err) {
      expect(err).toBeInstanceOf(WebhookSecretError);
      expect((err as WebhookSecretError).code).toBe('secret_unreadable');
    }
  });

  it('ключа нет в окружении → secret_key_unavailable, а не исключение про SESSION_SECRET', () => {
    vi.stubEnv('CREDENTIAL_ENCRYPTION_KEY', '');
    vi.stubEnv('SESSION_SECRET', '');
    const stored = sealWebhookSecret('needs-a-key', KEY);
    try {
      openWebhookSecret(stored);
      expect.unreachable('ожидался WebhookSecretError');
    } catch (err) {
      expect(err).toBeInstanceOf(WebhookSecretError);
      expect((err as WebhookSecretError).code).toBe('secret_key_unavailable');
      expect(String(err)).not.toContain('needs-a-key');
    }
  });
});
