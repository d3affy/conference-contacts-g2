import type { EventInfo, Intent } from './types.ts';
import { extractFacets } from './facets.ts';
import { eventPageUrl,eventSource } from './event-links.ts';

function titleWords(text: string): string[] {
  return text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
}

function oneEditApart(a: string, b: string, minLength: number) {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  if (longer.length < minLength || longer.length - shorter.length > 1 || /\p{N}/u.test(shorter + longer)) return false;
  let pos = 0;
  while (pos < shorter.length && shorter[pos] === longer[pos]) pos++;
  if (shorter.length !== longer.length) return shorter.slice(pos) === longer.slice(pos + 1);
  return shorter.slice(pos + 1) === longer.slice(pos + 1) ||
    (shorter[pos] === longer[pos + 1] && shorter[pos + 1] === longer[pos] && shorter.slice(pos + 2) === longer.slice(pos + 2));
}

export function matchEventTitle(query: string, title: string): 'exact' | 'close' | undefined {
  const requested = titleWords(query), actual = titleWords(title);
  if (!requested.length || requested.length > actual.length) return;
  if (requested.every(word => actual.includes(word))) return 'exact';

  // A fuzzy match must keep the surrounding title in order. Edition numbers never match fuzzily.
  for (let i = 0; i <= actual.length - requested.length; i++) {
    let typo = false;
    const matched = requested.every((word, j) => {
      if (word === actual[i + j]) return true;
      if (typo || !oneEditApart(word, actual[i + j], requested.length === 1 ? 5 : 3)) return false;
      typo = true;
      return true;
    });
    if (matched) return 'close';
  }
}

function localDay(stamp:number,timezone:string) {
  try {
    return new Intl.DateTimeFormat('sv-SE',{timeZone:timezone||'UTC'}).format(new Date(stamp));
  } catch {
    return new Date(stamp).toISOString().slice(0,10);
  }
}

export function matchesEventEdition(event: EventInfo, intent: Pick<Intent, 'city' | 'date'>) {
  if (intent.city && event.city && !event.city.toLowerCase().includes(intent.city.toLowerCase())) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(intent.date)) return true;
  if (!Number.isFinite(Date.parse(event.start))) return false;
  return localDay(Date.parse(event.start),event.timezone)===intent.date;
}

export function eventInQuestion(message: string) {
  const mention=/(?:\b(?:going to|heading to|planning to attend|want to attend|i(?: am|'m|’m) attending|who should (?:i|we) meet at|find (?:people|speakers|.{0,30}investors) at)\s+|(?:иду|еду|собираюсь|планирую пойти|хочу пойти|с кем познакомиться)\s+на\s+)([^\n?!]+?)(?=[?!]|\.\s|$)/iu.exec(message);
  if(!mention)return;
  const title=mention[1].replace(/https?:\/\/\S+/gi,'').replace(/^[«"“]|[»"”.]+$/gu,'')
    .replace(/\s+(?:on\s+)?\d{4}-\d{2}-\d{2}\s*$/u,'').trim();
  if(title.length<3||title.length>140||/^(?:an? |the )?(?:event|conference|meeting|this|that|tomorrow)$|^(?:мероприятие|конференцию|встречу)$/iu.test(title))return;
  return {title,date:message.match(/\b\d{4}-\d{2}-\d{2}\b/u)?.[0] ?? '',city:'',
    upcoming:/going to|heading to|attend|иду|еду|собираюсь|пойти/iu.test(mention[0])};
}

const formats={
  meetup:/meet[- ]?ups?|\buser groups?\b|community (?:gatherings?|meetings?)|митап\p{L}*|нетворкинг\p{L}*/iu,
  conference:/conferences?|summits?|конференци\p{L}*|саммит\p{L}*/iu,
  workshop:/workshops?|мастер[- ]класс\p{L}*|воркшоп\p{L}*/iu,
  hackathon:/hackathons?|хакатон\p{L}*/iu,
  event:/events?|мероприяти\p{L}*|ивент\p{L}*/iu,
};
type EventFormat=keyof typeof formats;
type DateRange={from:string;through:string};
const cityZones:Record<string,string>={berlin:'Europe/Berlin',london:'Europe/London',paris:'Europe/Paris',
  'san francisco':'America/Los_Angeles','new york':'America/New_York'};
const normalizeCity=(city:string)=>{
  const [facet]=extractFacets(city).geographies;
  return facet&&Object.hasOwn(cityZones,facet)?facet:titleWords(city).join(' ');
};
const periods=[
  {name:'nextWeek',words:/(?:next week|на следующей неделе)(?=$|[\s,.!?])/iu},
  {name:'thisWeek',words:/(?:this week|на этой неделе)(?=$|[\s,.!?])/iu},
  {name:'weekend',words:/(?:this weekend|на выходных|в эти выходные)(?=$|[\s,.!?])/iu},
  {name:'tomorrow',words:/(?:tomorrow|завтра)(?=$|[\s,.!?])/iu},
  {name:'today',words:/(?:today|сегодня)(?=$|[\s,.!?])/iu},
] as const;
const absoluteRange=/(?:(?:from|on|с)\s+)?(\d{4}-\d{2}-\d{2})(?:\s*(?:to|through|по|до|[–—])\s*(\d{4}-\d{2}-\d{2}))?/iu;
const utcDay=(iso:string)=>Date.parse(iso+'T00:00:00Z');
const dayAt=(stamp:number)=>new Date(stamp).toISOString().slice(0,10);
const dayMs=86_400_000;

export function eventDiscoveryRequest(message:string,now=Date.now()) {
  const request=message.trim().replace(/[?!.]+$/u,'');
  const question=request.replace(/^(?:please\s+)?(?:find|search for|show me|look for|list|any|найди|найдите|подбери|покажи|какие)\s+/iu,'');
  if(question===request)return;
  const period=periods.find(item=>item.words.test(question));
  const absolute=absoluteRange.exec(question);
  const relative=period?.name;
  const queries=question.replace(absolute?.[0] ?? period?.words ?? /(?:\bupcoming\b|ближайшие|предстоящие)/iu,' ').trim();
  const location=/^(.+)\s+(?:in|в)\s+([^,]{2,68})$/iu.exec(queries);
  if(!location)return;
  const search=location[1].replace(/^(?:some|the)\s+/iu,'').trim();
  if(/^(?:people|speakers?|founders?|investors?|человек\p{L}*|людей|спикер\p{L}*|фаундер\p{L}*|инвестор\p{L}*)\s+(?:at|for|на)\s+/iu.test(search))return;
  const city=normalizeCity(location[2].trim());
  const format=(Object.keys(formats) as EventFormat[]).find(kind=>formats[kind].test(search));
  if(!format||!city||/\d/.test(city))return;
  const topic=search.replace(formats[format],' ').replace(/^[\s-]*(?:on |about |по |про )?/iu,'')
    .replace(/[\s-]+$/u,'').replace(/\s+/gu,' ').slice(0,120);
  const explicit=absolute?{from:absolute[1],through:absolute[2] ?? absolute[1]}:undefined;
  if(explicit&&(![explicit.from,explicit.through].every(day=>Number.isFinite(utcDay(day))&&dayAt(utcDay(day))===day)||
    explicit.from>explicit.through))return;
  const zone=Object.hasOwn(cityZones,city)?cityZones[city]:undefined;
  const range=(eventTimezone?:string):DateRange=>{
    if(explicit)return explicit;
    const today=utcDay(localDay(now,zone ?? eventTimezone ?? 'UTC'));
    const sinceMonday=(new Date(today).getUTCDay()+6)%7;
    const monday=today-sinceMonday*dayMs;
    if(relative==='nextWeek')return {from:dayAt(monday+7*dayMs),through:dayAt(monday+13*dayMs)};
    if(relative==='thisWeek')return {from:dayAt(monday),through:dayAt(monday+6*dayMs)};
    if(relative==='weekend')return {from:dayAt(monday+5*dayMs),through:dayAt(monday+6*dayMs)};
    const from=today+(relative==='tomorrow'?dayMs:0);
    return {from:dayAt(from),through:dayAt(relative?from:from+13*dayMs)};
  };
  return {city,topic,format,range,zone};
}

type EventDiscoveryRequest=NonNullable<ReturnType<typeof eventDiscoveryRequest>>;
export function eventDiscoveryQueries(request:EventDiscoveryRequest) {
  const {from,through}=request.range();
  const topic=extractFacets(request.topic).topics.includes('ai')?'AI':request.topic;
  const words=new Intl.DateTimeFormat('en',{month:'long',day:'numeric',timeZone:'UTC'});
  const dates=words.formatRange(new Date(utcDay(from)),new Date(utcDay(through)));
  const subject=[topic,request.format,request.city].filter(Boolean).join(' ');
  return [subject+' '+from+' to '+through,subject+' '+dates+' '+through.slice(0,4)+' Luma'];
}

export function matchEventDiscovery(event:EventInfo,description:string,request:EventDiscoveryRequest) {
  const stamp=Date.parse(event.start);
  const dated=Number.isFinite(stamp);
  if(event.city&&normalizeCity(event.city)!==request.city)return;
  if(!event.city&&!dated)return;
  const {from,through}=request.range(event.timezone);
  const day=dated?localDay(stamp,request.zone ?? event.timezone):'';
  if(day&&(day<from||day>through))return;
  const page=[event.name,description].join(' ');
  if(request.format!=='event'&&!formats[request.format].test(page))return;
  const topics=extractFacets(request.topic).topics;
  const pageTopics=extractFacets(page).topics;
  if(/\b(?:genai|llms?|large language models?|deep learning)\b/iu.test(page))pageTopics.push('ai');
  if(request.topic&&(topics.length?!topics.every(topic=>pageTopics.includes(topic)):!matchEventTitle(request.topic,page)))return;
  return dated&&event.city?'match':'partial';
}

const listingUrls=(event:EventInfo)=>[event.url,...(event.source_urls ?? [])].map(eventPageUrl).filter(Boolean);

export function sameEventListing(first:EventInfo,second:EventInfo) {
  if(first.id===second.id||listingUrls(first).some(url=>listingUrls(second).includes(url)))return true;
  if(eventSource(first.url)==='luma'&&eventSource(second.url)==='luma')return false;
  if(!first.city||!second.city||normalizeCity(first.city)!==normalizeCity(second.city)||
    Date.parse(first.start)!==Date.parse(second.start)||titleWords(first.name).join(' ')!==titleWords(second.name).join(' '))return false;
  if(!first.organizer||!second.organizer||titleWords(first.organizer).join(' ')===titleWords(second.organizer).join(' '))return true;
  return Boolean(first.venue&&second.venue&&titleWords(first.venue).join(' ')===titleWords(second.venue).join(' '));
}

export function combineEventListings(event:EventInfo,alias:EventInfo):EventInfo {
  return {...event,venue:event.venue||alias.venue,organizer:event.organizer||alias.organizer,
    source_urls:[...new Set([...listingUrls(event),...listingUrls(alias)])].filter(url=>url!==event.url).slice(0,10)};
}
