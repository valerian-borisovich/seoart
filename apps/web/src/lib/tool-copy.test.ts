import { describe, expect, it } from 'vitest';

import { customToolErrorText, toolStudioCopy } from './tool-copy';

describe('customToolErrorText', () => {
  it('переводит код ошибки расчёта в текст словаря', () => {
    const errors = toolStudioCopy.ru.errors;
    expect(customToolErrorText(errors, 'division_by_zero')).toBe(errors['division_by_zero']);
    expect(customToolErrorText(errors, 'field_not_number:rate')).toBe(errors['field_not_number']);
    expect(customToolErrorText(errors, 'syntax')).toBe(errors['syntax']);
  });

  it('для переполнения есть свой текст, а не общий', () => {
    const errors = toolStudioCopy.ru.errors;
    expect(customToolErrorText(errors, 'overflow')).toBe(errors['overflow']);
    expect(errors['overflow']).toBe('Результат слишком велик.');
    // Английский словарь не должен отставать от русского.
    expect(toolStudioCopy.en.errors['overflow']).not.toBe('');
  });

  it('для неизвестного кода отдаёт общий текст, а не сырой код', () => {
    const errors = toolStudioCopy.ru.errors;
    const text = customToolErrorText(errors, 'something_else');
    expect(text).toBe(errors['generic']);
    expect(text).not.toBe('something_else');
  });
});
