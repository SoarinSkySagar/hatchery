import { createHash } from 'node:crypto';

export interface SourceItem {
  title: string;
  url: string;
  hash: string;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const decode = (s: string) =>
  s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
export const item = (title: string, url: string): SourceItem | null => {
  const t = decode(title).slice(0, 160);
  return t ? { title: t, url: url.slice(0, 300), hash: sha(`${t}\n${url}`) } : null;
};
const get = async (f: typeof fetch, url: string, headers: Record<string, string> = {}) => {
  const r = await f(url, { headers, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(String(r.status));
  return r;
};

/** Google News RSS for the last day (no key). Exported for the whale reader. */
export async function news(query: string, f: typeof fetch): Promise<SourceItem[]> {
  const r = await get(f, `https://news.google.com/rss/search?q=${encodeURIComponent(query + ' when:1d')}&hl=en-US&gl=US&ceid=US:en`);
  const xml = await r.text();
  return [...xml.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>/g)].map((m) => item(m[1]!, m[2]!)).filter((x): x is SourceItem => !!x);
}

async function hackerNews(query: string, f: typeof fetch): Promise<SourceItem[]> {
  const j = (await (await get(f, `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=8`)).json()) as { hits?: { title?: string; url?: string; objectID?: string }[] };
  return (j.hits ?? []).map((h) => item(h.title ?? '', h.url ?? `https://news.ycombinator.com/item?id=${h.objectID}`)).filter((x): x is SourceItem => !!x);
}

async function mastodon(query: string, f: typeof fetch): Promise<SourceItem[]> {
  const tag = (query.toLowerCase().match(/[a-z0-9]+/) ?? ['crypto'])[0]!;
  const j = (await (await get(f, `https://mastodon.social/api/v1/timelines/tag/${tag}?limit=8`)).json()) as { content?: string; url?: string }[];
  return j.map((p) => item(p.content ?? '', p.url ?? '')).filter((x): x is SourceItem => !!x);
}

/**
 * Read the outside world for one query. News: Google News RSS. Social: Hacker News and Mastodon public tag timelines
 * (no keys). A source that fails is skipped; if all fail the list is empty (never throws). The text returned is
 * untrusted: it goes only to the researcher's own model call, and only hashes leave the branch.
 */
export async function fetchSource(kind: 'news' | 'social', query: string, fetchImpl: typeof fetch = fetch): Promise<{ items: SourceItem[] }> {
  const readers = kind === 'news' ? [news] : [hackerNews, mastodon];
  const out: SourceItem[] = [];
  for (const read of readers) {
    try {
      out.push(...(await read(query, fetchImpl)));
    } catch {
      /* skip this source */
    }
  }
  return { items: out.slice(0, 12) };
}
