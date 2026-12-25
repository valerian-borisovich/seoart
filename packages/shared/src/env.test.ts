import { describe, expect, it } from 'vitest';

import { parseEnv, type EnvSource } from './env';

/** Корректный набор: всё обязательное задано, defaults не проверяем в нем. */
const validEnv = (): EnvSource => ({
  DATABASE_URL: 'postgres://seobot:seobot_dev_password@postgres:5432/seobot',
  REDIS_URL: 'redis://redis:6379',
  SMTP_HOST: 'mailpit',
  MAIL_FROM: 'no-reply@example.com',
  APP_URL: 'http://localhost:3000',
  SESSION_SECRET: 'x'.repeat(32),
});

/** Собрать текст ошибки parseEnv: он и есть интерфейс для человека. */
function envError(source: EnvSource): string {
  try {
    parseEnv(source);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('parseEnv должен был бросить ошибку');
}

describe('parseEnv', () => {
  it('принимает корректное окружение и подставляет defaults', () => {
    const env = parseEnv(validEnv());

    expect(env.NODE_ENV).toBe('development');
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.SMTP_PORT).toBe(1025);
    expect(env.WEB_PORT).toBe(3000);
    expect(env.SMTP_USER).toBeUndefined();
    expect(env.DATABASE_URL).toContain('postgres://');
  });

  it('порт приводит к числу, пустую строку считает «не задано»', () => {
    const env = parseEnv({
      ...validEnv(),
      WEB_PORT: '8080',
      SMTP_USER: '',
      SMTP_PASSWORD: 'secret',
    });

    expect(env.WEB_PORT).toBe(8080);
    expect(env.SMTP_USER).toBeUndefined();
    expect(env.SMTP_PASSWORD).toBe('secret');
  });

  it('не принимает порт вне диапазона', () => {
    expect(envError({ ...validEnv(), WEB_PORT: '0' })).toContain(
      'WEB_PORT: порт должен быть больше 0',
    );
    expect(envError({ ...validEnv(), SMTP_PORT: '70000' })).toContain(
      'SMTP_PORT: порт должен быть меньше 65536',
    );
    expect(envError({ ...validEnv(), SMTP_PORT: 'smtp' })).toContain(
      'SMTP_PORT: ожидалось число',
    );
  });

  it('отсутствующую и пустую переменную называет «не задана», а не «неверная»', () => {
    expect(envError({ ...validEnv(), MAIL_FROM: '' })).toContain(
      'MAIL_FROM: переменная не задана',
    );
  });

  it('REDIS_URL опционален: web стартует без него, а воркер сам упадёт с внятной ошибкой', () => {
    const withoutRedis = { ...validEnv() };
    delete withoutRedis.REDIS_URL;

    expect(parseEnv(withoutRedis).REDIS_URL).toBeUndefined();
    expect(parseEnv({ ...validEnv(), REDIS_URL: '' }).REDIS_URL).toBeUndefined();
  });

  it('REDIS_URL кривым непустым значением отклоняет окружение', () => {
    expect(envError({ ...validEnv(), REDIS_URL: 'не-url' })).toContain(
      'REDIS_URL:',
    );
  });

  it('секрет короче 32 символов отклоняет с подсказкой', () => {
    expect(envError({ ...validEnv(), SESSION_SECRET: 'short' })).toContain(
      'SESSION_SECRET:',
    );
  });

  it('собирает все проблемы в одно сообщение со ссылкой на .env.example', () => {
    const message = envError({ NODE_ENV: 'stage', DATABASE_URL: 'не-url' });

    expect(message).toContain('NODE_ENV:');
    expect(message).toContain('DATABASE_URL:');
    expect(message).toContain('.env.example');
  });

  it('ключи провайдеров опциональны, а базы URL и хранилища имеют defaults', () => {
    const env = parseEnv(validEnv());

    expect(env.PUBLIC_URL).toBeUndefined();
    expect(env.LLM_PROVIDER).toBe('openrouter');
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENROUTER_MODEL_STRONG).toBeUndefined();
    expect(env.OPENROUTER_MODEL_FAST).toBeUndefined();
    expect(env.OPENAI_IMAGE_MODEL).toBeUndefined();
    expect(env.OPENROUTER_BASE_URL).toBe('https://openrouter.ai/api/v1');
    expect(env.STORAGE_DIR).toBe('/app/.storage');
  });

  it('пустая строка в ключе провайдера — «не задано», а не пустой ключ', () => {
    const env = parseEnv({
      ...validEnv(),
      OPENROUTER_API_KEY: '',
      OPENAI_API_KEY: '   ',
      STORAGE_DIR: '',
      OPENROUTER_BASE_URL: '',
      PUBLIC_URL: '',
    });

    expect(env.OPENROUTER_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.STORAGE_DIR).toBe('/app/.storage');
    expect(env.OPENROUTER_BASE_URL).toBe('https://openrouter.ai/api/v1');
    expect(env.PUBLIC_URL).toBeUndefined();
  });

  it('PUBLIC_URL принимается, если задан валидным URL', () => {
    const env = parseEnv({
      ...validEnv(),
      PUBLIC_URL: 'https://e9c2-aaaa.ngrok-free.app',
    });

    expect(env.PUBLIC_URL).toBe('https://e9c2-aaaa.ngrok-free.app');
  });

  it('PUBLIC_URL не принимает не-URL', () => {
    expect(envError({ ...validEnv(), PUBLIC_URL: 'не-url' })).toContain(
      'PUBLIC_URL: ожидался URL',
    );
  });

  it('значения провайдеров попадают в окружение как есть', () => {
    const env = parseEnv({
      ...validEnv(),
      OPENROUTER_API_KEY: 'sk-or-v1-test',
      OPENROUTER_BASE_URL: 'https://proxy.internal/v1',
      OPENROUTER_MODEL_STRONG: 'anthropic/claude-sonnet-4.5',
      OPENROUTER_MODEL_FAST: 'google/gemini-2.5-flash',
      OPENAI_API_KEY: 'sk-test',
      OPENAI_IMAGE_MODEL: 'gpt-image-1',
      STORAGE_DIR: '/var/data/storage',
    });

    expect(env.OPENROUTER_BASE_URL).toBe('https://proxy.internal/v1');
    expect(env.OPENROUTER_MODEL_FAST).toBe('google/gemini-2.5-flash');
    expect(env.STORAGE_DIR).toBe('/var/data/storage');
  });

  it('кривой URL шлюза не проходит проверку', () => {
    expect(envError({ ...validEnv(), OPENROUTER_BASE_URL: 'openrouter.ai' })).toContain(
      'OPENROUTER_BASE_URL: ожидался URL',
    );
  });

  it('LLM_PROVIDER по умолчанию openrouter, пустая строка — тоже дефолт', () => {
    expect(parseEnv({ ...validEnv(), LLM_PROVIDER: 'openrouter' }).LLM_PROVIDER).toBe('openrouter');
    expect(parseEnv({ ...validEnv(), LLM_PROVIDER: '' }).LLM_PROVIDER).toBe('openrouter');
    expect(parseEnv({ ...validEnv(), LLM_PROVIDER: '   ' }).LLM_PROVIDER).toBe('openrouter');
  });

  it('неизвестный LLM_PROVIDER отклоняет окружение с подсказкой', () => {
    expect(envError({ ...validEnv(), LLM_PROVIDER: 'anthropic' })).toContain(
      'LLM_PROVIDER: пока поддерживается только openrouter',
    );
  });

  it('модели из .env читаются без ключей провайдера', () => {
    const env = parseEnv({
      ...validEnv(),
      LLM_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: '',
      OPENAI_API_KEY: '',
      OPENROUTER_MODEL_STRONG: 'baidu/ernie-5.5-flash-preview:free',
      OPENROUTER_MODEL_FAST: 'particle-ai/particle-1:free',
    });

    expect(env.LLM_PROVIDER).toBe('openrouter');
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.OPENROUTER_MODEL_STRONG).toBe('baidu/ernie-5.5-flash-preview:free');
    expect(env.OPENROUTER_MODEL_FAST).toBe('particle-ai/particle-1:free');
  });

  it('CREDENTIAL_ENCRYPTION_KEY: корректный 64-hex принимается, кривой — ошибка, пустой/отсутствие — undefined', () => {
    const key = 'a'.repeat(64);
    expect(parseEnv({ ...validEnv(), CREDENTIAL_ENCRYPTION_KEY: key }).CREDENTIAL_ENCRYPTION_KEY).toBe(key);
    expect(parseEnv(validEnv()).CREDENTIAL_ENCRYPTION_KEY).toBeUndefined();
    expect(parseEnv({ ...validEnv(), CREDENTIAL_ENCRYPTION_KEY: '' }).CREDENTIAL_ENCRYPTION_KEY).toBeUndefined();
    expect(envError({ ...validEnv(), CREDENTIAL_ENCRYPTION_KEY: 'abc' })).toContain(
      'CREDENTIAL_ENCRYPTION_KEY: ожидалось 64 hex-символа',
    );
    expect(envError({ ...validEnv(), CREDENTIAL_ENCRYPTION_KEY: 'a'.repeat(63) })).toContain(
      'CREDENTIAL_ENCRYPTION_KEY:',
    );
  });

  it('production без CREDENTIAL_ENCRYPTION_KEY отклоняет окружение с именем переменной', () => {
    const message = envError({ ...validEnv(), NODE_ENV: 'production' });

    expect(message).toContain('CREDENTIAL_ENCRYPTION_KEY:');
    expect(message).toContain('production');
  });

  it('production с пустой строкой в ключе — та же ошибка: пустая строка значит «не задано»', () => {
    expect(envError({ ...validEnv(), NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: '' })).toContain(
      'CREDENTIAL_ENCRYPTION_KEY:',
    );
    expect(envError({ ...validEnv(), NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: '   ' })).toContain(
      'CREDENTIAL_ENCRYPTION_KEY:',
    );
  });

  it('production с валидным ключом проходит, а dev и test — как раньше, без ключа', () => {
    const key = 'a'.repeat(64);
    expect(parseEnv({ ...validEnv(), NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: key }).NODE_ENV).toBe(
      'production',
    );
    expect(parseEnv({ ...validEnv(), NODE_ENV: 'development' }).CREDENTIAL_ENCRYPTION_KEY).toBeUndefined();
    expect(parseEnv({ ...validEnv(), NODE_ENV: 'test' }).CREDENTIAL_ENCRYPTION_KEY).toBeUndefined();
  });

  it('production с кривым ключом ругается на формат, а не на отсутствие', () => {
    expect(envError({ ...validEnv(), NODE_ENV: 'production', CREDENTIAL_ENCRYPTION_KEY: 'abc' })).toContain(
      'CREDENTIAL_ENCRYPTION_KEY: ожидалось 64 hex-символа',
    );
  });

  it('SHOWCASE_ACCOUNT_ID: UUID аккаунта витрины принимается', () => {
    const account = '3f1a7f2c-8f0e-4c1b-9d2a-0b7c6d5e4f30';
    expect(parseEnv({ ...validEnv(), SHOWCASE_ACCOUNT_ID: account }).SHOWCASE_ACCOUNT_ID).toBe(
      account,
    );
  });

  it('SHOWCASE_ACCOUNT_ID: пустая строка и отсутствие — undefined (витрина пуста)', () => {
    expect(parseEnv(validEnv()).SHOWCASE_ACCOUNT_ID).toBeUndefined();
    expect(parseEnv({ ...validEnv(), SHOWCASE_ACCOUNT_ID: '' }).SHOWCASE_ACCOUNT_ID).toBeUndefined();
    expect(parseEnv({ ...validEnv(), SHOWCASE_ACCOUNT_ID: '   ' }).SHOWCASE_ACCOUNT_ID).toBeUndefined();
  });

  it('SHOWCASE_ACCOUNT_ID: не-UUID отклоняет окружение с именем переменной', () => {
    expect(envError({ ...validEnv(), SHOWCASE_ACCOUNT_ID: 'seoart' })).toContain(
      'SHOWCASE_ACCOUNT_ID: ожидался UUID аккаунта витрины',
    );
    expect(envError({ ...validEnv(), SHOWCASE_ACCOUNT_ID: '3f1a7f2c' })).toContain(
      'SHOWCASE_ACCOUNT_ID:',
    );
  });

  it('список fallback-моделей по умолчанию — проверенные бесплатные id', () => {
    const expected = ['recursive/flint-v1.0:free', 'nvidia/nemotron-3.5-super-vl:free'];

    expect(parseEnv(validEnv()).OPENROUTER_MODEL_FALLBACKS).toEqual(expected);
    // Пустая строка — «не задано» (общее соглашение .env), то есть тот же дефолт.
    expect(parseEnv({ ...validEnv(), OPENROUTER_MODEL_FALLBACKS: '' }).OPENROUTER_MODEL_FALLBACKS).toEqual(
      expected,
    );
  });

  it('список fallback-моделей режется по запятым, пробелы и пустые элементы отбрасываются', () => {
    const env = parseEnv({
      ...validEnv(),
      OPENROUTER_MODEL_FALLBACKS: ' a/one:free ,, b/two:free , ',
    });

    expect(env.OPENROUTER_MODEL_FALLBACKS).toEqual(['a/one:free', 'b/two:free']);
  });

  it('платный запасной по умолчанию — дешёвый deepseek, id публичный', () => {
    expect(parseEnv(validEnv()).OPENROUTER_PAID_FALLBACK).toBe('deepseek/deepseek-v4.1-flash-1017');
    // Пустая строка — «не задано» (соглашение .env), то есть тот же дефолт.
    expect(parseEnv({ ...validEnv(), OPENROUTER_PAID_FALLBACK: '' }).OPENROUTER_PAID_FALLBACK).toBe(
      'deepseek/deepseek-v4.1-flash-1017',
    );
  });

  it('платный запасной перезаписывается одной переменной', () => {
    const env = parseEnv({ ...validEnv(), OPENROUTER_PAID_FALLBACK: 'vendor/paid-model' });

    expect(env.OPENROUTER_PAID_FALLBACK).toBe('vendor/paid-model');
  });

  it('платный запасной не смешивается со списком бесплатных запасных', () => {
    const env = parseEnv({ ...validEnv(), OPENROUTER_PAID_FALLBACK: 'vendor/paid-model' });

    expect(env.OPENROUTER_MODEL_FALLBACKS).toEqual([
      'recursive/flint-v1.0:free',
      'nvidia/nemotron-3.5-super-vl:free',
    ]);
    expect(env.OPENROUTER_MODEL_FALLBACKS).not.toContain('vendor/paid-model');
  });
});
