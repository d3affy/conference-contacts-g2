import { sourceUrl } from './evidence.ts';
import type { ResearchBudget } from './budget.ts';

export type ProviderHit = {url:string;title:string;text:string;date?:string};
export type XPost = ProviderHit & {id:string;handle:string;kind:'original'|'quote'|'repost'};
type Fetcher = typeof fetch;
const exaTools = ['web_search_exa','web_search_advanced_exa','web_fetch_exa'] as const;
type ExaTool = typeof exaTools[number];
const state = new Map<ExaTool,Record<string,unknown>>();

class ProviderHttpError extends Error {
  readonly status:number;
  readonly retryAfter:number;
  constructor(status:number,retryAfter:number) {
    super('Provider HTTP ' + status);
    this.status=status;
    this.retryAfter=retryAfter;
  }
}

function clean(value:unknown,limit:number) {
  return typeof value === 'string' ? value.replace(/\s+/g,' ').trim().slice(0,limit) : '';
}
function iso(value:unknown) {
  const parsed=typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

export async function boundedBody(response:Response,limit=1_000_000) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new ProviderHttpError(response.status,Number(response.headers.get('retry-after') ?? 0));
  }
  const stream=response.body?.getReader();
  if (!stream) throw Error('Provider body missing.');
  let size=0;
  const chunks:Uint8Array[]=[];
  for (;;) {
    const next=await stream.read();
    if (next.done) break;
    size+=next.value.byteLength;
    if(size>limit) { await stream.cancel();throw Error('Provider body too large.'); }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function post(data:unknown):XPost|undefined {
  if (!data || typeof data!=='object') return;
  const value=data as Record<string,any>;
  if (typeof value.id!=='string' || !/^\d{1,24}$/.test(value.id) || !/^[A-Za-z0-9_]{1,15}$/.test(value.author?.userName ?? '')) return;
  try {
    const url=new URL(value.url ?? value.twitterUrl);
    const handle=value.author.userName as string;
    if (url.protocol!=='https:' || url.username || url.password || url.port || !['x.com','twitter.com'].includes(url.hostname) ||
       !new RegExp('^/'+handle+'/status/'+value.id+'/?$','i').test(url.pathname)) return;
    const date=iso(value.createdAt);
    const text=clean(value.text,500);
    if(!date||!text) return;
    return {id:value.id,handle,url:'https://x.com/'+handle+'/status/'+value.id,date,title:handle,text,
      kind:value.retweeted_tweet?'repost':value.quoted_tweet?'quote':'original'};
  } catch { return; }
}

export function withinDomains(url:string,domains:string[]) {
  const name=new URL(url).hostname.toLowerCase();
  return !domains.length || domains.some(domain=>name===domain || name.endsWith('.'+domain));
}

function hit(data:Record<string,any>):ProviderHit|undefined {
  const url=sourceUrl(clean(data.url,1500));
  if (!url) return;
  return {url,title:clean(data.title,180),text:clean(data.text || data.highlights?.[0],600),date:iso(data.publishedDate ?? data.date)};
}
function parseExa(result:Record<string,any>):ProviderHit[] {
  const rows=result.structuredContent?.results ?? result.results;
  if (Array.isArray(rows)) return rows.flatMap(row=>hit(row) ?? []);
  const texts=Array.isArray(result.content) ? result.content.filter((item:any)=>typeof item?.text==='string').map((item:any)=>item.text as string) : [];
  return texts.flatMap(text=>{
    try {
      const parsed=JSON.parse(text);
      const results=Array.isArray(parsed)?parsed:parsed.results;
      if (Array.isArray(results)) return results.flatMap(row=>hit(row) ?? []);
    } catch { /* Exa can also return text records. */ }
    return text.split(/(?=^Title:\s)/m).flatMap(record=>{
      const url=/^URL:\s*(https:\/\/\S+)/m.exec(record)?.[1];
      if(!url) return [];
      return hit({url,title:/^Title:\s*(.*)/m.exec(record)?.[1],
        publishedDate:/^Published Date:\s*(.*)/m.exec(record)?.[1],text:/^(?:Text|Highlights):\s*([\s\S]+)/m.exec(record)?.[1]}) ?? [];
    });
  });
}

const mcpUrl = 'https://mcp.exa.ai/mcp?tools=' + exaTools.join(',');

async function exaRpc(fetcher:Fetcher,key:string,method:string,params:unknown,signal:AbortSignal,session?:string) {
  const response=await fetcher(mcpUrl,{method:'POST',redirect:'error',signal,headers:{
    'content-type':'application/json',accept:'application/json, text/event-stream','x-api-key':key,
    'mcp-protocol-version':'2025-03-26',...(session?{'mcp-session-id':session}:{}),
  },body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  const body=await boundedBody(response);
  const data = response.headers.get('content-type')?.startsWith('text/event-stream')
    ? body.split(/\r?\n/).find(line=>line.startsWith('data:'))?.slice(5).trim() ?? ''
    : body;
  const packet=JSON.parse(data) as {result?:Record<string,any>;error?:unknown};
  if(!packet.result || packet.error || packet.result.isError) throw Error('Exa MCP request failed.');
  return {result:packet.result,session:response.headers.get('mcp-session-id') ?? undefined};
}

async function exaBootstrap(fetcher:Fetcher,key:string,signal:AbortSignal) {
  const {session}=await exaRpc(fetcher,key,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'beforehi',version:'1'}},signal);
  if(session) {
    const result=await fetcher(mcpUrl,{method:'POST',redirect:'error',signal,headers:{
      'content-type':'application/json',accept:'application/json, text/event-stream','x-api-key':key,
      'mcp-session-id':session,'mcp-protocol-version':'2025-03-26',
    },body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});
    if(!result.ok) throw Error('Exa MCP session unavailable.');
    await result.body?.cancel();
  }
  const {result}=await exaRpc(fetcher,key,'tools/list',{},signal,session);
  if(!Array.isArray(result.tools)) throw Error('Exa MCP tool list missing.');
  for (const op of exaTools) {
    const tool=result.tools.find((item:any)=>item?.name===op);
    if(tool?.inputSchema?.type==='object'&&tool.inputSchema?.properties) state.set(op,tool.inputSchema.properties);
  }
  return session;
}

type ReadScope = {
  purpose:'public_professional'|'public_event'; subject:string; organization?:string; handle?:string;
  domains:string[]; from?:string; to?:string; registry?:{provider:'gleif'|'sec';id:string};
  publicQuery?:string; directPost?:{id:string;handle:string};
};
type ToolResult = {status:'ok'|'policy_blocked'|'quota_exhausted_or_unavailable'|'empty';items:unknown[]};

const validDate=(text?:string)=>text && /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(Date.parse(text)) ? text : undefined;
function quoted(value:string) {return '"' + clean(value,115).replace(/[^\p{L}\p{M}\p{N}\s&.,-]/gu,'') + '"';}

export class EvidenceGateway {
  private readonly sources=new Map<string,ProviderHit>();
  private readonly posts=new Map<string,XPost>();
  private readonly permitted:ReadScope;
  private readonly budget:Pick<ResearchBudget,'call'>;
  private readonly keys:{exa?:string;getx?:string};
  private readonly fetcher:Fetcher;
  private exaSession?: Promise<string|undefined>;
  private cursor?:string;
  private searched=false;

  constructor(scope:ReadScope,budget:Pick<ResearchBudget,'call'>, keys:{exa?:string;getx?:string},fetcher=fetch) {
    this.permitted=scope;this.budget=budget;this.keys=keys;this.fetcher=fetcher;
  }

  async invoke(name:string,input:unknown):Promise<ToolResult> {
    const args = input!==null && typeof input==='object' && !Array.isArray(input) ? input as Record<string,unknown> : {};
    const deny = {status:'policy_blocked',items:[]} as const;
    if (name==='getxapi_search_posts') {
      if (!this.permitted.handle && this.permitted.purpose!=='public_event' && !this.permitted.publicQuery) return {...deny,items:[]};
      return this.xSearch(args.next===true);
    }
    if(name==='getxapi_read_post') {
      if(typeof args.id!=='string'||(!this.posts.has(args.id)&&args.id!==this.permitted.directPost?.id)) return {...deny,items:[]};
      return this.xRead(args.id);
    }
    if(name==='exa_search_web') return this.exaSearch();
    if(name==='fetch_evidence') {
      if(typeof args.url!=='string'||!this.sources.has(args.url)) return {...deny,items:[]};
      return this.exaFetch(args.url);
    }
    if(name==='lookup_company_registry'&&this.permitted.registry) return this.readRegistry();
    return {...deny,items:[]};
  }

  private result<T>(items:T[]|undefined):ToolResult {
    return {status:items===undefined?'quota_exhausted_or_unavailable':items.length?'ok':'empty',items:items ?? []};
  }

  private async xSearch(next:boolean):Promise<ToolResult> {
    const key=this.keys.getx;
    if (!key || ((!next && this.searched) || (next && !this.cursor))) return this.result(undefined);
    const {subject,handle,from,to}=this.permitted;
    const pieces=[(this.permitted.publicQuery || subject) ? quoted(this.permitted.publicQuery || subject) : ''];
    if(handle && /^[A-Za-z0-9_]{1,15}$/.test(handle)) pieces.push('from:'+handle);
    if(validDate(from)) pieces.push('since:'+from);
    if(validDate(to)) pieces.push('until:'+to);
    const previous=next?this.cursor:undefined;
    const url=new URL('https://api.getxapi.com/twitter/tweet/advanced_search_v2');
    url.search=new URLSearchParams({q:pieces.filter(Boolean).join(' '),product:'Latest',...(previous?{cursor:previous}:{})}).toString();
    this.searched=true;
    const items=await this.budget.call('getxapi',1500,'getxapi-v2-2026-11',async signal=>{
      const response=await this.fetcher(url,{redirect:'error',signal,headers:{Authorization:'Bearer '+key}});
      const data=JSON.parse(await boundedBody(response)) as {tweets?:unknown[];has_more?:boolean;next_cursor?:string};
      if(!Array.isArray(data.tweets)) throw Error('Invalid post search response.');
      this.cursor=data.has_more && typeof data.next_cursor==='string' && data.next_cursor!==previous && data.next_cursor.length<250 ? data.next_cursor : undefined;
      return data.tweets.slice(0,20).flatMap(raw=>{
        const item=post(raw);
        if(!item || this.posts.has(item.id) || (handle && item.handle.toLowerCase()!==handle.toLowerCase())) return [];
        this.posts.set(item.id,item);
        return [item];
      });
    },()=>1500);
    return this.result(items);
  }

  private async xRead(id:string) {
    const key=this.keys.getx;
    if(!key) return this.result(undefined);
    const items=await this.budget.call('getxapi',1000,'getxapi-detail-2026-11',async signal=>{
      const response=await this.fetcher('https://api.getxapi.com/twitter/tweet/detail?id='+id,{redirect:'error',signal,headers:{Authorization:'Bearer '+key}});
      const item=post(JSON.parse(await boundedBody(response)).data);
      const expected=this.permitted.directPost?.id===id ? this.permitted.directPost.handle : this.posts.get(id)?.handle;
      if(!item || item.id!==id || (expected && item.handle.toLowerCase()!==expected.toLowerCase())) throw Error('Invalid post detail response.');
      return [item];
    },()=>1000);
    return this.result(items);
  }

  private async exaSearch() {
    const key=this.keys.exa;
    if(!key) return this.result(undefined);
    const query=this.permitted.publicQuery ?? [quoted(this.permitted.subject),this.permitted.organization ? quoted(this.permitted.organization) : '',
      this.permitted.purpose==='public_event'?'public programme':'official company profile'].filter(Boolean).join(' ');
    const domains=this.permitted.domains;
    const op:ExaTool=domains.length?'web_search_advanced_exa':'web_search_exa';
    const items=await this.budget.call('exa',60_000,'exa-bounded-5-2026-11',async signal=>{
      let useMcp=false;
      let session:string|undefined;
      try {
        this.exaSession ??= exaBootstrap(this.fetcher,key,signal);
        session=await this.exaSession;
        useMcp=!!state.get(op)?.query && !!state.get(op)?.numResults && (!domains.length || !!state.get(op)?.includeDomains);
      } catch { /* REST is allowed only prior to a billable call. */ }
      const rows=useMcp
        ? parseExa((await exaRpc(this.fetcher,key,'tools/call',{name:op,arguments:{
          query,numResults:5,...(domains.length?{includeDomains:domains}:{}),
        }},signal,session)).result)
        : parseExa(JSON.parse(await boundedBody(await this.fetcher('https://api.exa.ai/search',{method:'POST',redirect:'error',signal,
          headers:{'content-type':'application/json','x-api-key':key},
          body:JSON.stringify({query,numResults:5,...(domains.length?{includeDomains:domains}:{}),contents:{text:{maxCharacters:500}}}),
        }))));
      return rows.filter(row=>withinDomains(row.url,domains)).slice(0,5).map(row=>{this.sources.set(row.url,row);return row;});
    });
    return this.result(items);
  }

  private async exaFetch(url:string) {
    const key=this.keys.exa;
    if(!key) return this.result(undefined);
    const rows=await this.budget.call('exa',30_000,'exa-bounded-1-2026-11',async signal=>{
      const properties=state.get('web_fetch_exa');
      const session=await this.exaSession?.catch(()=>undefined);
      const items=properties?.urls ? parseExa((await exaRpc(this.fetcher,key,'tools/call',{name:'web_fetch_exa',arguments:{urls:[url]}},signal,session)).result)
        : parseExa(JSON.parse(await boundedBody(await this.fetcher('https://api.exa.ai/contents',{method:'POST',redirect:'error',signal,
          headers:{'content-type':'application/json','x-api-key':key},body:JSON.stringify({urls:[url],text:{maxCharacters:600}}),
        }))));
      return items.filter(item=>item.url===url).slice(0,1);
    });
    return this.result(rows);
  }

  private async readRegistry() {
    const registry=this.permitted.registry!;
    if(registry.provider==='gleif' && /^[A-Z0-9]{20}$/.test(registry.id)) {
      const url='https://api.gleif.org/api/v1/lei-records/'+registry.id;
      try {
        const data=JSON.parse(await boundedBody(await this.fetcher(url,{redirect:'error',signal:AbortSignal.timeout(3000)})));
        if(data.data?.id===registry.id) return this.result([{url,id:registry.id,name:clean(data.data.attributes?.entity?.legalName?.name,150)}]);
      } catch { return this.result(undefined); }
    }
    if(registry.provider==='sec' && /^\d{10}$/.test(registry.id) && process.env.SEC_CONTACT_USER_AGENT) {
      const url='https://data.sec.gov/submissions/CIK'+registry.id+'.json';
      try {
        const data=JSON.parse(await boundedBody(await this.fetcher(url,{redirect:'error',signal:AbortSignal.timeout(3000),
          headers:{'User-Agent':process.env.SEC_CONTACT_USER_AGENT}}),3_000_000));
        if(String(data.cik).padStart(10,'0')===registry.id) return this.result([{url,id:registry.id,name:clean(data.name,150)}]);
      } catch { return this.result(undefined); }
    }
    return this.result([]);
  }
}

export const toolSpecifications=[
  {name:'exa_search_web',description:'Find public sources for this run’s approved name and organization.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'fetch_evidence',description:'Read a URL already returned by the public search in this run.',inputSchema:{type:'object',properties:{url:{type:'string'}},required:['url'],additionalProperties:false}},
  {name:'getxapi_search_posts',description:'Read public posts only for this run’s approved profile or event.',inputSchema:{type:'object',properties:{next:{type:'boolean'}},additionalProperties:false}},
  {name:'getxapi_read_post',description:'Read a public post ID already returned in this run.',inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false}},
  {name:'lookup_company_registry',description:'Read the registry record already approved in this run.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
] as const;
