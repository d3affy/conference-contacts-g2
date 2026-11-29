import { eventPageUrl } from './event-links.ts';
import { boundedBody } from './providers.ts';

const ENDPOINT = 'https://search.parallel.ai/mcp';
const MAX_BODY = 500_000;

type ParallelRow = { url?: unknown; full_content?: unknown; acquired_at?: unknown };
export function linkedinProfileUrl(input:unknown) {
  const href=typeof input==='string'?eventPageUrl(input):'';
  if(!href)return '';
  const url=new URL(href);
  const slug=/^\/in\/([a-z0-9_%.\-]{2,140})\/?$/i.exec(url.pathname)?.[1];
  return slug&&/^(?:www\.|[a-z]{2}\.)?linkedin\.com$/i.test(url.hostname)?
    'https://www.linkedin.com/in/'+slug.toLowerCase():'';
}

export async function parallelLinkedinPage(url: string, fetcher: typeof fetch, signal: AbortSignal): Promise<{ url: string; text: string; acquiredAt?: string } | undefined> {
  if (!url || linkedinProfileUrl(url) !== url) return;
  try {
    const response = await fetcher(ENDPOINT, {
      method: 'POST',
      redirect: 'error', signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'web_fetch', arguments: { urls: [url], allow_live_fetch: false, full_content: true } },
      }),
    });
    const payload = JSON.parse(await boundedBody(response, MAX_BODY)) as { jsonrpc?: unknown; id?: unknown; result?: { structuredContent?: { results?: ParallelRow[] }; isError?: unknown }; error?: unknown };
    if (payload.jsonrpc !== '2.0' || payload.id !== 1 || payload.error || !payload.result || payload.result.isError || !payload.result.structuredContent) return undefined;
    const rows = payload.result.structuredContent.results ?? [];
    const row = rows.find(candidate => linkedinProfileUrl(candidate?.url) === url);
    if (!row) return undefined;
    const text = typeof row.full_content === 'string' ? row.full_content : '';
    if (!text) return undefined;
    const acquiredAt = typeof row.acquired_at === 'string' && Number.isFinite(Date.parse(row.acquired_at)) ? new Date(row.acquired_at).toISOString() : undefined;
    return { url, text, ...(acquiredAt ? { acquiredAt } : {}) };
  } catch {
    return undefined;
  }
}
