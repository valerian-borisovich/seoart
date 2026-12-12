// eslint.config.mjs — единый ESLint-конфиг монорепо (flat config, ESLint 10).
//
// Конфиг один на репозиторий — как tsconfig.base.json: пакеты не заводят своих
// правил, иначе стиль разъедется. Бинарник eslint и плагины объявлены в
// корневом package.json, каждый пакет запускает `eslint .` из своей директории,
// а ESLint находит этот конфиг подъёмом по родительским каталогам.
//
// Правила без проверки типов: TypeScript 7 — нативный (Go) компилятор, его JS
// API недоступен, поэтому typescript-eslint работает через «side by side» —
// TypeScript 6 в собственном поддереве (см. overrides в pnpm-workspace.yaml).
// Типо-зависимые правила (no-floating-promises и подобные) сюда не включаем:
// они требуют projectService и отдельной сборки — решим, когда typescript-eslint
// поддержит TS 7 (issue 10940). Синтаксические правила при этом настоящие:
// парсер разбирает TS/TSX и ловит неиспользуемые переменные, пустые блоки и
// прочий мусор по всем файлам apps/ и packages/.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    name: 'seoart/ignores',
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/*.tsbuildinfo',
      'apps/web/.next/**',
      // Файл генерирует Next.js: он не наш код и не обязан нашим правилам.
      'apps/web/next-env.d.ts',
    ],
  },
  {
    name: 'seoart/typescript',
    files: ['apps/**/*.{ts,tsx,mts}', 'packages/**/*.{ts,tsx,mts}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      // Неиспользуемое — ошибка, но `_префикс` разрешён: так называют намеренно
      // не нужный аргумент (например `(job, _ctx)` в обработчике BullMQ).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
);
