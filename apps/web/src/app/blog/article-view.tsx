/**
 * Текст готовой статьи на `/blog/<slug>` и `/news/<slug>`.
 *
 * Вёрстка одна на оба раздела — иначе две копии разъезжаются при первой же
 * правке; различаются только ссылка «назад» и тексты вокруг.
 *
 * Про `dangerouslySetInnerHTML`: HTML берём из `article_versions.html`, а его
 * делает пайплайн `markdownToHtml` (packages/agents/src/pipeline/markdownToHtml.ts) —
 * там весь исходный текст проходит через `escapeHtml`, теги добавляет только
 * сам рендерер (заголовки, списки, таблицы, ссылки). То есть в поле не бывает
 * чужого разметочного ввода: статья либо результат генерации, либо пустота.
 * Markdown — запасной вывод на случай версии без HTML.
 */

import Link from 'next/link';

import {
  formatPublicDate,
  formatReadingTime,
  type DateFormatCopy,
  type PublicArticle,
} from '@/lib/public-articles';

import './article-body.css';

export function ArticleView({
  article,
  copy,
  backHref,
  backLabel,
  noTextLabel,
}: {
  readonly article: PublicArticle;
  readonly copy: DateFormatCopy;
  readonly backHref: string;
  readonly backLabel: string;
  readonly noTextLabel: string;
}) {
  const date = formatPublicDate(article.publishedAt, copy);
  const readingTime = formatReadingTime(article.readingTime, copy);

  return (
    <div className="space-y-8">
      <Link
        href={backHref}
        className="inline-block text-control font-medium text-secondary underline underline-offset-2 hover:text-primary"
      >
        {`← ${backLabel}`}
      </Link>

      <header className="space-y-3">
        <h1 className="text-headline font-semibold tracking-tight">{article.headline}</h1>
        <div className="flex flex-wrap items-center gap-2 text-meta text-tertiary">
          <span>{date}</span>
          {readingTime !== null ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{readingTime}</span>
            </>
          ) : null}
        </div>
      </header>

      {article.html !== null && article.html !== '' ? (
        <article className="article-body" dangerouslySetInnerHTML={{ __html: article.html }} />
      ) : article.markdown !== null && article.markdown !== '' ? (
        <pre className="overflow-x-auto whitespace-pre-wrap rounded-card border border-subtle bg-surface-sunken p-6 font-mono text-item-body leading-relaxed text-primary">
          {article.markdown}
        </pre>
      ) : (
        <p className="rounded-card border border-dashed border-strong p-6 text-tertiary">
          {noTextLabel}
        </p>
      )}
    </div>
  );
}
