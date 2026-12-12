/**
 * Статистика прошлых прогонов и прогноз затрат на новые статьи.
 *
 * Два разных вопроса — два разных набора правил:
 *
 *   1. «Сколько уже ушло?» — `GET /api/usage`. Суммируем `llm_calls` аккаунта
 *      за окно в днях: токены, деньги, число вызовов, разбиение по шагам,
 *      моделям и дням, плюс список статей-лидеров. Числа берутся из базы как
 *      есть: строка с бесплатной моделью стоит 0 USD, и это настоящие данные,
 *      а не округление — OpenRouter для моделей `:free` списывает ноль, и
 *      воркер пишет в `cost_usd` ровно этот ноль.
 *   2. «Сколько будут стоить N новых статей?» — `GET /api/usage/estimate`.
 *      Берём последние ≤20 УСПЕШНЫХ статей аккаунта (`status IN
 *      ready/published`) и считаем медиану по каждому шагу. Провальные статьи
 *      в выборку не попадают: их вызовы — цена сорванного прогона, по ней
 *      нельзя обещать клиенту стоимость готовой статьи. Медиана, а не среднее:
 *      один ретрай с десятикратным числом токенов сдвинул бы «среднюю» цену.
 *
 * Клиентская цена (`clientCostUsd`) в отчёте берётся из сохранённой колонки
 * `llm_calls.client_cost_usd`, а не пересчитывается на лету: строка, записанная
 * воркером с наценкой (`client_cost_usd > 0` или `markup_percent > 0`), стоит
 * столько, сколько ей записали, — смена `CLIENT_MARKUP_PERCENT` не переписывает
 * историю. Старые строки до миграции 0008 (обе колонки нулевые) считаются по
 * запасу `clientCostUsd(real, 20)` — см. `effectiveClientCostUsd`. В SQL для
 * этого сумма расщепляется на сохранённую часть (`client_cost_usd`) и legacy
 * часть (`legacy_cost_usd` — себестоимость строк без наценки), и правило
 * остаётся одним: `clientCostUsdFromParts`.
 *
 * Доллары прогноза считаются по публичной цене модели из OpenRouter
 * (`./model-prices`, запрос без ключа). Если цены нет — берём медиану
 * `cost_usd` из собственной истории, и это видно в ответе по `priceSource`.
 * Одно исключение принципиально: бесплатная модель (`:free`) стоит 0 всегда,
 * её историю деньгами не перекрываем — в старых строках `llm_calls` лежат
 * суммы, посчитанные ценой-запасом до того, как воркер начал писать реальные
 * нули.
 *
 * Разделение слоёв: всё, что считает токены и деньги, — чистые функции
 * (`buildUsageReport`, `buildEstimate`, `stepMedians`, `median`, `toByDay`,
 * …); SQL — только в функциях `fetch*`, куда вместо базы подставляют
 * заглушку; сеть — только `loadPriceTable`, и она инъективна. Поэтому тесты
 * не трогают ни базу, ни сеть.
 */

import { clientCostUsd, DEFAULT_CLIENT_MARKUP_PERCENT } from '@seoart/shared';

import type { SqlExecutor } from './billing';
import {
  costUsdFromPrice,
  isFreeModelId,
  isZeroPrice,
  loadPriceTable,
  priceOf,
  type FetchLike,
  type PriceTable,
} from './model-prices';

// ── Границы параметров ───────────────────────────────────────────────────────

/** Разрешённые окна статистики, дней. Меньше 7 — шум, больше 90 — другая история. */
export const USAGE_DAYS_ALLOWED = [7, 30, 90] as const;
export type UsageDays = (typeof USAGE_DAYS_ALLOWED)[number];

/** Окно по умолчанию: 30 дней — «последний месяц», самый частый вопрос. */
export const DEFAULT_USAGE_DAYS: UsageDays = 30;

/** Значение `project`, означающее «все мои проекты». */
export const ALL_PROJECTS = 'all';

/** Сколько последних успешных статей даёт выборку для медианы. */
export const SAMPLE_ARTICLES_MAX = 20;

/** Сколько будущих статей можно оценить одним запросом. */
export const ESTIMATE_ARTICLES_MIN = 1;
export const ESTIMATE_ARTICLES_MAX = 20;

/** Без параметра `articles` — прогноз на одну статью: `total` == `perArticle`. */
export const DEFAULT_ESTIMATE_ARTICLES = 1;

/** Сколько статей отдать в `articles` ответа статистики (лидеры по токенам). */
export const ARTICLES_LIST_LIMIT = 50;

/** Шаги пайплайна в порядке реального прохождения — для стабильной сортировки. */
export const STEP_ORDER: readonly string[] = [
  'crawl',
  'research',
  'outline',
  'write',
  'fact-check',
  'internal-links',
  'cover-image',
  'meta',
  'ideas',
];

/** Имя для шага, которого в записи нет (`llm_calls.step` допускает NULL). */
export const UNKNOWN_STEP = 'unknown';

// ── Формат ответа (контракт API) ─────────────────────────────────────────────

export interface UsagePeriod {
  readonly days: number;
  /** Начало окна, ISO-8601: полночь UTC сегодняшнего дня минус (days − 1). */
  readonly from: string;
  /** Конец окна — момент запроса. */
  readonly to: string;
}

export interface UsageTotals {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: сохранённая `client_cost_usd`, для старых строк — `costUsd` + 20%. */
  readonly clientCostUsd: number;
  readonly calls: number;
  /** Сколько разных статей затрагивали вызовы в окне. */
  readonly articles: number;
}

export interface UsageByStep {
  readonly step: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: сохранённая `client_cost_usd`, для старых строк — `costUsd` + 20%. */
  readonly clientCostUsd: number;
  readonly calls: number;
}

export interface UsageByModel {
  readonly model: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: сохранённая `client_cost_usd`, для старых строк — `costUsd` + 20%. */
  readonly clientCostUsd: number;
  readonly calls: number;
}

export interface UsageByDay {
  /** Дата в UTC, `YYYY-MM-DD`. */
  readonly date: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: сохранённая `client_cost_usd`, для старых строк — `costUsd` + 20%. */
  readonly clientCostUsd: number;
  readonly articles: number;
}

export interface UsageArticle {
  readonly id: string;
  /** Проект статьи: нужен ссылке `/app/projects/<projectId>/articles/<slug>`. */
  readonly projectId: string;
  readonly slug: string;
  readonly title: string;
  readonly projectName: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: сохранённая `client_cost_usd`, для старых строк — `costUsd` + 20%. */
  readonly clientCostUsd: number;
  /** ISO-8601 или `null`, если статья ещё не опубликована. */
  readonly publishedAt: string | null;
}

export interface UsageReport {
  readonly period: UsagePeriod;
  readonly totals: UsageTotals;
  readonly byStep: readonly UsageByStep[];
  readonly byModel: readonly UsageByModel[];
  /** Все дни окна, включая пустые: график не надо достраивать на клиенте. */
  readonly byDay: readonly UsageByDay[];
  readonly articles: readonly UsageArticle[];
}

export interface EstimatePerArticle {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: прогнозная `costUsd` + 20% сверху (в прогнозе сохранённых строк нет). */
  readonly clientCostUsd: number;
  /** Модель, которая даёт больше всего токенов в выборке (обычно `write`). */
  readonly model: string;
}

export interface EstimateTotal {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: прогнозная `costUsd` + 20% сверху (в прогнозе сохранённых строк нет). */
  readonly clientCostUsd: number;
}

export interface EstimateOneTime {
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Реальная стоимость (себестоимость), для админки. */
  readonly costUsd: number;
  /** Цена для клиента: прогнозная `costUsd` + 20% сверху (в прогнозе сохранённых строк нет). */
  readonly clientCostUsd: number;
}

export interface UsageEstimate {
  /** `history` — есть успешные статьи; `fallback` — справочные константы. */
  readonly basis: 'history' | 'fallback';
  readonly sampleSize: number;
  readonly perArticle: EstimatePerArticle;
  readonly total: EstimateTotal;
  /** Разовый вызов генерации идей при онбординге — в `total` не входит. */
  readonly oneTimeOnboarding: EstimateOneTime;
  readonly priceSource: 'openrouter' | 'history';
  /** Одна строка человеку: на чём основан прогноз и чем считались деньги. */
  readonly note: string;
}

// ── Разбор параметров ────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Целое из query-параметра: только цифры, пробелы по краям допустимы.
 * `30d`, `3.0`, `-30` — `null`: «почти число» в параметре отчёта — это
 * опечатка в ссылке, а не приглашение угадать намерение.
 */
function toIntParam(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,3}$/.test(text)) {
    return null;
  }
  return Number.parseInt(text, 10);
}

/**
 * Окно статистики: принимаем только 7 | 30 | 90.
 *
 * Пустое значение — «без выбора», отдаём `DEFAULT_USAGE_DAYS`. `14` или `abc`
 * — `null`: роут отвечает 400, а не подменяет запрос клиента «на ближайшее»,
 * иначе цифры на экране перестают соответствовать подписи.
 */
export function parseDaysParam(raw: string | null | undefined): UsageDays | null {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return DEFAULT_USAGE_DAYS;
  }
  const value = toIntParam(raw);
  if (value === null || !(USAGE_DAYS_ALLOWED as readonly number[]).includes(value)) {
    return null;
  }
  return value as UsageDays;
}

/**
 * Фильтр проекта: `all` / пусто — все проекты аккаунта, иначе uuid.
 *
 * Принадлежность проекта здесь не проверяем: право доступа решает
 * `WHERE account_id` внутри каждого запроса, а ответ «пусто» не выдаёт само
 * существование чужого проекта.
 */
export function parseProjectParam(
  raw: string | null | undefined,
): { readonly ok: true; readonly projectId: string | null } | { readonly ok: false } {
  const value = (raw ?? '').trim();
  if (value === '' || value === ALL_PROJECTS) {
    return { ok: true, projectId: null };
  }
  if (!UUID_RE.test(value)) {
    return { ok: false };
  }
  return { ok: true, projectId: value };
}

/**
 * Число будущих статей: целое 1..20. Пусто → 1.
 * `0`, `21`, `abc`, `3.5` — `null` (роут отвечает 400).
 */
export function parseArticlesParam(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw.trim() === '') {
    return DEFAULT_ESTIMATE_ARTICLES;
  }
  const value = toIntParam(raw);
  if (value === null || value < ESTIMATE_ARTICLES_MIN || value > ESTIMATE_ARTICLES_MAX) {
    return null;
  }
  return value;
}

// ── Окно и дни ───────────────────────────────────────────────────────────────

/**
 * Начало окна: полночь UTC дня, отстоящего от сегодняшнего на `days − 1`.
 * Так `days=7` означает «семь календарных дней UTC, включая сегодня», и в
 * `byDay` ровно 7 строк независимо от времени запроса.
 */
export function periodStart(now: Date, days: number): Date {
  const day = Math.max(1, Math.trunc(days));
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - (day - 1));
  return start;
}

/** Ключ дня в UTC (`YYYY-MM-DD`) или `null` для битого значения. */
export function utcDayKey(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

/** Ряд дат окна: от `from` включительно, `days` штук, по UTC. */
export function daySeries(from: Date, days: number): string[] {
  const count = Math.max(1, Math.trunc(days));
  const keys: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const day = new Date(from.getTime());
    day.setUTCDate(day.getUTCDate() + i);
    const key = utcDayKey(day);
    if (key !== null) {
      keys.push(key);
    }
  }
  return keys;
}

// ── Приведение значений из postgres.js ───────────────────────────────────────

/**
 * Число из значения postgres.js: `number`, строка numeric (`"0.180465"`),
 * `bigint` (`sum(integer)` приходит как int8), `null`. Мусор → 0: счётчики не
 * должны ронять отчёт. Деньги в базе лежат в сетке 6 знаков и по модулю меньше
 * `1e12`, то есть в пределах 2^53 — перевод в double точен до последнего цента.
 */
export function toNumber(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : 0;
  }
  if (typeof raw === 'bigint') {
    return Number(raw);
  }
  if (raw === null || raw === undefined) {
    return 0;
  }
  const value = Number(String(raw).trim());
  return Number.isFinite(value) ? value : 0;
}

/** Токены: целое ≥ 0 (в `integer` колонке отрицательного быть не может). */
export function toTokenCount(raw: unknown): number {
  return Math.max(0, Math.trunc(toNumber(raw)));
}

/** Микродоллар — целая единица денег: та же сетка, что у `numeric(12, 6)`. */
const MICRO = 1_000_000;

/**
 * Доллары → целые микродоллары. Нужно, чтобы сумма плавающих точек не
 * превращалась в `0.30000000000000004`: слагаем целые, делим один раз.
 */
export function usdToMicro(value: unknown): number {
  return Math.round(toNumber(value) * MICRO);
}

/** Микродоллары → USD; −0 приводим к 0, иначе в JSON появится «-0». */
export function microToUsd(value: number): number {
  const usd = Math.trunc(value) / MICRO;
  return usd === 0 ? 0 : usd;
}

/** Привести деньги из базы/расчёта к сетке 6 знаков без дрейфа. */
export function normalizeUsd(value: unknown): number {
  return microToUsd(usdToMicro(value));
}

/** Сумма денег без дрейфа плавающей точки. */
export function sumUsd(values: readonly number[]): number {
  let micro = 0;
  for (const value of values) {
    micro += usdToMicro(value);
  }
  return microToUsd(micro);
}

/**
 * Клиентская цена ОДНОЙ строки `llm_calls` — правило приоритета сохранённой
 * колонки, из него живёт весь отчёт:
 *
 *  - `client_cost_usd > 0` ИЛИ `markup_percent > 0` — строку записал воркер
 *    уже с наценкой (у free-модели сумма 0, но наценка записана — этого
 *    достаточно), берём сохранённое как есть: смена `CLIENT_MARKUP_PERCENT`
 *    не переписывает историю;
 *  - обе величины нулевые — строка до появления наценки (до миграции 0008),
 *    для неё считаем запасом `clientCostUsd(real, 20)`.
 */
export function effectiveClientCostUsd(
  storedUsd: unknown,
  realUsd: unknown,
  markupPercent: unknown,
): number {
  const stored = normalizeUsd(storedUsd);
  if (stored > 0 || toTokenCount(markupPercent) > 0) {
    return stored;
  }
  return clientCostUsd(normalizeUsd(realUsd), DEFAULT_CLIENT_MARKUP_PERCENT);
}

/**
 * Клиентская цена группы (итоги, шаг, модель, день, статья) по двум суммам:
 * сохранённая часть плюс фолбэк ×(1 + 20%) по legacy-себестоимости.
 *
 * SQL расщепляет сумму группы на `client_cost_usd` (что записал воркер) и
 * `legacy_cost_usd` (себестоимость старых строк без наценки), поэтому в
 * смешанной группе фолбэк начисляется только на legacy-часть — иначе новые
 * строки «съедали» бы вклад старых. Округление одно на группу.
 */
export function clientCostUsdFromParts(storedUsd: unknown, legacyUsd: unknown): number {
  const fallbackMicro = usdToMicro(
    clientCostUsd(normalizeUsd(legacyUsd), DEFAULT_CLIENT_MARKUP_PERCENT),
  );
  return microToUsd(usdToMicro(storedUsd) + fallbackMicro);
}

/**
 * Клиентская цена строки-агрегата: если SQL вернул расщепление
 * (`legacy_cost_usd`), складываем части; в строке, собранной вручную (тесты),
 * расщепления нет — применяем правило одной строки ко всей группе.
 */
function rowClientCostUsd(row: {
  readonly cost_usd: unknown;
  readonly client_cost_usd?: unknown;
  readonly markup_percent?: unknown;
  readonly legacy_cost_usd?: unknown;
}): number {
  if (row.legacy_cost_usd === undefined || row.legacy_cost_usd === null) {
    return effectiveClientCostUsd(row.client_cost_usd, row.cost_usd, row.markup_percent);
  }
  return clientCostUsdFromParts(row.client_cost_usd, row.legacy_cost_usd);
}

/**
 * Медиана: центральное значение (для чётного числа — среднее двух средних).
 * `null` для пустого набора: «нет данных» и «ноль» — разные ответы, и прогноз
 * на пустой выборке строится по константам, а не по нулям.
 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const at = (index: number): number => sorted[index] ?? 0;
  if (sorted.length % 2 === 1) {
    return at(middle);
  }
  return (at(middle - 1) + at(middle)) / 2;
}

/** Медиана токенов: целая и неотрицательная. */
export function medianTokens(values: readonly number[]): number {
  const value = median(values);
  return value === null ? 0 : Math.max(0, Math.round(value));
}

/** Позиция шага в эталонном порядке; неизвестный шаг — в конец. */
export function stepRank(step: string): number {
  const index = STEP_ORDER.indexOf(step);
  return index === -1 ? STEP_ORDER.length : index;
}

// ── Строки SQL и сборка отчёта ───────────────────────────────────────────────

/** Строка группировки (`GROUP BY step` или `GROUP BY model`). */
export interface GroupRow {
  readonly key: string;
  readonly prompt_tokens: unknown;
  readonly completion_tokens: unknown;
  readonly cost_usd: unknown;
  /** Сохранённая сумма `client_cost_usd`; отсутствие поля — строка собрана вручную. */
  readonly client_cost_usd?: unknown;
  /** Сумма `markup_percent`; нужна только ручным строкам без расщепления. */
  readonly markup_percent?: unknown;
  /** Себестоимость старых строк без наценки: SQL расщепляет сумму группы. */
  readonly legacy_cost_usd?: unknown;
  readonly calls: unknown;
}

/** Строка группировки по дням: день уже строкой `YYYY-MM-DD` из `to_char`. */
export interface DayGroupRow {
  readonly day: string;
  readonly prompt_tokens: unknown;
  readonly completion_tokens: unknown;
  readonly cost_usd: unknown;
  /** См. `GroupRow`: сохранённая клиентская сумма и legacy-часть. */
  readonly client_cost_usd?: unknown;
  readonly markup_percent?: unknown;
  readonly legacy_cost_usd?: unknown;
  readonly calls: unknown;
  readonly articles: unknown;
}

/** Строка итогов окна. */
export interface TotalsRow {
  readonly prompt_tokens: unknown;
  readonly completion_tokens: unknown;
  readonly cost_usd: unknown;
  /** См. `GroupRow`: сохранённая клиентская сумма и legacy-часть. */
  readonly client_cost_usd?: unknown;
  readonly markup_percent?: unknown;
  readonly legacy_cost_usd?: unknown;
  readonly calls: unknown;
  readonly articles: unknown;
}

/** Строка статьи-лидера. */
export interface ArticleRow {
  readonly id: string;
  readonly project_id: string;
  readonly slug: string;
  readonly title: string;
  readonly project_name: string;
  readonly prompt_tokens: unknown;
  readonly completion_tokens: unknown;
  readonly cost_usd: unknown;
  /** См. `GroupRow`: сохранённая клиентская сумма и legacy-часть. */
  readonly client_cost_usd?: unknown;
  readonly markup_percent?: unknown;
  readonly legacy_cost_usd?: unknown;
  readonly published_at: Date | string | null;
}

/** Итоги: `totalTokens` считаем из слагаемых, а не просим в базе; клиентская цена — из сохранённой колонки. */
export function toTotals(row: TotalsRow | undefined): UsageTotals {
  const promptTokens = toTokenCount(row?.prompt_tokens);
  const completionTokens = toTokenCount(row?.completion_tokens);
  const costUsd = normalizeUsd(row?.cost_usd);
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    costUsd,
    clientCostUsd: row === undefined ? 0 : rowClientCostUsd(row),
    calls: toTokenCount(row?.calls),
    articles: toTokenCount(row?.articles),
  };
}

/** Группировка по шагам: сначала порядок пайплайна, затем вес и имя. */
export function toByStep(rows: readonly GroupRow[]): UsageByStep[] {
  return rows
    .map((row) => ({
      step: row.key === '' ? UNKNOWN_STEP : row.key,
      promptTokens: toTokenCount(row.prompt_tokens),
      completionTokens: toTokenCount(row.completion_tokens),
      costUsd: normalizeUsd(row.cost_usd),
      clientCostUsd: rowClientCostUsd(row),
      calls: toTokenCount(row.calls),
    }))
    .sort(
      (a, b) =>
        stepRank(a.step) - stepRank(b.step) ||
        b.promptTokens +
          b.completionTokens -
          (a.promptTokens + a.completionTokens) ||
        a.step.localeCompare(b.step),
    );
}

/** Группировка по моделям: дороже (по токенам) — выше, далее по имени. */
export function toByModel(rows: readonly GroupRow[]): UsageByModel[] {
  return rows
    .map((row) => ({
      model: row.key,
      promptTokens: toTokenCount(row.prompt_tokens),
      completionTokens: toTokenCount(row.completion_tokens),
      costUsd: normalizeUsd(row.cost_usd),
      clientCostUsd: rowClientCostUsd(row),
      calls: toTokenCount(row.calls),
    }))
    .sort(
      (a, b) =>
        b.promptTokens +
          b.completionTokens -
          (a.promptTokens + a.completionTokens) ||
        a.model.localeCompare(b.model),
    );
}

/**
 * Группировка по дням с достройкой пустых дней.
 *
 * Пустые дни нужны, чтобы график за 30 дней не сжимался в три столбика:
 * «сегодня ничего не генерировали» — тоже данные. Дубликаты ключа (не должно
 * их быть, но SQL правят люди) складываются, дни вне окна отбрасываются.
 */
export function toByDay(rows: readonly DayGroupRow[], series: readonly string[]): UsageByDay[] {
  const buckets = new Map<
    string,
    { prompt: number; completion: number; micro: number; clientMicro: number; legacyMicro: number; articles: number }
  >();
  for (const key of series) {
    buckets.set(key, {
      prompt: 0,
      completion: 0,
      micro: 0,
      clientMicro: 0,
      legacyMicro: 0,
      articles: 0,
    });
  }

  for (const row of rows) {
    const key = utcDayKey(`${row.day}T00:00:00Z`);
    if (key === null) {
      continue;
    }
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      continue;
    }
    bucket.prompt += toTokenCount(row.prompt_tokens);
    bucket.completion += toTokenCount(row.completion_tokens);
    bucket.micro += usdToMicro(row.cost_usd);
    bucket.clientMicro += usdToMicro(row.client_cost_usd);
    // Расщепления нет (строка собрана вручную) — вся себестоимость идёт в legacy.
    bucket.legacyMicro += usdToMicro(row.legacy_cost_usd ?? row.cost_usd);
    bucket.articles += toTokenCount(row.articles);
  }

  return series.flatMap((key) => {
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      return [];
    }
    const fallbackMicro = usdToMicro(
      clientCostUsd(microToUsd(bucket.legacyMicro), DEFAULT_CLIENT_MARKUP_PERCENT),
    );
    return [
      {
        date: key,
        promptTokens: bucket.prompt,
        completionTokens: bucket.completion,
        costUsd: microToUsd(bucket.micro),
        clientCostUsd: microToUsd(bucket.clientMicro + fallbackMicro),
        articles: bucket.articles,
      },
    ];
  });
}

/** ISO-8601 из `Date` / строки; битое значение и `null` → `null`. */
export function isoOrNull(raw: Date | string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  const date = raw instanceof Date ? raw : new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Статья-лидер: snake_case строк → поля контракта, дата → ISO или `null`. */
export function toUsageArticle(row: ArticleRow): UsageArticle {
  return {
    id: row.id,
    projectId: row.project_id,
    slug: row.slug,
    title: row.title,
    projectName: row.project_name,
    promptTokens: toTokenCount(row.prompt_tokens),
    completionTokens: toTokenCount(row.completion_tokens),
    costUsd: normalizeUsd(row.cost_usd),
    clientCostUsd: rowClientCostUsd(row),
    publishedAt: isoOrNull(row.published_at),
  };
}

/** Всё, что нужно для ответа `/api/usage`, уже вынутое из базы. */
export interface UsageReportInput {
  readonly now: Date;
  readonly days: UsageDays;
  readonly totals: TotalsRow | undefined;
  readonly byStep: readonly GroupRow[];
  readonly byModel: readonly GroupRow[];
  readonly byDay: readonly DayGroupRow[];
  readonly articles: readonly ArticleRow[];
}

/** Чистая сборка контракта: к SQL отношения не имеет, тесты гоняют прямо по полям. */
export function buildUsageReport(input: UsageReportInput): UsageReport {
  const from = periodStart(input.now, input.days);
  return {
    period: { days: input.days, from: from.toISOString(), to: input.now.toISOString() },
    totals: toTotals(input.totals),
    byStep: toByStep(input.byStep),
    byModel: toByModel(input.byModel),
    byDay: toByDay(input.byDay, daySeries(from, input.days)),
    articles: input.articles.map(toUsageArticle),
  };
}

// ── Запросы к базе: статистика ───────────────────────────────────────────────

/**
 * Отчёт `/api/usage` целиком: итоги, шаги, модели, дни, лидеры.
 *
 * Пять запросов вместо одного — осознанно: у каждой группировки своя форма, а
 * `llm_calls` индексируется по `(account_id, created_at)`, поэтому даже окно
 * в 90 дней — это сотни строк. Условия окна во всех пяти повторяются
 * дословно: иначе «итог» и «по дням» разойдутся, и отчёт нельзя объяснить.
 *
 * Фильтр проекта — `($n::uuid IS NULL OR project_id = $n::uuid)`: текст
 * запроса от параметров не зависит, поэтому `.unsafe` не нужен вовсе, а
 * значения уходят только параметрами.
 *
 * Границы окна передаём ISO-строками, а не объектами `Date`: postgres.js
 * выбирает тип параметра через `x instanceof Date`, и в собранном бандле
 * (Turbopack, vitest-реалм) эта проверка не срабатывает — дата уезжает в
 * `Buffer.from(date)` с `TypeError`. Сервер приведёт `unknown`-параметр к
 * `timestamptz` сам, каст в запросе это фиксирует.
 */
export async function fetchUsageReport(
  sql: SqlExecutor,
  options: {
    readonly accountId: string;
    readonly projectId: string | null;
    readonly days: UsageDays;
    readonly now?: Date;
  },
): Promise<UsageReport> {
  const now = options.now ?? new Date();
  const from = periodStart(now, options.days);
  const accountId = options.accountId;
  const projectId = options.projectId;
  const fromIso = from.toISOString();
  const nowIso = now.toISOString();

  const totalsRows = await sql<TotalsRow>`
    SELECT coalesce(sum(l.prompt_tokens), 0)::bigint      AS prompt_tokens,
           coalesce(sum(l.completion_tokens), 0)::bigint  AS completion_tokens,
           coalesce(sum(l.cost_usd), 0)::numeric          AS cost_usd,
           coalesce(sum(l.client_cost_usd), 0)::numeric   AS client_cost_usd,
           coalesce(sum(CASE WHEN l.client_cost_usd > 0 OR l.markup_percent > 0
                             THEN 0 ELSE l.cost_usd END), 0)::numeric AS legacy_cost_usd,
           count(*)::int                                  AS calls,
           count(DISTINCT l.article_id)::int              AS articles
      FROM llm_calls l
     WHERE l.account_id = ${accountId}
       AND l.created_at >= ${fromIso}::timestamptz
       AND l.created_at < ${nowIso}::timestamptz
       AND (${projectId}::uuid IS NULL OR l.project_id = ${projectId}::uuid)
  `;

  const stepRows = await sql<GroupRow>`
    SELECT coalesce(l.step, '')                           AS key,
           sum(l.prompt_tokens)::bigint                   AS prompt_tokens,
           sum(l.completion_tokens)::bigint               AS completion_tokens,
           sum(l.cost_usd)::numeric                       AS cost_usd,
           sum(l.client_cost_usd)::numeric                AS client_cost_usd,
           sum(CASE WHEN l.client_cost_usd > 0 OR l.markup_percent > 0
                    THEN 0 ELSE l.cost_usd END)::numeric  AS legacy_cost_usd,
           count(*)::int                                  AS calls
      FROM llm_calls l
     WHERE l.account_id = ${accountId}
       AND l.created_at >= ${fromIso}::timestamptz
       AND l.created_at < ${nowIso}::timestamptz
       AND (${projectId}::uuid IS NULL OR l.project_id = ${projectId}::uuid)
     GROUP BY 1
  `;

  const modelRows = await sql<GroupRow>`
    SELECT l.model                                         AS key,
           sum(l.prompt_tokens)::bigint                   AS prompt_tokens,
           sum(l.completion_tokens)::bigint               AS completion_tokens,
           sum(l.cost_usd)::numeric                       AS cost_usd,
           sum(l.client_cost_usd)::numeric                AS client_cost_usd,
           sum(CASE WHEN l.client_cost_usd > 0 OR l.markup_percent > 0
                    THEN 0 ELSE l.cost_usd END)::numeric  AS legacy_cost_usd,
           count(*)::int                                  AS calls
      FROM llm_calls l
     WHERE l.account_id = ${accountId}
       AND l.created_at >= ${fromIso}::timestamptz
       AND l.created_at < ${nowIso}::timestamptz
       AND (${projectId}::uuid IS NULL OR l.project_id = ${projectId}::uuid)
     GROUP BY 1
  `;

  const dayRows = await sql<DayGroupRow>`
    SELECT to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
           sum(l.prompt_tokens)::bigint                   AS prompt_tokens,
           sum(l.completion_tokens)::bigint               AS completion_tokens,
           sum(l.cost_usd)::numeric                       AS cost_usd,
           sum(l.client_cost_usd)::numeric                AS client_cost_usd,
           sum(CASE WHEN l.client_cost_usd > 0 OR l.markup_percent > 0
                    THEN 0 ELSE l.cost_usd END)::numeric  AS legacy_cost_usd,
           count(DISTINCT l.article_id)::int              AS articles
      FROM llm_calls l
     WHERE l.account_id = ${accountId}
       AND l.created_at >= ${fromIso}::timestamptz
       AND l.created_at < ${nowIso}::timestamptz
       AND (${projectId}::uuid IS NULL OR l.project_id = ${projectId}::uuid)
     GROUP BY 1
  `;

  const articleRows = await sql<ArticleRow>`
    SELECT a.id,
           a.project_id,
           a.slug,
           a.title,
           p.name                                         AS project_name,
           sum(l.prompt_tokens)::bigint                   AS prompt_tokens,
           sum(l.completion_tokens)::bigint               AS completion_tokens,
           sum(l.cost_usd)::numeric                       AS cost_usd,
           sum(l.client_cost_usd)::numeric                AS client_cost_usd,
           sum(CASE WHEN l.client_cost_usd > 0 OR l.markup_percent > 0
                    THEN 0 ELSE l.cost_usd END)::numeric  AS legacy_cost_usd,
           a.published_at
      FROM llm_calls l
      JOIN articles a ON a.id = l.article_id
      JOIN projects p ON p.id = a.project_id
     WHERE l.account_id = ${accountId}
       AND l.created_at >= ${fromIso}::timestamptz
       AND l.created_at < ${nowIso}::timestamptz
       AND (${projectId}::uuid IS NULL OR l.project_id = ${projectId}::uuid)
     GROUP BY a.id, a.project_id, a.slug, a.title, p.name, a.published_at
     ORDER BY (sum(l.prompt_tokens) + sum(l.completion_tokens)) DESC, a.id
      LIMIT ${ARTICLES_LIST_LIMIT}
  `;

  return buildUsageReport({
    now,
    days: options.days,
    totals: totalsRows[0],
    byStep: stepRows,
    byModel: modelRows,
    byDay: dayRows,
    articles: articleRows,
  });
}

// ── Прогноз: выборка и медианы ───────────────────────────────────────────────

/**
 * Одна строка выборки — вызов модели одной УСПЕШНОЙ статьи. Провальные статьи
 * отсекает SQL (`ready`/`published`), поэтому в выборке нет токенов сорванных
 * прогонов.
 */
export interface EstimateSampleRow {
  readonly article_id: string;
  readonly step: string | null;
  readonly model: string;
  readonly prompt_tokens: unknown;
  readonly completion_tokens: unknown;
  readonly cost_usd: unknown;
}

/** Медиана по одному шагу: токены, деньги и модель, которой шаг делали. */
export interface StepMedian {
  readonly step: string;
  readonly model: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costUsd: number;
}

/**
 * Справочные константы для аккаунта без успешных статей (`basis: 'fallback'`).
 *
 * Числа не «с потолка»: это значения двух реальных прогонов dev-базы
 * (22 и 23 ноября 2026, статьи `2dd99c73…` и `6291ac3b…`, обе `ready`),
 * свёрнутые до «одна статья × один шаг» (у `crawl` в обоих прогонах по 8
 * вызовов):
 *   crawl       2296 / 6904 prompt, 1947 / 3074 completion
 *   outline     2700 / 3803, 5984 / 9416
 *   write       4660 / 5326, 20484 / 30335
 *   fact-check  3365 / 4365, 3065 / 5542
 *   meta        вызван только во втором прогоне: 1918 / 936
 * Деньги — `cost_usd` прогона 22 ноября; в прогоне 23 ноября модели были
 * бесплатные и стоимость равна 0: crawl 0.180465, outline 0.4893, write
 * 2.345025, fact-check 0.466125, meta 0.
 *
 * Сумма констант ≈ 18 628 prompt + 40 861 completion ≈ 59 500 токенов на
 * статью — тот же порядок, что у обоих реальных прогонов.
 *
 * Колонка `costUsd` — последний довод, и только для платной модели без цены
 * из прайса OpenRouter. Для моделей `:free` она не участвует: бесплатная
 * статья стоит 0 (см. `stepCost`), и эти досрочные консервативные суммы
 * нигде не должны всплыть как «цена статьи».
 */
export const FALLBACK_STEPS: readonly StepMedian[] = [
  {
    step: 'crawl',
    model: 'particle-ai/particle-1:free',
    promptTokens: 4600,
    completionTokens: 2511,
    costUsd: 0.180465,
  },
  {
    step: 'outline',
    model: 'baidu/ernie-5.5-flash-preview:free',
    promptTokens: 3252,
    completionTokens: 7700,
    costUsd: 0.4893,
  },
  {
    step: 'write',
    model: 'baidu/ernie-5.5-flash-preview:free',
    promptTokens: 4993,
    completionTokens: 25410,
    costUsd: 2.345025,
  },
  {
    step: 'fact-check',
    model: 'baidu/ernie-5.5-flash-preview:free',
    promptTokens: 3865,
    completionTokens: 4304,
    costUsd: 0.466125,
  },
  {
    step: 'meta',
    model: 'particle-ai/particle-1:free',
    promptTokens: 1918,
    completionTokens: 936,
    costUsd: 0,
  },
];

/**
 * `perArticle.model` при пустой истории: сильная модель пайплайна — на ней
 * `write`/`outline`/`fact-check`, то есть ~80% токенов статьи.
 */
export const FALLBACK_MODEL = 'baidu/ernie-5.5-flash-preview:free';

/**
 * Разовый вызов генерации идей (`generateIdeas`) при онбординге проекта.
 *
 * В `llm_calls` он не пишется (идеи — не статья), поэтому только константы:
 *  - completion = 6000 — это `LLM_MAX_OUTPUT_TOKENS.ideation`
 *    (`packages/shared/src/constants.ts`) ровно на типичные 25 идей:
 *    `IDEATION_TOKENS_PER_IDEA = 240` токена на идею;
 *  - prompt ≈ 9000 — системный промпт идеации + снимок сайта из `crawl`
 *    (профиль урезают до 4000 символов) + 25 ранжированных кандидатов;
 *  - модель — «быстрый» алиас (`fast`), тем же вызовом живёт `crawl`;
 *  - запасная стоимость 0.00363 USD = 9000 × 0.00000007 + 6000 × 0.0000005 —
 *    публичная цена `particle-ai/particle-1` за токен (0.07 / 0.50 за млн).
 *    Нужна она только если «быстрая» модель платная, а её цены в прайсе нет:
 *    для `:free` стоимость всегда 0 (см. `stepCost`).
 */
export const FALLBACK_ONBOARDING: EstimateOneTime & { readonly model: string } = {
  model: 'particle-ai/particle-1:free',
  promptTokens: 9000,
  completionTokens: 6000,
  costUsd: 0.00363,
  clientCostUsd: clientCostUsd(0.00363),
};

/** Шаги «быстрого» алиаса: по ним в истории ищем модель для онбординга. */
const FAST_MODEL_STEPS: readonly string[] = ['crawl', 'meta', 'research'];

/** Токены и модель одного шага одной статьи — промежуточная форма медианы. */
interface ArticleStepBucket {
  prompt: number;
  completion: number;
  micro: number;
  tokensByModel: Map<string, number>;
}

/** Модель с наибольшим числом токенов; при равенстве — по имени, ответ детерминирован. */
export function dominantModel(
  tokensByModel: ReadonlyMap<string, number> | Iterable<readonly [string, number]>,
  fallback: string,
): string {
  let best: string | null = null;
  let bestTokens = -1;
  for (const [model, tokens] of tokensByModel) {
    const better = tokens > bestTokens || (tokens === bestTokens && best !== null && model < best);
    if (!better) {
      continue;
    }
    best = model;
    bestTokens = tokens;
  }
  return best ?? fallback;
}

/** Сколько разных статей в выборке — это `sampleSize` ответа. */
export function sampleSize(rows: readonly EstimateSampleRow[]): number {
  return new Set(rows.map((row) => row.article_id)).size;
}

/** Токены по моделям всей выборки — для `perArticle.model`. */
export function tokensByModel(rows: readonly EstimateSampleRow[]): Map<string, number> {
  const tokens = new Map<string, number>();
  for (const row of rows) {
    const weight = toTokenCount(row.prompt_tokens) + toTokenCount(row.completion_tokens);
    tokens.set(row.model, (tokens.get(row.model) ?? 0) + weight);
  }
  return tokens;
}

/**
 * Вызовы, свёрнутые до «статья × шаг».
 *
 * Без этого шага медиана считалась бы по отдельным вызовам, и статья с восемью
 * вызовами `crawl` дала бы в прогноз один вызов вместо восьми.
 */
function bucketsByArticleStep(
  rows: readonly EstimateSampleRow[],
): Map<string, Map<string, ArticleStepBucket>> {
  const byArticle = new Map<string, Map<string, ArticleStepBucket>>();
  for (const row of rows) {
    const step = row.step ?? UNKNOWN_STEP;
    const steps = byArticle.get(row.article_id) ?? new Map<string, ArticleStepBucket>();
    const bucket =
      steps.get(step) ?? { prompt: 0, completion: 0, micro: 0, tokensByModel: new Map<string, number>() };
    const prompt = toTokenCount(row.prompt_tokens);
    const completion = toTokenCount(row.completion_tokens);
    bucket.prompt += prompt;
    bucket.completion += completion;
    bucket.micro += usdToMicro(row.cost_usd);
    bucket.tokensByModel.set(row.model, (bucket.tokensByModel.get(row.model) ?? 0) + prompt + completion);
    steps.set(step, bucket);
    byArticle.set(row.article_id, steps);
  }
  return byArticle;
}

/**
 * Медианы по шагам: для каждого шага — медиана токенов и денег по статьям.
 *
 * Модель шага — та, что съела больше токенов: если шаг делали с ретраем на
 * другой модели, именно она и формирует цену шага.
 */
export function stepMedians(rows: readonly EstimateSampleRow[]): StepMedian[] {
  const byArticle = bucketsByArticleStep(rows);
  const byStep = new Map<
    string,
    { prompt: number[]; completion: number[]; micro: number[]; tokensByModel: Map<string, number> }
  >();

  for (const steps of byArticle.values()) {
    for (const [step, bucket] of steps) {
      const acc =
        byStep.get(step) ??
        { prompt: [], completion: [], micro: [], tokensByModel: new Map<string, number>() };
      acc.prompt.push(bucket.prompt);
      acc.completion.push(bucket.completion);
      acc.micro.push(bucket.micro);
      for (const [model, tokens] of bucket.tokensByModel) {
        acc.tokensByModel.set(model, (acc.tokensByModel.get(model) ?? 0) + tokens);
      }
      byStep.set(step, acc);
    }
  }

  const medians: StepMedian[] = [];
  for (const [step, acc] of byStep) {
    medians.push({
      step,
      model: dominantModel(acc.tokensByModel, FALLBACK_MODEL),
      promptTokens: medianTokens(acc.prompt),
      completionTokens: medianTokens(acc.completion),
      costUsd: microToUsd(Math.round(medianNumber(acc.micro))),
    });
  }

  return medians.sort((a, b) => stepRank(a.step) - stepRank(b.step) || a.step.localeCompare(b.step));
}

/** Медиана целых микродолларов с округлением до целого (медиана чётной пары может быть .5). */
function medianNumber(values: readonly number[]): number {
  const value = median(values);
  return value === null ? 0 : Math.round(value);
}

/** Модель «быстрого» алиаса из истории (`crawl` → `meta` → `research`) или `null`. */
export function fastModelFromRows(rows: readonly EstimateSampleRow[]): string | null {
  for (const step of FAST_MODEL_STEPS) {
    const model = rows.find((row) => (row.step ?? UNKNOWN_STEP) === step)?.model;
    if (model !== undefined && model !== '') {
      return model;
    }
  }
  return null;
}

// ── Сборка прогноза ──────────────────────────────────────────────────────────

/** Всё, что нужно прогнозу: выборка, число статей и таблица цен (или `null`). */
export interface EstimateInput {
  readonly rows: readonly EstimateSampleRow[];
  readonly articles: number;
  readonly priceTable: PriceTable | null;
}

/** Откуда взялась стоимость одного шага прогноза. */
export type StepCostSource = 'openrouter' | 'free' | 'history';

/** Стоимость шага и её источник. */
export interface StepCost {
  readonly usd: number;
  readonly source: StepCostSource;
}

/**
 * Стоимость шага: прайс OpenRouter → бесплатный id модели → история.
 *
 * Порядок важен, и в нём весь смысл. Бесплатную модель нельзя оценивать по
 * деньгам из истории: в `llm_calls` до 23 ноября 2026 писались суммы,
 * посчитанные консервативной ценой-запасом (15/75 USD за млн токенов), и
 * статья из моделей `:free` выглядела бы как $3.48, хотя стоит ровно 0.
 * Суффикс `:free` — это цена OpenRouter, известная без сети, поэтому она
 * перекрывает и отсутствующий прайс.
 *
 * История остаётся последним доводом и только для платной модели, цены
 * которой нет: тогда берём медиану `cost_usd` этого же шага (не всей статьи),
 * а если и её нет — справочную константу.
 */
export function stepCost(step: StepMedian, priceTable: PriceTable | null): StepCost {
  const price = priceTable === null ? null : priceOf(priceTable, step.model);
  if (price !== null) {
    if (isZeroPrice(price)) {
      return { usd: 0, source: 'free' };
    }
    return { usd: costUsdFromPrice(step, price), source: 'openrouter' };
  }
  if (isFreeModelId(step.model)) {
    return { usd: 0, source: 'free' };
  }
  return { usd: step.costUsd, source: 'history' };
}

/** Границы числа статей держим здесь: `buildEstimate` вызывают и напрямую из тестов. */
export function clampArticles(value: unknown): number {
  const rounded = Math.trunc(toNumber(value));
  if (rounded < ESTIMATE_ARTICLES_MIN) {
    return ESTIMATE_ARTICLES_MIN;
  }
  return rounded > ESTIMATE_ARTICLES_MAX ? ESTIMATE_ARTICLES_MAX : rounded;
}

/**
 * Прогноз `N` будущих статей по выборке.
 *
 * Порядок мыслей:
 *   1. медианы шагов — из истории; если успешных статей нет, справочные
 *      константы `FALLBACK_STEPS`;
 *   2. деньги — по публичной цене OpenRouter каждой модели шага; цена 0 у
 *      моделей `:free` настоящая, и статья из бесплатных моделей стоит 0 USD;
 *   3. бесплатность видна и без прайса: id вида `…:free` даёт 0 всегда,
 *      историю деньгами не перекрываем;
 *   4. медиана `cost_usd` из истории — крайний довод, и только для платной
 *      модели без цены; `priceSource: 'history'` это и показывает;
 *   5. `total` = `perArticle × articles`; разовый онбординг считается
 *      отдельно: его платят один раз на проект, а не за каждую статью.
 */
export function buildEstimate(input: EstimateInput): UsageEstimate {
  const articles = clampArticles(input.articles);
  const count = sampleSize(input.rows);
  const basis: UsageEstimate['basis'] = count === 0 ? 'fallback' : 'history';
  const steps: readonly StepMedian[] = count === 0 ? FALLBACK_STEPS : stepMedians(input.rows);

  const promptTokens = steps.reduce((acc, step) => acc + step.promptTokens, 0);
  const completionTokens = steps.reduce((acc, step) => acc + step.completionTokens, 0);

  const costs = steps.map((step) => stepCost(step, input.priceTable));
  const perArticleCost = sumUsd(costs.map((cost) => cost.usd));
  const priceSource: UsageEstimate['priceSource'] = costs.some((cost) => cost.source === 'history')
    ? 'history'
    : 'openrouter';
  const freeSteps = costs.filter((cost) => cost.source === 'free').length;

  const model =
    count === 0 ? FALLBACK_MODEL : dominantModel(tokensByModel(input.rows), FALLBACK_MODEL);

  const perArticle: EstimatePerArticle = {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    costUsd: perArticleCost,
    clientCostUsd: clientCostUsd(perArticleCost),
    model,
  };

  const totalCostUsd = microToUsd(usdToMicro(perArticle.costUsd) * articles);

  return {
    basis,
    sampleSize: count,
    perArticle,
    total: {
      promptTokens: perArticle.promptTokens * articles,
      completionTokens: perArticle.completionTokens * articles,
      totalTokens: perArticle.totalTokens * articles,
      costUsd: totalCostUsd,
      clientCostUsd: clientCostUsd(totalCostUsd),
    },
    oneTimeOnboarding: buildOneTimeOnboarding(input, model),
    priceSource,
    note: estimateNote({ basis, sampleSize: count, articles, steps, priceSource, freeSteps }),
  };
}

/**
 * Разовый вызов генерации идей: токены справочные (шаг не пишется в
 * `llm_calls`), деньги — по той же лестнице, что и для статьи: цена модели из
 * прайса OpenRouter, затем бесплатный id (`:free` → 0), и лишь потом
 * запасная стоимость `FALLBACK_ONBOARDING` для платной модели без цены.
 */
function buildOneTimeOnboarding(input: EstimateInput, dominantModelId: string): EstimateOneTime {
  const model = fastModelFromRows(input.rows) ?? dominantModelId;
  const usage = {
    promptTokens: FALLBACK_ONBOARDING.promptTokens,
    completionTokens: FALLBACK_ONBOARDING.completionTokens,
  };
  const cost = stepCost({ step: 'ideas', model, ...usage, costUsd: FALLBACK_ONBOARDING.costUsd }, input.priceTable);
  return {
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    costUsd: cost.usd,
    clientCostUsd: clientCostUsd(cost.usd),
  };
}

/** Одна строка человеку: база прогноза, источник цен, бесплатные модели, объём. */
export function estimateNote(input: {
  readonly basis: UsageEstimate['basis'];
  readonly sampleSize: number;
  readonly articles: number;
  readonly steps: readonly StepMedian[];
  readonly priceSource: UsageEstimate['priceSource'];
  readonly freeSteps: number;
}): string {
  const plural = (value: number): string => `${value} article${value === 1 ? '' : 's'}`;
  const basis =
    input.basis === 'history'
      ? `median of ${plural(input.sampleSize)} with ${input.steps.length} logged steps`
      : 'no successful articles yet — reference values from logged runs';

  const total = input.steps.length;
  let price =
    input.priceSource === 'history'
      ? 'priced from your own history (no OpenRouter price for a paid model)'
      : 'priced at OpenRouter list price';
  if (total > 0 && input.freeSteps === total) {
    price = 'every model is free (:free) — cost is 0';
  } else if (input.freeSteps > 0) {
    price = `${price}; ${input.freeSteps} of ${total} steps are :free (cost 0)`;
  }

  return `${basis}; ${price}; ${plural(input.articles)} in total`;
}

/**
 * Прогноз `/api/usage/estimate`: выборка из базы + цены из OpenRouter.
 *
 * Сеть здесь одна и она опциональна: `loadPriceTable` возвращает `null` при
 * любом сбое, и прогноз остаётся корректным — просто с `priceSource: 'history'`.
 */
export async function fetchUsageEstimate(
  sql: SqlExecutor,
  options: {
    readonly accountId: string;
    readonly projectId: string | null;
    readonly articles: number;
    readonly fetchImpl?: FetchLike;
  },
): Promise<UsageEstimate> {
  const rows = await fetchEstimateSample(sql, {
    accountId: options.accountId,
    projectId: options.projectId,
  });
  const priceTable = await loadPriceTable(
    options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl },
  );
  return buildEstimate({ rows, articles: options.articles, priceTable });
}

/**
 * Выборка для прогноза: вызовы последних ≤20 успешных статей аккаунта.
 *
 * `status IN ('ready','published')` — это и есть «успешная статья»: провальные
 * (`failed`) и незавершённые (`planned`/`generating`/`review`) в медиану не
 * попадают, поэтому их токены и деньги не попадают и в ответ. Порядок — свежие
 * статьи первыми: цена модели и промпты меняются, старые прогоны менее
 * релевантны.
 */
export async function fetchEstimateSample(
  sql: SqlExecutor,
  options: { readonly accountId: string; readonly projectId: string | null },
): Promise<EstimateSampleRow[]> {
  return sql<EstimateSampleRow>`
    WITH recent AS (
      SELECT a.id
        FROM articles a
        JOIN projects p ON p.id = a.project_id
       WHERE p.account_id = ${options.accountId}
         AND a.status IN ('ready', 'published')
         AND (${options.projectId}::uuid IS NULL OR a.project_id = ${options.projectId}::uuid)
       ORDER BY coalesce(a.published_at, a.updated_at) DESC, a.id DESC
       LIMIT ${SAMPLE_ARTICLES_MAX}
    )
    SELECT l.article_id,
           l.step,
           l.model,
           l.prompt_tokens,
           l.completion_tokens,
           l.cost_usd
      FROM llm_calls l
      JOIN recent r ON r.id = l.article_id
     WHERE l.account_id = ${options.accountId}
  `;
}
