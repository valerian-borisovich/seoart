/**
 * Пароли: bcrypt со стоимостью 12 (раздел 12 дизайна «Безопасность»).
 *
 * Проверка длины живёт отдельно от хеширования: технически bcrypt принимает
 * любой непустой пароль, а «не короче 10 символов» — правило приёма пароля от
 * человека, поэтому его вызывают регистрация и сброс.
 */

import { compare, hash as bcryptHash } from 'bcryptjs';
import { AppError, PASSWORD_MIN_LENGTH } from '@seoart/shared';

/** Стоимость bcrypt: 2^12 раундов. Медленно для перебора, терпимо для входа. */
export const BCRYPT_COST = 12;

/**
 * Верхняя граница пароля в байтах UTF-8.
 *
 * bcrypt читает из входа ровно первые 72 байта, а остальное отбрасывает молча.
 * Без ограничения «пароль из 100 символов» и «тот же пароль + ещё 28 символов»
 * дали бы один хеш: вход принимал бы не тот пароль, а смена пароля не
 * объясняла бы пользователю, почему это произошло. Поэтому длиннее 72 байт
 * пароль отклоняем на входе, а не тихо обрезаем.
 */
export const PASSWORD_MAX_BYTES = 72;

/**
 * Правила приёма пароля от человека: не короче минимума и не длиннее того,
 * что реально читает bcrypt. Бросает `validation_error`, чтобы форма могла
 * показать то же сообщение, что видит пользователь.
 */
export function assertPasswordPolicy(plain: string): void {
  if (Buffer.byteLength(plain, 'utf8') > PASSWORD_MAX_BYTES) {
    throw new AppError(
      'validation_error',
      `Пароль не должен быть длиннее ${PASSWORD_MAX_BYTES} байт — bcrypt учитывает только столько`,
      { details: { maxBytes: PASSWORD_MAX_BYTES } },
    );
  }

  if (plain.length >= PASSWORD_MIN_LENGTH) {
    return;
  }
  throw new AppError(
    'validation_error',
    `Пароль должен быть не короче ${PASSWORD_MIN_LENGTH} символов`,
    { details: { min: PASSWORD_MIN_LENGTH } },
  );
}

/** Хеширует пароль. В базу попадает только результат — сам пароль не храним. */
export async function hashPassword(plain: string): Promise<string> {
  return bcryptHash(plain, BCRYPT_COST);
}

/**
 * Проверяет пароль по хешу. Исключение bcrypt (битый хеш в строке) значит
 * только одно: пароль не подходит.
 */
export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await compare(plain, hash);
  } catch {
    return false;
  }
}
