import type { Facets, Intent } from './types.ts';
import { canonical,extractFacets } from './facets.ts';

const clean = (v: unknown, n = 500) => String(v ?? '').trim().slice(0, n);
const arr = (v: unknown) => Array.isArray(v) ? v.map(x => clean(x, 80)).filter(Boolean).slice(0, 20) : [];


export async function modelJson(instruction: string, input: unknown): Promise<unknown> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY is not configured');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const payload = { model: process.env.OPENAI_MODEL || 'gpt-4o-mini', temperature: 0, response_format: { type: 'json_object' }, messages: [
      { role: 'system', content: clean(instruction, 6000) },
      { role: 'user', content: JSON.stringify(input).slice(0, 30000) }
    ] };
    const response = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal });
    if (!response.ok) throw new Error(`OpenAI error ${response.status}`);
    const body = await response.json() as any;
    const text = body?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new Error('OpenAI returned no JSON content');
    return JSON.parse(text);
  } finally { clearTimeout(timer); }
}

export function localIntent(text:string, profile:string):Intent {
  const eventUrl=text.match(/https?:\/\/[^\s)>,]+/i)?.[0]?.replace(/[.!?]+$/,'') ?? '';
  const withoutUrl=text.replace(eventUrl,' ').trim();
  const goalFirst = eventUrl ? undefined : (
    withoutUrl.match(/^(?:(?:I (?:want|need) to )?(?:find|meet)|looking for)\s+(.+)\s+at\s+(.+)$/iu)
    ?? withoutUrl.match(/^(?:(?:я\s+)?хочу найти|найди|ищу|хочу познакомиться с)\s+(.+)\s+на\s+(.+)$/iu)
  );
  const parts=withoutUrl.split(/(?:[,;]\s*(?=(?:I |looking|find|meet|need|хочу|ищу|найти))|\b(?:looking for|want to (?:find|meet)|help me (?:find|meet))\s+|(?:хочу (?:найти|познакомиться с)|ищу)\s+)/iu);
  const goalText = goalFirst?.[1] ?? (parts.length > 1 ? parts.slice(1).join(' ') : withoutUrl);
  const extracted=extractFacets(goalText), preferred=extractFacets(profile);
  const roles=extracted.roles;
  const local:Facets={...extracted};
  for (const key of Object.keys(local) as (keyof Facets)[]) if (!local[key].length) local[key]=preferred[key];
  const name = (goalFirst?.[2] ?? parts[0])
    .replace(/^.*?(?:иду на|еду на|собираюсь на|going to|attending|heading to)\s+/iu, '')
    .replace(/^(?:the |конференцию\s+)/iu, '').trim().replace(/^[«"']|[»"'.!,]$/g, '');
  return {...local,eventName:eventUrl?'':name,eventUrl,goal:goalText||text,city:'',date:text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0]??'',
    upcoming:/upcoming|предстоящ|ближайш|\bnext\b|завтра|tomorrow|иду на|going to|this week|на этой неделе/i.test(text),requiredRoles:roles.length===1?roles:[]};
}
export async function parseIntent(text:string, profile:string):Promise<Intent> {
  const base=localIntent(text,profile);
  try {
    const data=await modelJson('Extract the event and the desired people from Russian or English. Use canonical English role/topic/stage/geography tags. Separate event city from desired professional geography. Any explicit request overrides the saved profile. A self-description is not a desired role. requiredRoles contains only explicitly mandatory roles, leave empty for alternatives. Return JSON {eventName,city,date,goal,upcoming,roles,topics,stages,geographies,requiredRoles}. No invented URLs. Use ISO local date only when the user specifies one.',{text,profile,today:new Date().toISOString().slice(0,10)}) as Record<string,unknown>;
    if (!data || typeof data!=='object') return base;
    const intent={...base,eventName:clean(data.eventName)||base.eventName,city:clean(data.city,100),date:clean(data.date,20)||base.date,
      goal:clean(data.goal)||base.goal,upcoming:typeof data.upcoming==='boolean'?data.upcoming:base.upcoming};
    for (const k of ['roles','topics','stages','geographies'] as const) {
      const tags=arr(data[k]).map(v=>canonical(k,v)); if (tags.length) intent[k]=tags;
    }
    const explicit=localIntent(text,'');
    if (explicit.roles.length===1 && explicit.requiredRoles.length) intent.roles=explicit.roles;
    intent.requiredRoles=explicit.requiredRoles.length?explicit.requiredRoles:
      (Array.isArray(data.requiredRoles)?arr(data.requiredRoles).map(v=>canonical('roles',v)).filter(v=>intent.roles.includes(v)):[]);
    return intent;
  } catch { return base; }
}
export async function transcribeWav(buffer: Buffer): Promise<string> {
  const key = process.env.OPENAI_API_KEY; if (!key) throw new Error('OPENAI_API_KEY is not configured');
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > 15_000_000) throw new Error('Invalid audio');
  const form = new FormData(); form.append('file', new Blob([new Uint8Array(buffer)], { type: 'audio/wav' }), 'audio.wav'); form.append('model', 'gpt-4o-mini-transcribe');
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 30000);
  try { const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: controller.signal }); if (!r.ok) throw new Error(`Transcription error ${r.status}`); const j = await r.json() as any; return clean(j?.text, 5000); } finally { clearTimeout(timer); }
}
