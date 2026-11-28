import type { Pool } from 'pg';
import { normalized,sameSubject,splitLookup } from './identity.ts';
import { eventCityTimezone } from './event-search.ts';
import { briefView } from './personal.ts';
import type { Brief } from './personal.ts';
import type { EventInfo } from './types.ts';

export type ChatPerson={name:string;organization?:string;brief_id:string};
export type ChatFocus={event?:EventInfo;person?:ChatPerson};

const ordinalWords=[
  /\bfirst\b|(?:^|\s)перв(?:ый|ого|ому|ом|ую|ое)(?=$|[\s,.!?])/iu,
  /\bsecond\b|(?:^|\s)втор(?:ой|ого|ому|ом|ую|ое)(?=$|[\s,.!?])/iu,
  /\bthird\b|(?:^|\s)трет(?:ий|ьего|ьему|ьем|ью|ье)(?=$|[\s,.!?])/iu,
  /\bfourth\b|(?:^|\s)четв[её]рт(?:ый|ого|ому|ом|ую|ое)(?=$|[\s,.!?])/iu,
  /\bfifth\b|(?:^|\s)пят(?:ый|ого|ому|ом|ую|ое)(?=$|[\s,.!?])/iu,
];

export const refersToPast=/\b(?:yesterday|earlier|last time|we discussed|other chat|previous conversation)\b|вчера|обсуждали|другом чате|прошлом чате/iu;
export const refersToPerson=/\b(?:this|that) (?:investor|person|speaker|founder)\b|\b(?:them|he|him|she|her|their|his)\b|(?:эт(?:от|ого|ому|им|ой)|тот|того|том)\s+(?:инвестор|человек|спикер|фаундер)|(?:^|\s)(?:он|она|его|её|нему|ним|ней)(?=[\s,.!?]|$)|(?:инвестор|человек|спикер|фаундер)\p{L}*,?\s+котор/iu;
export const refersToEvent=/\b(?:this|that) (?:event|meetup|conference|pitch night)\b|\b(?:there\s*[?!.]|at it)\s*$|(?:этом|том)\s+(?:[ие]вент|мероприяти|митап|питч)|(?:^|\s)там(?=[\s,.!?]|$)/iu;

export function eventPosition(question:string) {
  if(/\bfirst[- ]time\b|первый раз/iu.test(question))return;
  if(/\b(?:first|second|third) (?:person|investor|founder|speaker)\b|перв(?:ый|ого)\s+(?:инвестор|человек|спикер|фаундер)/iu.test(question))return;
  const numbers=new Set(ordinalWords.flatMap((words,index)=>words.test(question)?[index+1]:[]));
  for(const item of question.matchAll(/(?:#|№)\s*([1-5])\b/g))numbers.add(Number(item[1]));
  if(numbers.size===1)return [...numbers][0];
}

export function validTimezone(value:unknown) {
  if(typeof value!=='string'||value.length>80||!value)return;
  try {return new Intl.DateTimeFormat('en',{timeZone:value}).resolvedOptions().timeZone;} catch {return;}
}

export function personFromBrief(brief:Brief,claimSubjects:ReadonlyMap<string,string>=new Map()):ChatPerson|undefined {
  if(brief.answer.focus?.person)return brief.answer.focus.person;
  if(brief.answer.event||brief.answer.events||brief.answer.topic_context?.kind==='talk'||brief.answer.outcome!=='supported')return;
  const {name,company}=splitLookup(brief.subject);
  if(!name||!brief.answer.evidence.some(item=>normalized(item.excerpt??'').includes(normalized(name))||
    normalized(claimSubjects.get(item.id)??'')===normalized(name)))return;
  return {name,organization:company||undefined,brief_id:brief.id};
}

export async function accountReferences(db:Pool,owner:string,thread:string|undefined,question:string,zone:string,
  kind:'person'|'event') {
  const now=new Date();
  const localDay=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short'}).format(now);
  const yesterday=new Date(Date.parse(localDay+'T00:00:00Z')-86_400_000).toISOString().slice(0,10);
  const explicit=/\b\d{4}-\d{2}-\d{2}\b/u.exec(question)?.[0];
  const date=explicit&&Number.isFinite(Date.parse(explicit))&&new Date(explicit).toISOString().slice(0,10)===explicit?explicit:
    /\byesterday\b|вчера/iu.test(question)?yesterday:null;
  const {rows}=await db.query<{id:string}>(`
    SELECT b.id FROM threads h JOIN turns t ON t.thread_id=h.id
    JOIN briefs b ON b.id=t.brief_id AND b.owner=h.owner
    WHERE h.owner=$1 AND ($2::uuid IS NULL OR h.id<>$2) AND b.connection_id IS NULL
      AND b.answer->>'outcome'='supported'
      AND (CASE WHEN $3::date IS NOT NULL THEN (t.created_at AT TIME ZONE $4)::date=$3
        ELSE t.created_at >= $5::timestamptz-interval '30 days' END)
      AND (CASE WHEN $6='person' THEN NULLIF(b.subject,'') IS NOT NULL OR b.answer #> '{focus,person}' IS NOT NULL
        ELSE b.answer ? 'event' OR b.answer ? 'events' OR b.answer #> '{focus,event}' IS NOT NULL END)
    ORDER BY t.created_at DESC,t.id DESC LIMIT 50`,[owner,thread??null,date,zone,now,kind]);
  const briefs=await Promise.all([...new Set(rows.map(row=>row.id))].map(id=>briefView(db,owner,id)));
  const evidence=kind==='person'?briefs.flatMap(brief=>brief.answer.evidence.map(item=>item.id)):[];
  const claims=evidence.length?(await db.query<{id:string;subject:string}>(`
    SELECT e.id,c.subject FROM claim_evidence e JOIN claims c ON c.id=e.claim_id WHERE e.id=ANY($1::uuid[])`,[evidence])).rows:[];
  const claimSubjects=new Map(claims.map(row=>[row.id,row.subject]));
  const people:ChatPerson[]=[];
  const events:EventInfo[]=[];
  for(const brief of briefs.filter(item=>item.answer.outcome==='supported')) {
    if(kind==='person') {
      const person=personFromBrief(brief,claimSubjects);
      if(person&&!people.some(old=>sameSubject(old.name,old.organization??'',person.name,person.organization??'')))people.push(person);
    } else {
      for(const event of [brief.answer.focus?.event ?? brief.answer.event,...(brief.answer.events??[])])
        if(event&&!events.some(old=>old.id===event.id))events.push(event);
    }
  }
  return {people:people.slice(0,5),events:events.slice(0,5)};
}

const eventTimezone=(event:EventInfo)=>validTimezone(event.timezone)||eventCityTimezone(event.city);

export function eventMetadata(event:EventInfo) {
  const zone=eventTimezone(event)??'UTC';
  const time=(value:string|undefined)=>{
    const stamp=Date.parse(value??'');
    return Number.isFinite(stamp)?new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short',timeStyle:'short'}).format(stamp):'';
  };
  const start=time(event.start),end=time(event.end);
  return [event.name,start&&'Start '+start,end&&'End '+end,start&&zone,event.venue,event.city].filter(Boolean).join(' · ').slice(0,380);
}

export function answerEventLogistics(question:string,event:EventInfo) {
  if(/\b(?:networking|talk|agenda|session|doors|if|and)\b|нетворкинг|доклад|расписан|если|\sи\s/iu.test(question))return;
  const russian=/\p{Script=Cyrillic}/u.test(question);
  if(/(?:во сколько|what time)/iu.test(question)) {
    const stamp=Date.parse(event.start),zone=eventTimezone(event);
    if(!Number.isFinite(stamp)||!zone)return;
    const formatter=new Intl.DateTimeFormat(russian?'ru':'en-GB',{timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    const day=new Intl.DateTimeFormat(russian?'ru':'en-GB',{timeZone:zone,day:'numeric',month:'long'}).format(stamp);
    const end=Date.parse(event.end??'');
    const time=formatter.format(stamp)+(Number.isFinite(end)?'–'+formatter.format(end):'');
    return event.name+' — '+day+', '+time+' ('+zone+').';
  }
  if(/на какой улице|(?:what|which) street|(?:^|\s)(?:адрес|address)(?=[\s?]|$)/iu.test(question)&&event.venue&&
    /\p{L}.*\d/u.test(event.venue))return event.name+' — '+event.venue+'.';
}
