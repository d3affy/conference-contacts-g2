import { boundedBody } from './providers.ts';
import { lumaUrl } from './event-links.ts';

export type LumaPersonalEvent = {
  id:string; title:string; start:string; end?:string; url?:string; publicUrl:boolean; location?:string;
  status:'hosting'|'confirmed'|'pending'|'waitlisted'|'invited'|'cancelled'|'declined'|'unknown';
};
type ObjectRow = Record<string,unknown>;
const object = (value:unknown):ObjectRow => value && typeof value==='object' && !Array.isArray(value) ? value as ObjectRow : {};
const text = (value:unknown,max=1024) => typeof value==='string' && value.trim().length<=max ? value.trim() : '';
const endpoint='https://mcp.luma.com';
const protocol='2025-06-18';

function packet(body:string,id:number) {
  const value=object(JSON.parse(body));
  if(value.id!==id || value.jsonrpc!=='2.0')return;
  if(value.error || !value.result || typeof value.result!=='object')throw Error('Luma rejected the MCP request.');
  return object(value.result);
}

async function readResult(response:Response,id:number):Promise<ObjectRow> {
  if(response.ok && response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
    const reader=response.body.getReader(),decoder=new TextDecoder();
    let pending='',size=0;
    try {
      for(;;){
        const {value,done}=await reader.read();
        size+=value?.byteLength??0;
        if(size>2_000_000)throw Error('Luma response too large.');
        pending+=decoder.decode(value,{stream:!done});
        const blocks=pending.split(/\r?\n\r?\n/);
        pending=done?'':blocks.pop()!;
        for(const block of blocks){
          const data=block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
          const result=data&&packet(data,id);
          if(result)return result;
        }
        if(done)break;
      }
    } finally {await reader.cancel();reader.releaseLock();}
  } else {
    const result=packet(await boundedBody(response,2_000_000),id);
    if(result)return result;
  }
  throw Error('Luma returned an incomplete MCP response.');
}

function payload(result:ObjectRow) {
  if(result.isError) throw Error('Luma could not list events.');
  if(result.structuredContent!=null) return Array.isArray(result.structuredContent)?{events:result.structuredContent}:object(result.structuredContent);
  const chunks=Array.isArray(result.content)?result.content.map(object).filter(c=>c.type==='text'&&typeof c.text==='string'):[];
  // MCP servers may return their JSON result in a text content block.
  for(const chunk of chunks) {
    try { const data=JSON.parse(chunk.text as string); return Array.isArray(data)?{events:data}:object(data); } catch { /* Other blocks can contain display text. */ }
  }
  throw Error('Luma event data is unavailable.');
}

function timestamp(value:unknown) {
  const iso=text(value,80);
  if(!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/i.test(iso)||!Number.isFinite(Date.parse(iso)))return;
  return new Date(iso).toISOString();
}

function normalize(input:unknown):LumaPersonalEvent {
  const row=object(input), ev=row.event?object(row.event):row;
  const relation=object(row.relationship), registration=object(row.registration);
  const status=text(row.approval_status ?? relation.approval_status ?? registration.approval_status ?? row.rsvp_status ??
    row.registration_status ?? row.guest_status ?? relation.status ?? relation.type ?? row.role ?? row.status ?? row.relationship,40).toLowerCase();
  const states:Record<string,LumaPersonalEvent['status']>={approved:'confirmed',confirmed:'confirmed',going:'confirmed',pending:'pending',
    waitlist:'waitlisted',waitlisted:'waitlisted',invited:'invited',declined:'declined',cancelled:'cancelled',canceled:'cancelled',host:'hosting',hosting:'hosting'};
  const id=text(ev.id ?? ev.api_id ?? ev.event_id ?? ev.event_api_id,180);
  const title=text(ev.name ?? ev.title,1000);
  const start=timestamp(ev.start_at ?? ev.start), end=timestamp(ev.end_at ?? ev.end);
  if(!id||!title||!start || ((ev.end_at ?? ev.end)!=null && (!end || end<start)))throw Error('Incomplete Luma event.');
  const slug=text(ev.url ?? ev.event_url ?? ev.url_slug,1500);
  const url=lumaUrl(/^[\w-]+$/.test(slug)?'https://luma.com/'+slug:slug)||undefined;
  const location=object(ev.location ?? ev.geo_address_json);
  const cancelled=Boolean(ev.cancelled_at || ev.canceled_at || ev.is_cancelled===true || ev.status==='cancelled' || ev.status==='canceled');
  return {id,title:title.slice(0,250),start,end,url,publicUrl:ev.visibility==='public' || ev.visibility==='listed',
    location:text(ev.location,500)||text(location.full_address ?? location.address ?? location.city,500)||undefined,
    status:cancelled?'cancelled':states[status]??'unknown'};
}

export async function listLumaPersonalEvents(accessToken:string,fetcher:typeof fetch=fetch):Promise<LumaPersonalEvent[]> {
  if(!accessToken)throw Error('Luma authorization required.');
  let session='',version=protocol,sequence=0;
  async function send(method:string,params:unknown,notification=false):Promise<ObjectRow> {
    const id=++sequence;
    const response=await fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Accept:'application/json, text/event-stream','Content-Type':'application/json',Authorization:'Bearer '+accessToken,
        ...(session?{'Mcp-Session-Id':session}:{}),...(method==='initialize'?{}:{'MCP-Protocol-Version':version})},
      body:JSON.stringify({jsonrpc:'2.0',...(notification?{}:{id}),method,params})});
    if(notification && response.ok){await response.body?.cancel();return {};}
    if(method==='initialize')session=response.headers.get('mcp-session-id')??'';
    return readResult(response,id);
  }
  const init=await send('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'BeforeHi',version:'1'}});
  const accepted=text(init.protocolVersion,20);
  if(!['2025-03-26','2025-06-18','2025-11-25'].includes(accepted))throw Error('Unsupported Luma MCP version.');
  version=accepted;
  await send('notifications/initialized',{},true);
  // Fixed read-only method. Do not pass Luma's other tools to the research agent.
  let cursor='';
  const seen=new Set<string>(),events=new Map<string,LumaPersonalEvent>();
  for(let page=0;page<100;page++) {
    const envelope=payload(await send('tools/call',{name:'list_events',arguments:{period:'future',limit:50,...(cursor?{cursor}:{})}}));
    const data=envelope.data && !Array.isArray(envelope.data)?object(envelope.data):envelope;
    const rows=data.events ?? data.entries ?? data.items ?? data.data;
    if(!Array.isArray(rows))throw Error('Incomplete Luma event list.');
    for(const raw of rows){const event=normalize(raw);events.set(event.id,event);}
    const next=data.next_cursor ?? data.nextCursor ?? envelope.next_cursor ?? envelope.nextCursor;
    if(next!=null && next!=='' && (typeof next!=='string'||next.length>2048||seen.has(next)))throw Error('Invalid Luma continuation.');
    if(!next){
      if(data.has_more===true || data.hasMore===true || envelope.has_more===true || envelope.hasMore===true)throw Error('Incomplete Luma event pagination.');
      return [...events.values()];
    }
    seen.add(next as string);
    cursor=next as string;
  }
  throw Error('Luma event listing exceeds the sync limit.');
}
