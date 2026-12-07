export interface NormalizedSearchResult {
  source_type: 'twitter' | 'news';
  title: string;
  content: string;
  url: string;
  author_name: string;
  published_at: string | null;
  raw_metadata: Record<string, unknown>;
}

const X_MIN_RESULTS = 10;
const X_MAX_RESULTS = 100;
const FETCH_TIMEOUT_MS = 15_000;

/**
 * 制御文字とダブルクォートを除去し、検索演算子と誤認される空白・記号を含む語は引用符で囲む。
 */
function sanitizeXTerm(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001F\u007F"]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (/[\s:()\-|]/.test(cleaned)) {
    return `"${cleaned}"`;
  }
  return cleaned;
}

export function buildXQuery(
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
): string {
  const parts: string[] = [];
  const andTerms = queryAnd.map(sanitizeXTerm).filter(Boolean);
  const orTerms = queryOr.map(sanitizeXTerm).filter(Boolean);
  const notTerms = queryNot.map(sanitizeXTerm).filter(Boolean);

  if (andTerms.length > 0) parts.push(andTerms.join(' '));
  if (orTerms.length > 0) {
    parts.push(orTerms.length === 1 ? orTerms[0] : `(${orTerms.join(' OR ')})`);
  }
  for (const t of notTerms) parts.push(`-${t}`);
  parts.push('-is:retweet');

  const q = parts.join(' ');
  return q.length > 512 ? q.slice(0, 512) : q;
}

export async function searchTwitter(
  token: string | undefined,
  queryAnd: string[],
  queryOr: string[],
  queryNot: string[],
  limit: number,
): Promise<NormalizedSearchResult[]> {
  if (!token) throw new Error('X_BEARER_TOKEN is not configured');

  const query = buildXQuery(queryAnd, queryOr, queryNot);
  if (!query.replace(/-is:retweet/, '').trim()) return [];

  const maxResults = Math.min(Math.max(limit, X_MIN_RESULTS), X_MAX_RESULTS);

  const url = new URL('https://api.twitter.com/2/tweets/search/recent');
  url.searchParams.set('query', query);
  url.searchParams.set('max_results', String(maxResults));
  url.searchParams.set('tweet.fields', 'created_at,author_id,text,note_tweet,public_metrics');
  url.searchParams.set('expansions', 'author_id');
  url.searchParams.set('user.fields', 'name,username');

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    const text = await res.text();
    console.error(JSON.stringify({ message: 'X API error', status: res.status, body: text.slice(0, 300) }));
    throw new Error(`X API returned ${res.status}`);
  }

  const json = (await res.json()) as {
    data?: Array<Record<string, unknown>>;
    includes?: { users?: Array<{ id: string; name: string; username: string }> };
  };

  if (!json.data || !Array.isArray(json.data)) return [];

  const usersMap = new Map<string, { name: string; username: string }>();
  if (json.includes?.users) {
    for (const u of json.includes.users) {
      usersMap.set(u.id, { name: u.name, username: u.username });
    }
  }

  return json.data.slice(0, limit).map((tweet): NormalizedSearchResult => {
    const user = usersMap.get(tweet.author_id as string);
    const metrics = tweet.public_metrics as Record<string, number> | undefined;
    const noteTweet = tweet.note_tweet as { text?: unknown } | undefined;
    const noteText =
      noteTweet && typeof noteTweet.text === 'string' && noteTweet.text.length > 0
        ? noteTweet.text
        : '';
    const fullText = noteText || String(tweet.text ?? '');

    return {
      source_type: 'twitter',
      title: '',
      content: fullText,
      url: `https://x.com/${user?.username ?? 'i'}/status/${tweet.id}`,
      author_name: user
        ? `${user.name} (@${user.username})`
        : String(tweet.author_id ?? ''),
      published_at: (tweet.created_at as string) ?? null,
      raw_metadata: {
        tweet_id: tweet.id,
        is_note_tweet: Boolean(noteText),
        ...(metrics
          ? {
              retweets: metrics.retweet_count ?? 0,
              likes: metrics.like_count ?? 0,
              replies: metrics.reply_count ?? 0,
              quotes: metrics.quote_count ?? 0,
            }
          : {}),
      },
    };
  });
}
