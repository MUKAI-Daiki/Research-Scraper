import { UserFacingError } from '../lib/errors';
import { envPositiveInt } from '../lib/searchLimits';
import type { NormalizedSearchResult } from './xSearch';

export type NewsProvider = 'gnews' | 'newsdata';

const FETCH_TIMEOUT_MS = 15_000;

const NEWS_QUERY_MAX_LENGTH: Record<NewsProvider, number> = {
  gnews: 200,
  newsdata: 512,
};

interface NormalizedArticle {
  provider: NewsProvider;
  articleId: string;
  title: string;
  description: string;
  content: string;
  url: string;
  publishedAt: string | null;
  sourceName: string;
  sourceUrl: string;
  language: string;
  creators: string[];
  contentExpanded?: boolean;
}

interface NewsSearchOptions {
  apiKey: string;
  query: string;
  language: string;
  country: string;
  pageSize: number;
  maxPages: number;
  limit: number;
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function cleanMultilineText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function quoteTerm(term: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = term.replace(/[\u0000-\u001F\u007F"()]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? `"${cleaned}"` : '';
}

export function buildNewsQuery(
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
): string {
  const andTerms = queryAnd.map(quoteTerm).filter(Boolean);
  const orTerms = queryOr.map(quoteTerm).filter(Boolean);
  const notTerms = queryNot.map(quoteTerm).filter(Boolean);

  const parts: string[] = [];
  if (andTerms.length > 0) parts.push(andTerms.join(' AND '));
  if (orTerms.length > 0) {
    parts.push(orTerms.length === 1 ? orTerms[0] : `(${orTerms.join(' OR ')})`);
  }
  let q = parts.join(' AND ');
  if (!q) return '';
  for (const t of notTerms) q += ` NOT ${t}`;
  return q;
}

function toIsoDate(value: unknown, timezone?: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let s = value.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    const tz = typeof timezone === 'string' ? timezone.toUpperCase() : 'UTC';
    if (tz !== 'UTC') return null;
    s = `${s.replace(' ', 'T')}Z`;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toSearchResult(a: NormalizedArticle): NormalizedSearchResult {
  const body = /ONLY AVAILABLE IN/i.test(a.content) ? '' : a.content;
  let content = '';
  if (body && a.description) {
    content = body.includes(a.description) ? body : `${a.description}\n\n${body}`;
  } else {
    content = body || a.description || a.title;
  }

  return {
    source_type: 'news',
    title: a.title,
    content,
    url: a.url,
    author_name: a.sourceName,
    published_at: a.publishedAt,
    raw_metadata: {
      provider: a.provider,
      article_id: a.articleId,
      source_name: a.sourceName,
      source_url: a.sourceUrl,
      language: a.language,
      ...(typeof a.contentExpanded === 'boolean' ? { content_expanded: a.contentExpanded } : {}),
      ...(a.creators.length > 0 ? { creators: a.creators } : {}),
    },
  };
}

/**
 * GNews API 検索（API キーはトレース・ログ漏洩防止のため X-Api-Key ヘッダで送信する）。
 * アカデミック/有料プランでは `expand=content` で記事全文を取得し、未解放時は通常検索へフォールバックする。
 */
async function searchGNews(o: NewsSearchOptions): Promise<NormalizedArticle[]> {
  const out: NormalizedArticle[] = [];
  let expandContent = true;

  for (let page = 1; page <= o.maxPages && out.length < o.limit; page++) {
    const fetchPage = async (useExpand: boolean) => {
      const url = new URL('https://gnews.io/api/v4/search');
      url.searchParams.set('q', o.query);
      if (o.language) url.searchParams.set('lang', o.language);
      if (o.country) url.searchParams.set('country', o.country);
      url.searchParams.set('max', String(o.pageSize));
      url.searchParams.set('sortby', 'publishedAt');
      if (useExpand) url.searchParams.set('expand', 'content');
      if (page > 1) url.searchParams.set('page', String(page));

      return fetch(url.toString(), {
        headers: { 'X-Api-Key': o.apiKey },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    };

    let res = await fetchPage(expandContent);
    if (!res.ok && expandContent && page === 1 && (res.status === 400 || res.status === 403)) {
      const errBody = await res.text();
      console.warn(
        JSON.stringify({
          message: 'GNews expand=content unavailable; falling back to standard search',
          status: res.status,
          body: errBody.slice(0, 200),
        }),
      );
      expandContent = false;
      res = await fetchPage(false);
    }

    if (!res.ok) {
      const errText = await res.text();
      console.error(JSON.stringify({ message: 'GNews API error', status: res.status, page, body: errText.slice(0, 300) }));
      if (page > 1) break;
      throw new Error(`GNews API returned ${res.status}`);
    }

    const json = (await res.json()) as { articles?: Array<Record<string, unknown>> };
    const articles = Array.isArray(json.articles) ? json.articles : [];

    for (const a of articles) {
      const source = (a.source ?? {}) as Record<string, unknown>;
      out.push({
        provider: 'gnews',
        articleId: cleanText(a.id),
        title: cleanText(a.title),
        description: cleanMultilineText(a.description),
        content: cleanMultilineText(a.content),
        url: cleanText(a.url),
        publishedAt: toIsoDate(a.publishedAt),
        sourceName: cleanText(source.name),
        sourceUrl: cleanText(source.url),
        language: cleanText(a.lang),
        creators: [],
        contentExpanded: expandContent,
      });
    }
    if (articles.length < o.pageSize) break;
  }
  return out;
}

/**
 * NewsData.io 検索（予備。API キーは X-ACCESS-KEY ヘッダで送信する）。
 */
async function searchNewsData(o: NewsSearchOptions): Promise<NormalizedArticle[]> {
  const out: NormalizedArticle[] = [];
  let nextPage: string | null = null;
  for (let i = 0; i < o.maxPages && out.length < o.limit; i++) {
    const url = new URL('https://newsdata.io/api/1/latest');
    url.searchParams.set('q', o.query);
    if (o.language) url.searchParams.set('language', o.language);
    if (o.country) url.searchParams.set('country', o.country);
    url.searchParams.set('size', String(o.pageSize));
    if (nextPage) url.searchParams.set('page', nextPage);

    const res = await fetch(url.toString(), {
      headers: { 'X-ACCESS-KEY': o.apiKey },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;

    if (!res.ok || json?.status !== 'success') {
      console.error(JSON.stringify({ message: 'NewsData.io API error', status: res.status, page: i + 1 }));
      if (i > 0) break;
      throw new Error(`NewsData.io API returned ${res.status}`);
    }

    const articles = Array.isArray(json.results)
      ? (json.results as Array<Record<string, unknown>>)
      : [];
    for (const a of articles) {
      out.push({
        provider: 'newsdata',
        articleId: cleanText(a.article_id),
        title: cleanText(a.title),
        description: cleanText(a.description),
        content: cleanText(a.content),
        url: cleanText(a.link),
        publishedAt: toIsoDate(a.pubDate, a.pubDateTZ),
        sourceName: cleanText(a.source_name) || cleanText(a.source_id),
        sourceUrl: cleanText(a.source_url),
        language: cleanText(a.language),
        creators: Array.isArray(a.creator)
          ? a.creator.filter((c): c is string => typeof c === 'string')
          : [],
      });
    }
    nextPage = typeof json.nextPage === 'string' && json.nextPage ? json.nextPage : null;
    if (!nextPage) break;
  }
  return out;
}

function envOptional(raw: string | undefined, fallback: string): string {
  return raw === undefined ? fallback : raw.trim();
}

export async function searchNews(
  env: Pick<
    Env,
    'NEWS_PROVIDER' | 'NEWS_API_KEY' | 'NEWS_LANGUAGE' | 'NEWS_COUNTRY' | 'NEWS_PAGE_SIZE' | 'NEWS_MAX_PAGES'
  >,
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
  limit: number,
): Promise<{ provider: NewsProvider; results: NormalizedSearchResult[] }> {
  const providerRaw: string = (env.NEWS_PROVIDER ?? 'gnews').trim().toLowerCase();
  if (providerRaw !== 'gnews' && providerRaw !== 'newsdata') {
    throw new Error(`Unsupported NEWS_PROVIDER: ${providerRaw}`);
  }
  const provider: NewsProvider = providerRaw;
  const apiKey = env.NEWS_API_KEY;
  if (!apiKey) throw new Error('NEWS_API_KEY is not configured');

  const query = buildNewsQuery(queryAnd, queryOr, queryNot);
  if (!query) return { provider, results: [] };

  const maxLength = NEWS_QUERY_MAX_LENGTH[provider];
  if (query.length > maxLength) {
    throw new UserFacingError(
      `ニュース検索の条件が長すぎます（キーワード全体で約${maxLength}文字以内にしてください）`,
    );
  }

  const options: NewsSearchOptions = {
    apiKey,
    query,
    language: envOptional(env.NEWS_LANGUAGE, 'ja'),
    country: envOptional(env.NEWS_COUNTRY, 'jp'),
    pageSize: envPositiveInt(env.NEWS_PAGE_SIZE, 10),
    maxPages: envPositiveInt(env.NEWS_MAX_PAGES, 3),
    limit,
  };

  const articles = provider === 'gnews'
    ? await searchGNews(options)
    : await searchNewsData(options);

  const seen = new Set<string>();
  const results: NormalizedSearchResult[] = [];
  for (const a of articles) {
    if (!a.url || seen.has(a.url)) continue;
    seen.add(a.url);
    results.push(toSearchResult(a));
    if (results.length >= limit) break;
  }
  return { provider, results };
}
