/**
 * Тесты генератора идей. Без сети, БД и ключей: все внешние миры — стабы
 * из `pipeline/testSupport.ts`.
 */

import { describe, expect, it } from 'vitest';
import type { CrawlArtifact } from '../pipeline/artifacts';
import { stubLlm, stubSerp, stubSuggest } from '../pipeline/testSupport';
import type { LlmIdea } from './responseSchema';
import { assertIdeaCount, llmIdeasSchema, minAcceptedCount } from './responseSchema';
import { collectCandidates } from './collect';
import { generateIdeas } from './generateIdeas';
import { normalizePhrase, phraseWordCount } from './normalize';
import { scorePriority } from './scoring';
import { AppError, IDEATION_TOKENS_PER_IDEA, LLM_MAX_OUTPUT_TOKENS } from '@seoart/shared';
import type { IdeationContext, IdeationDeps } from './types';

// ── Фикстуры ────────────────────────────────────────────────────────────────

const BASE_CRAWL: CrawlArtifact = {
  pages: [
    {
      url: 'https://example.ru/',
      path: '/',
      title: 'Мебельный магазин — диваны и кресла в Минске',
      description: 'Продаём диваны, кресла и стулья. Доставка по стране.',
      summary: 'Мы продаём мебель с 2010 года.',
      isKey: true,
    },
    {
      url: 'https://example.ru/divans',
      path: '/divans',
      title: 'Купить диван в Минске',
      description: 'Диваны от 2000 BYN. Гарантия 5 лет.',
      isKey: true,
    },
    {
      url: 'https://example.ru/blog/kak-vybrat-divan',
      path: '/blog/kak-vybrat-divan',
      title: 'Как выбрать диван: 7 правил',
      description: 'Размеры, наполнитель, механизм раскладки.',
      isKey: false,
    },
  ],
  brandSummary: 'Магазин мебели в Минске: диваны, кресла, стулья. Тон — дружелюбный, без пафоса.',
  sitemapUsed: true,
};

function ctx(over: Partial<IdeationContext> = {}): IdeationContext {
  return {
    siteUrl: 'https://example.ru/',
    projectName: 'Мебельный магазин',
    language: 'ru',
    crawl: BASE_CRAWL,
    ...over,
  };
}

function deps(
  llmAnswer: Parameters<typeof stubLlm>[0],
  over: Partial<IdeationDeps> = {},
): IdeationDeps {
  return {
    serp: stubSerp([
      { url: 'https://example.ru/', title: 'Мебельный магазин — диваны', snippet: 'Диваны в Минске от 2000 BYN.' },
      { url: 'https://blog.ru/divan', title: 'Как выбрать диван', snippet: '7 правил: размеры, наполнитель.' },
    ]),
    suggest: stubSuggest(['как выбрать диван', 'диван цена', 'диван купить минск']),
    llm: stubLlm(llmAnswer),
    ...over,
  };
}

/** Идея, которую модель вернёт. */
function idea(over: Partial<LlmIdea> = {}): LlmIdea {
  return {
    title: 'Как выбрать диван: 7 правил',
    angle: 'Размеры, наполнитель, механизм раскладки — по порядку.',
    keyword: 'как выбрать диван',
    intent: 'informational',
    ...over,
  };
}

/** Стаб модели, который всегда бросает переданную ошибку (429 и прочие). */
function llmFailsWith(error: AppError): Parameters<typeof stubLlm>[0] {
  return () => {
    throw error;
  };
}

/** Фразы кандидатов фикстуры — эталон «не выдумано» для fallback-идей. */
async function candidatePhrases(c: IdeationContext, d: IdeationDeps): Promise<Set<string>> {
  const candidates = await collectCandidates(c, d);
  return new Set(candidates.map((candidate) => candidate.phrase));
}

// ── Нормализация ────────────────────────────────────────────────────────────

describe('normalizePhrase', () => {
  it('превращает разный регистр, пунктуацию и стоп-слова в один ключ', () => {
    const a = normalizePhrase('Как выбрать диван, в 2026?', 'ru');
    const b = normalizePhrase('как выбрать диван 2026', 'ru');
    expect(a).toBe(b);
  });

  it('отбрасывает стоп-слова по языку', () => {
    const ru = normalizePhrase('как выбрать диван', 'ru');
    expect(ru).toBe('выбрать диван');
    const en = normalizePhrase('how to choose a sofa', 'en');
    expect(en).toBe('how choose sofa');
  });

  it('пустая фраза после чистки даёт пустую строку', () => {
    expect(normalizePhrase('???', 'ru')).toBe('');
    expect(normalizePhrase('и в на', 'ru')).toBe('');
  });
});

describe('phraseWordCount', () => {
  it('считает слова после нормализации', () => {
    expect(phraseWordCount('как выбрать диван', 'ru')).toBe(2);
    expect(phraseWordCount('divan', 'ru')).toBe(1);
  });
});

// ── Приоритет ───────────────────────────────────────────────────────────────

describe('scorePriority', () => {
  it('повышает приоритет за частоту', () => {
    const low = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 3, intent: 'informational' });
    const high = scorePriority({ occurrences: 3, inKeyPage: false, wordCount: 3, intent: 'informational' });
    expect(high).toBeGreaterThan(low);
  });

  it('даёт бонус за ключевую страницу', () => {
    const no = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 3, intent: 'informational' });
    const yes = scorePriority({ occurrences: 1, inKeyPage: true, wordCount: 3, intent: 'informational' });
    expect(yes).toBe(no + 10);
  });

  it('даёт бонус за длину 2–6 слов, не даёт за 1 и 7+', () => {
    const one = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 1, intent: 'informational' });
    const three = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 3, intent: 'informational' });
    const eight = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 8, intent: 'informational' });
    expect(three).toBe(one + 5);
    expect(three).toBe(eight + 5);
  });

  it('ранжирует интенты: transactional > commercial > navigational > informational', () => {
    const t = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 3, intent: 'transactional' });
    const c = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 3, intent: 'commercial' });
    const n = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 3, intent: 'navigational' });
    const i = scorePriority({ occurrences: 1, inKeyPage: false, wordCount: 3, intent: 'informational' });
    expect(t).toBeGreaterThan(c);
    expect(c).toBeGreaterThan(n);
    expect(n).toBeGreaterThan(i);
  });
});

// ── Сбор кандидатов ─────────────────────────────────────────────────────────

describe('collectCandidates', () => {
  it('собирает фразы из crawl, suggest и serp, дедуплицирует по нормализованной фразе', async () => {
    const d = deps(() => ({ object: { ideas: [] } }));
    const candidates = await collectCandidates(ctx(), d);
    // «как выбрать диван» из crawl и из suggest — один кандидат.
    const normalized = new Set(candidates.map((c) => c.normalized));
    expect(normalized.size).toBe(candidates.length);
    expect(candidates.some((c) => c.normalized === 'выбрать диван')).toBe(true);
  });

  it('отсекает уже существующие заголовки', async () => {
    const d = deps(() => ({ object: { ideas: [] } }));
    const withExisting = await collectCandidates(
      ctx({ existingTitles: ['Как выбрать диван: 7 правил'] }),
      d,
    );
    const normalized = new Set(withExisting.map((c) => c.normalized));
    expect(normalized.has('выбрать диван 7 правил')).toBe(false);
  });

  it('убирает слишком короткие (1 слово) и слишком длинные (7+) фразы', async () => {
    const d = deps(() => ({ object: { ideas: [] } }));
    const c = ctx({
      crawl: {
        ...BASE_CRAWL,
        pages: [
          { url: 'https://e.ru/1', path: '/1', title: 'Диван', description: '', isKey: false },
          {
            url: 'https://e.ru/2', path: '/2',
            title: 'Очень длинный заголовок, который точно больше шести слов и должен отлететь',
            description: '', isKey: false,
          },
        ],
      },
    });
    const candidates = await collectCandidates(c, d);
    for (const candidate of candidates) {
      const words = normalizePhrase(candidate.phrase, 'ru').split(' ').filter(Boolean).length;
      expect(words).toBeGreaterThanOrEqual(2);
      expect(words).toBeLessThanOrEqual(6);
    }
  });
});

// ── Валидация ответа модели ────────────────────────────────────────────────

describe('llmIdeasSchema', () => {
  it('принимает корректный ответ', () => {
    const data = { ideas: [idea()] };
    const parsed = llmIdeasSchema.parse(data);
    expect(parsed.ideas).toHaveLength(1);
  });

  it('отклоняет неизвестный intent', () => {
    const data = { ideas: [idea({ intent: 'spam' as never })] };
    expect(() => llmIdeasSchema.parse(data)).toThrowError(AppError);
  });

  it('отклоняет пустой список идей', () => {
    const data = { ideas: [] };
    expect(() => llmIdeasSchema.parse(data)).toThrowError(AppError);
  });

  it('assertIdeaCount принимает ровно столько и падает на недоборе ниже мягкого минимума', () => {
    expect(() => assertIdeaCount([idea()], 2)).toThrowError(AppError);
    expect(() => assertIdeaCount([idea(), idea()], 2)).not.toThrow();
  });

  it('assertIdeaCount принимает мягкий минимум: 15 из 25 — ок, 14 из 25 — ошибка', () => {
    const many = Array.from({ length: 15 }, () => idea());
    expect(() => assertIdeaCount(many, 25)).not.toThrow();
    const few = Array.from({ length: 14 }, () => idea());
    expect(() => assertIdeaCount(few, 25)).toThrowError(AppError);
  });

  it('minAcceptedCount: max(5, 60%), но не больше самого запроса', () => {
    expect(minAcceptedCount(25)).toBe(15);
    expect(minAcceptedCount(20)).toBe(12);
    expect(minAcceptedCount(9)).toBe(6);
    expect(minAcceptedCount(8)).toBe(5);
    expect(minAcceptedCount(3)).toBe(3);
  });
});

// ── generateIdeas ───────────────────────────────────────────────────────────

describe('generateIdeas', () => {
  it('возвращает ровно `count` идей, priority и source — из кандидатов', async () => {
    const ideas: LlmIdea[] = [
      idea(),
      idea({
        title: 'Купить диван в Минске',
        angle: 'Гарантия, доставка, цены от 2000 BYN.',
        keyword: 'диван купить минск',
        intent: 'transactional',
      }),
    ];
    const d = deps(() => ({ object: { ideas } }));
    const out = await generateIdeas(ctx({ count: 2 }), d);
    expect(out).toHaveLength(2);
    for (const c of out) {
      expect(c.priority).toBeGreaterThan(0);
      expect(['ddg', 'suggest', 'sitemap']).toContain(c.source);
      expect(['informational', 'commercial', 'transactional', 'navigational']).toContain(c.intent);
    }
  });

  it('выдуманный `keyword` в идею не попадает: при недоборе включается fallback', async () => {
    const d = deps(() => ({
      object: {
        ideas: [
          idea(),
          idea({ keyword: 'совсем новый выдуманный запрос', title: 'X', angle: 'Y' }),
        ],
      },
    }));
    // Модель вернула 2 идеи (просили 2), но одна с выдуманной фразой —
    // годных осталось меньше минимума, и генератор собирает план из
    // кандидатов. Выдуманная фраза наружу не выходит.
    const out = await generateIdeas(ctx({ count: 2 }), d);
    expect(out).toHaveLength(2);
    const phrases = await candidatePhrases(ctx({ count: 2 }), d);
    for (const item of out) {
      expect(phrases.has(item.keyword)).toBe(true);
    }
    expect(out.map((item) => item.keyword)).not.toContain('совсем новый выдуманный запрос');
  });

  it('модель вернула слишком мало идей — fallback на кандидатов, не ошибка', async () => {
    const d = deps(() => ({ object: { ideas: [idea()] } }));
    const out = await generateIdeas(ctx({ count: 5 }), d);
    expect(out).toHaveLength(5);
    for (const item of out) {
      expect(item.title.startsWith('Как выбрать: ')).toBe(true);
    }
  });

  it('кандидатов нет вообще → validation_error, модель не вызывается', async () => {
    const llm = stubLlm(() => {
      throw new AppError('rate_limited', 'до вызова дело не дошло');
    });
    const d: IdeationDeps = { serp: stubSerp([]), suggest: stubSuggest([]), llm };
    const c = ctx({
      crawl: {
        ...BASE_CRAWL,
        pages: [
          { url: 'https://e.ru/1', path: '/1', title: 'Диван', description: '', isKey: false },
        ],
      },
    });
    await expect(generateIdeas(c, d)).rejects.toMatchObject({ code: 'validation_error' });
    expect(llm.structuredCalls).toHaveLength(0);
  });

  it('проходит через стаб: `generateStructured` вызывается ровно один раз', async () => {
    const ideas: LlmIdea[] = [idea(), idea({ keyword: 'диван цена', title: 'Цены', angle: 'Сколько стоит' })];
    const d = deps(() => ({ object: { ideas } }));
    const llm = d.llm as ReturnType<typeof stubLlm>;
    await generateIdeas(ctx({ count: 2 }), d);
    expect(llm.structuredCalls).toHaveLength(1);
    expect(llm.textCalls).toHaveLength(0);
  });

  it('по умолчанию `count` = 25', async () => {
    // 25 идей из одного keyword — модель может повторить, это не важно:
    // схема не требует уникальности.
    const ideas: LlmIdea[] = Array.from({ length: 25 }, () => idea());
    const d = deps(() => ({ object: { ideas } }));
    const out = await generateIdeas(ctx(), d);
    expect(out).toHaveLength(25);
  });

  it('запрашивает идеи с явным потолком выхода', async () => {
    const ideas: LlmIdea[] = Array.from({ length: 25 }, () => idea());
    const d = deps(() => ({ object: { ideas } }));
    const llm = d.llm as ReturnType<typeof stubLlm>;

    await generateIdeas(ctx(), d);

    expect(llm.structuredCalls[0]?.maxTokens).toBe(LLM_MAX_OUTPUT_TOKENS.ideation);
  });

  it('потолок выхода растёт вместе с `count`', async () => {
    const ideas: LlmIdea[] = Array.from({ length: 30 }, () => idea());
    const d = deps(() => ({ object: { ideas } }));
    const llm = d.llm as ReturnType<typeof stubLlm>;

    await generateIdeas(ctx({ count: 30 }), d);

    expect(llm.structuredCalls[0]?.maxTokens).toBe(30 * IDEATION_TOKENS_PER_IDEA);
    expect(llm.structuredCalls[0]?.maxTokens).toBeGreaterThan(LLM_MAX_OUTPUT_TOKENS.ideation);
  });
});

// ── Fallback: контент-план без работающей модели ────────────────────────────

describe('generateIdeas: fallback на кандидатов при отказе модели', () => {
  it('429 (rate_limited) → детерминированные идеи из кандидатов, шаг не падает', async () => {
    const d = deps(
      llmFailsWith(new AppError('rate_limited', 'OpenRouter ограничил частоту запросов')),
    );
    const out = await generateIdeas(ctx({ count: 3 }), d);

    expect(out).toHaveLength(3);
    const phrases = await candidatePhrases(ctx({ count: 3 }), d);
    for (const item of out) {
      expect(phrases.has(item.keyword)).toBe(true);
      expect(item.title.startsWith('Как выбрать: ')).toBe(true);
      expect(item.intent).toBe('informational');
      expect(item.priority).toBeGreaterThan(0);
    }
    // Модель была вызвана одна попытка — fallback только после её отказа.
    expect((d.llm as ReturnType<typeof stubLlm>).structuredCalls).toHaveLength(1);
  });

  it('external_service_error (битый JSON шлюза) → те же детерминированные идеи', async () => {
    const d = deps(llmFailsWith(new AppError('external_service_error', 'OpenRouter недоступен')));
    const out = await generateIdeas(ctx({ count: 4 }), d);
    expect(out).toHaveLength(4);
    const phrases = await candidatePhrases(ctx({ count: 4 }), d);
    for (const item of out) {
      expect(phrases.has(item.keyword)).toBe(true);
    }
  });

  it('validation_error схемы ответа (неизвестный intent) → fallback, не ошибка шага', async () => {
    const d = deps(() => ({
      object: { ideas: [idea({ intent: 'spam' as never })] },
    }));
    const out = await generateIdeas(ctx({ count: 4 }), d);
    expect(out).toHaveLength(4);
    expect(out[0]?.title.startsWith('Как выбрать: ')).toBe(true);
  });

  it('короткий ответ модели (4 идеи из 25) → fallback на всех доступных кандидатов', async () => {
    const d = deps(() => ({ object: { ideas: [idea(), idea(), idea(), idea()] } }));
    const out = await generateIdeas(ctx(), d);
    // В фикстуре 12 кандидатов (6 из crawl + 3 из suggest + 3 новых из serp),
    // меньше запрошенных 25 —fallback отдаёт ровно их все.
    expect(out).toHaveLength(12);
    expect(out[0]?.title.startsWith('Как выбрать: ')).toBe(true);
  });

  it('короткий, но достаточный ответ модели (16 из 25) принимается без fallback', async () => {
    const modelIdeas: LlmIdea[] = Array.from({ length: 16 }, () =>
      idea({ title: 'Заголовок от модели', angle: 'Угол от модели.' }),
    );
    const d = deps(() => ({ object: { ideas: modelIdeas } }));
    const out = await generateIdeas(ctx(), d);
    expect(out).toHaveLength(16);
    expect(out[0]?.title).toBe('Заголовок от модели');
    expect(out[0]?.title.startsWith('Как выбрать: ')).toBe(false);
  });

  it('количество fallback-идей = min(requested, candidates.length)', async () => {
    const failing = () => deps(llmFailsWith(new AppError('rate_limited', '429')));
    const capped = await generateIdeas(ctx({ count: 100 }), failing());
    expect(capped).toHaveLength(12); // кандидатов в фикстуре меньше, чем просят
    const few = await generateIdeas(ctx({ count: 3 }), failing());
    expect(few).toHaveLength(3);
  });

  it('fallback: приоритет считается scoring и не растёт по списку', async () => {
    const d = deps(llmFailsWith(new AppError('rate_limited', '429')));
    const c = ctx({ count: 12 });
    const candidates = await collectCandidates(c, d);
    const expectedPriorities = candidates
      .map((x) =>
        scorePriority({
          occurrences: x.occurrences,
          inKeyPage: x.inKeyPage,
          wordCount: phraseWordCount(x.phrase, 'ru'),
          intent: 'informational',
        }),
      )
      .sort((a, b) => b - a);

    const out = await generateIdeas(c, d);
    expect(out.map((item) => item.priority)).toEqual(expectedPriorities);
  });

  it('fallback: source идеи — из её кандидата', async () => {
    const d = deps(llmFailsWith(new AppError('rate_limited', '429')));
    const c = ctx({ count: 12 });
    const candidates = await collectCandidates(c, d);
    const out = await generateIdeas(c, d);
    for (const item of out) {
      const candidate = candidates.find((x) => x.phrase === item.keyword);
      expect(candidate).toBeDefined();
      expect([...(candidate?.sources ?? [])]).toContain(item.source);
    }
  });

  it('fallback: язык ru даёт русские заголовки, en — английские', async () => {
    const ru = await generateIdeas(
      ctx({ language: 'ru', count: 2 }),
      deps(llmFailsWith(new AppError('rate_limited', '429'))),
    );
    expect(ru[0]?.title.startsWith('Как выбрать: ')).toBe(true);

    const en = await generateIdeas(
      ctx({ language: 'en', count: 2 }),
      deps(llmFailsWith(new AppError('rate_limited', '429'))),
    );
    expect(en[0]?.title.startsWith('How to choose: ')).toBe(true);
  });

  it('непочинимая ошибка модели (internal_error) не прячется за fallback', async () => {
    const d = deps(llmFailsWith(new AppError('internal_error', 'это наш баг')));
    await expect(generateIdeas(ctx({ count: 3 }), d)).rejects.toMatchObject({
      code: 'internal_error',
    });
  });
});
