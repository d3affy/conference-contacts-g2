import type { EventInfo, EventSource, Intent } from './types.ts';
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

function localClock(stamp:number,timezone:string) {
  try {
    return new Intl.DateTimeFormat('sv-SE',{timeZone:timezone||'UTC',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(stamp);
  } catch {
    return new Date(stamp).toISOString().slice(11,16);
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
  event:/events?|мероприяти\p{L}*|[ие]вент\p{L}*/iu,
};
type EventFormat=keyof typeof formats;
type DateRange={from:string;through:string};
const cityZones:Record<string,string>={berlin:'Europe/Berlin',hamburg:'Europe/Berlin',london:'Europe/London',paris:'Europe/Paris',
  'san francisco':'America/Los_Angeles','new york':'America/New_York'};
const normalizeCity=(city:string)=>{
  const [facet]=extractFacets(city).geographies;
  return facet&&Object.hasOwn(cityZones,facet)?facet:titleWords(city).join(' ');
};
export function eventCityTimezone(city:string) {
  const key=normalizeCity(city);
  return Object.hasOwn(cityZones,key)?cityZones[key]:undefined;
}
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
const validDay=(day:string)=>/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(utcDay(day))&&dayAt(utcDay(day))===day;
type RelativePeriod=typeof periods[number]['name'];

function discoveryRequest(city:string,format:EventFormat,topic:string,now:number,
  {goal='',relative,explicit,after,before,provider,free,attendance_mode,limit=5}:{goal?:string;relative?:RelativePeriod;explicit?:DateRange;
    after?:string;before?:string;provider?:EventSource;free?:boolean;attendance_mode?:EventInfo['attendance_mode'];limit?:number}) {
  if(explicit&&(!validDay(explicit.from)||!validDay(explicit.through)||explicit.from>explicit.through))return;
  const zone=eventCityTimezone(city);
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
  return {city,topic,format,goal,range,zone,after,before,provider,free,attendance_mode,limit};
}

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
  return discoveryRequest(city,format,topic,now,{explicit,relative});
}

export type EventDiscoveryRequest=NonNullable<ReturnType<typeof eventDiscoveryRequest>>;

export function eventSearchFromTool(input:unknown,now=Date.now()) {
  if(!input||typeof input!=='object'||Array.isArray(input))return;
  const args=input as Record<string,unknown>;
  if(Object.keys(args).some(key=>!['city','format','topic','goal','period','from','through','after','before','chat_title',
    'provider','free','attendance_mode','limit'].includes(key)))return;
  if(typeof args.city!=='string'||!/^\p{L}[\p{L}\p{M} .’'\-]{1,59}$/u.test(args.city.trim())||
    typeof args.format!=='string'||!Object.hasOwn(formats,args.format))return;
  const optional=(key:string,max:number)=>args[key]===undefined?'':typeof args[key]==='string'&&args[key].length<=max?args[key].trim():undefined;
  const topic=optional('topic',100),goal=optional('goal',110),from=optional('from',10),through=optional('through',10);
  const after=optional('after',5),before=optional('before',5),period=optional('period',12);
  if([topic,goal,from,through,after,before,period].some(value=>value===undefined))return;
  const relative=periods.find(item=>item.name===period)?.name;
  if(period&&!relative||through&&!from)return;
  const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/u;
  if(after&&!clock.test(after)||before&&!clock.test(before)||after&&before&&after>before)return;
  const provider=(['luma','meetup','eventbrite','organizer'] as const).find(value=>value===args.provider);
  const attendance_mode=(['in_person','online','hybrid'] as const).find(value=>value===args.attendance_mode);
  const limit=args.limit??5;
  if(args.provider!==undefined&&!provider||args.attendance_mode!==undefined&&!attendance_mode||
    args.free!==undefined&&typeof args.free!=='boolean'||typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>5)return;
  return discoveryRequest(normalizeCity(args.city.trim()),args.format as EventFormat,topic!,now,
    {goal,relative,explicit:from?{from,through:through||from}:undefined,after,before,provider,attendance_mode,limit,free:args.free===true});
}

export function eventSearchRequestsFromTool(input:unknown,now=Date.now()) {
  if(!input||typeof input!=='object'||Array.isArray(input))return;
  const {city,cities,...rest}=input as Record<string,unknown>;
  const items=cities===undefined?[city]:Array.isArray(cities)&&city===undefined?cities:[];
  if(items.length<1||items.length>2)return;
  const requests=items.map(value=>eventSearchFromTool({...rest,city:value},now));
  if(requests.every((value):value is EventDiscoveryRequest=>Boolean(value))&&
    new Set(requests.map(value=>value.city)).size===requests.length)return requests;
}

export function eventDiscoveryQueries(request:EventDiscoveryRequest) {
  const {from,through}=request.range();
  const topic=extractFacets(request.topic).topics.includes('ai')?'AI':request.topic;
  const words=new Intl.DateTimeFormat('en',{month:'long',day:'numeric',timeZone:'UTC'});
  const dates=words.formatRange(new Date(utcDay(from)),new Date(utcDay(through)));
  const description=[topic,request.goal].filter(Boolean).join(' ').slice(0,74).trim();
  const subject=[description,request.format,request.city].filter(Boolean).join(' ');
  return [subject+' '+from+' to '+through,subject+' '+dates+' '+through.slice(0,4)+' Luma'];
}

export function matchEventDiscovery(event:EventInfo,description:string,request:EventDiscoveryRequest) {
  const stamp=Date.parse(event.start);
  const dated=Number.isFinite(stamp);
  if(request.provider&&eventSource(event.url)!==request.provider)return;
  if(event.city&&normalizeCity(event.city)!==request.city)return;
  if(request.free&&event.price==='paid'||request.attendance_mode&&event.attendance_mode&&request.attendance_mode!==event.attendance_mode)return;
  if(!event.city&&!dated)return;
  const {from,through}=request.range(event.timezone);
  const day=dated?localDay(stamp,request.zone ?? event.timezone):'';
  if(day&&(day<from||day>through))return;
  if(dated&&(request.after||request.before)) {
    const clock=localClock(stamp,request.zone ?? event.timezone);
    if(request.after&&clock<request.after||request.before&&clock>request.before)return;
  }
  const page=[event.name,description].join(' ');
  if(request.format!=='event'&&!formats[request.format].test(page))return;
  const topics=extractFacets(request.topic).topics;
  const pageTopics=extractFacets(page).topics;
  if(/\b(?:genai|llms?|large language models?|deep learning)\b/iu.test(page))pageTopics.push('ai');
  if(request.topic&&(topics.length?!topics.every(topic=>pageTopics.includes(topic)):!matchEventTitle(request.topic,page)))return;
  const verified=(!request.free||event.price==='free')&&(!request.attendance_mode||request.attendance_mode===event.attendance_mode);
  return dated&&event.city&&verified?'match':'partial';
}

const listingUrls=(event:EventInfo)=>[event.url,...(event.source_urls ?? [])].map(eventPageUrl).filter(Boolean);

/** Resolve a selected source to the event it actually identifies. Public event
 * URLs can redirect to an index containing several JSON-LD events; do not bind
 * that index's first item to the selected source. */
export function resolveEventSource(events:EventInfo[], source:{url:string;title?:string}) {
  if(!events.length)return;
  const requested=eventPageUrl(source.url);
  const byUrl=events.filter(event=>requested&&listingUrls(event).includes(requested));
  if(byUrl.length===1)return byUrl[0];
  const title=source.title?.trim();
  // A singleton from a redirected page is not inherently authoritative: a
  // city/index page can contain one unrelated JSON-LD item. Accept it only
  // when its observed title identifies the requested source (or URL matched).
  if(!title)return;
  const byTitle=events.filter(event=>matchEventTitle(title,event.name)==='exact');
  return byTitle.length===1?byTitle[0]:undefined;
}

export function sameEventListing(first:EventInfo,second:EventInfo) {
  if(first.id===second.id||listingUrls(first).some(url=>listingUrls(second).includes(url)))return true;
  if(eventSource(first.url)==='luma'&&eventSource(second.url)==='luma')return false;
  if(!first.city||!second.city||normalizeCity(first.city)!==normalizeCity(second.city)||
    Date.parse(first.start)!==Date.parse(second.start))return false;
  const [shorter,longer]=[titleWords(first.name),titleWords(second.name)].sort((a,b)=>a.length-b.length);
  const exact=shorter.join(' ')===longer.join(' ');
  const sharedTitle=shorter.length>=3&&shorter.length*2>=longer.length&&shorter.every(word=>longer.includes(word));
  const city=normalizeCity(first.city);
  const matchesLabel=(one?:string,two?:string)=>{
    const [short,long]=[titleWords(one??'').join(' '),titleWords(two??'').join(' ')].sort((a,b)=>a.length-b.length);
    return short.length>=3&&short!==city&&(short===long||short.includes(' ')&&(' '+long+' ').includes(' '+short+' '));
  };
  return (exact||sharedTitle)&&(matchesLabel(first.organizer,second.organizer)||matchesLabel(first.venue,second.venue));
}

export function combineEventListings(event:EventInfo,alias:EventInfo):EventInfo {
  return {...event,venue:event.venue||alias.venue,organizer:event.organizer||alias.organizer,
    source_urls:[...new Set([...listingUrls(event),...listingUrls(alias)])].filter(url=>url!==event.url).slice(0,10)};
}
