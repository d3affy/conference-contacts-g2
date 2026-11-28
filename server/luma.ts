import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import type { Candidate, EventInfo } from './types.ts';
import { lumaUrl } from './event-links.ts';
import { publishedAttendanceMode,publishedEventPrice } from './event-attributes.ts';
export { lumaUrl } from './event-links.ts';

export const cleanText = (value: unknown) => typeof value === 'string' ? value.replace(/\u200b/g,'').replace(/\s+/g,' ').trim() : '';
export const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex').slice(0,32);
interface Profile { api_id?: string; name?: string; bio_short?: string; linkedin_handle?: string; twitter_handle?: string; telegram_handle?:string; website?:string }
interface RichNode {
  type?: string;
  text?: string;
  content?: RichNode[];
  marks?: { type?: string; attrs?: { href?: string } }[];
}
type DescriptionLink = { url: string; text: string };
type DescriptionLine = { text: string; heading: boolean; listItem: boolean; links: DescriptionLink[] };

function descriptionRows(text: string, heading: boolean, listItem: boolean, links: DescriptionLink[]): DescriptionLine[] {
  return text.split(/\r?\n/).map(cleanText).filter(Boolean).map(text => ({text, heading, listItem, links}));
}

function descriptionLines(node: RichNode, lines: DescriptionLine[] = [], listItem = false): DescriptionLine[] {
  if (!node || typeof node !== 'object') return lines;
  if (node.type === 'paragraph' || node.type === 'heading') {
    const links: DescriptionLink[] = [];
    function text(n: RichNode): string {
      if (n.type === 'hard_break') return '\n';
      if (!n.text) return (n.content ?? []).map(text).join('');
      for (const mark of n.marks ?? []) {
        if (mark.type === 'link' && mark.attrs?.href) links.push({url:mark.attrs.href,text:cleanText(n.text)});
      }
      return n.text;
    }
    lines.push(...descriptionRows(text(node), node.type === 'heading', listItem, links));
  } else for (const child of node.content ?? []) descriptionLines(child, lines, listItem || node.type === 'list_item');
  return lines;
}

function enrichListedProfiles(people: Candidate[], lines: DescriptionLine[], url: string) {
  const rosterHeading = /^(?:event\s+)?(?:co[- ]?hosts?|hosts?|organi[sz]ers?|(?:featured\s+)?(?:speakers?|guests?)|panell?ists?|moderators?)\s*:?$/iu;
  const nameKey = (name: string) => name.normalize('NFKC').toLowerCase();
  const enriched = new Set<string>();
  let inRoster = false;
  for (const { text, heading } of lines) {
    const startsRoster = rosterHeading.test(text.replace(/^[^\p{L}\p{N}]+/u, ''));
    if (heading || startsRoster) {
      inRoster = startsRoster;
      continue;
    }
    if (!inRoster) continue;

    const row = /^(.+?)(\s+[·•|–—-]\s+|,\s+)(.+)$/u.exec(text);
    if (!row) continue;
    const [, name, separator, title] = row;
    const affiliation = /^(.+?)(?:,\s+|\s+(?:at|@)\s+)(.+)$/iu.exec(title);
    // A comma alone can also introduce an agenda role, e.g. "Jane Doe, Moderator".
    if (!affiliation && separator.startsWith(',')) continue;
    const role = affiliation?.[1] ?? title, company = affiliation?.[2] ?? '';
    if (role.length > 96 || company.length > 100) continue;

    const matches = people.filter(person => nameKey(person.name) === nameKey(name));
    if (matches.length !== 1 || matches[0].company) continue;
    const person = matches[0];
    person.role = role;
    person.company = company;
    person.sources.unshift({ url, label: 'Luma event description', quote: text });
    enriched.add(text);
  }
  return enriched;
}

export const personName = (name: string) => /^[\p{L}][\p{L}\p{M}.'’\-]*(?:\s+[\p{L}][\p{L}\p{M}.'’\-]*){1,5}$/u.test(name);
function handle(raw: unknown, network: 'linkedin'|'x') {
  const v = cleanText(raw).replace(network === 'linkedin' ? /^(?:https?:\/\/(?:www\.)?linkedin\.com)?\/?in\//i : /^(?:https?:\/\/(?:www\.)?(?:x|twitter)\.com\/|@)/i,'').replace(/\/$/,'');
  return (network === 'linkedin' ? /^[\w%.-]{1,130}$/ : /^[a-z0-9_]{1,15}$/i).test(v) ? v : undefined;
}
export function parseLumaPage(html: string, url: string) {
  const $ = load(html);
  const raw = $('#__NEXT_DATA__').text();
  if (!raw) throw Error('This Luma page has no public event details.');
  const d = JSON.parse(raw)?.props?.pageProps?.initialData?.data;
  const e = d?.event;
  if (!e?.api_id || !e?.name) throw Error('The link does not identify a public Luma event.');
  const start = cleanText(e.start_at), city = cleanText(e.geo_address_info?.city), timezone = cleanText(e.timezone);
  let day = start.slice(0,10);
  if (start && timezone) try { day = new Intl.DateTimeFormat('en-CA',{timeZone:timezone, dateStyle:'medium'}).format(new Date(start)); } catch { /* retain ISO date */ }
  const organizer=cleanText(Array.isArray(d.hosts)?d.hosts[0]?.name:undefined);
  const geo=e.geo_address_info;
  const venue=e.geo_address_visibility==='public'?cleanText(geo?.place_name||geo?.short_address||geo?.address):'';
  const summary=cleanText(e.description);
  const tickets:Array<{price?:{cents?:unknown};price_cents?:unknown}|null>=Array.isArray(d.ticket_types)?d.ticket_types:[];
  const event: EventInfo = {id:e.api_id,name:cleanText(e.name),url:lumaUrl(url),start,end:cleanText(e.end_at),city,timezone,
    detail:[day,city].filter(Boolean).join(' · '),organizer:organizer||undefined,venue:venue||undefined,source:'luma',
    price:publishedEventPrice(e.is_free,tickets.map(ticket=>ticket?.price?.cents??ticket?.price_cents),summary),
    attendance_mode:publishedAttendanceMode(cleanText(e.location_type??e.event_type),Boolean(city),Boolean(e.virtual_info?.platform),summary)};
  const people = new Map<string,Candidate>();
  for (const [list,attendance] of [[d.hosts,'host'],[d.featured_guests,'featured']] as const) {
    for (const p of (Array.isArray(list) ? list : []) as Profile[]) {
      const name = cleanText(p.name), id = 'luma:' + p.api_id;
      if (!p.api_id || !name || people.has(id)) continue;
      const bio = cleanText(p.bio_short), label = attendance === 'host' ? 'Luma host' : 'Luma featured guest';
      const sources = [{url:event.url,label,quote:[name,bio].filter(Boolean).join(' — ')}];
      const headline=bio.split(/[,.](?:\s|$)|\s*[|\n]\s*/)[0];
      const role=headline && headline.length<=72?headline:(attendance==='host'?'Event host':'Featured guest');
      const telegram=cleanText(p.telegram_handle).replace(/^@/,'') || cleanText(p.website).match(/^https:\/\/t\.me\/([a-z][a-z0-9_]{3,30}[a-z0-9])\/?$/i)?.[1];
      people.set(id,{id,name,bio,role,company:'',place:'',locationSource:'',profileSources:bio?sources:[],
        attendance,sources,socials:{linkedin:handle(p.linkedin_handle,'linkedin'),x:handle(p.twitter_handle,'x'),telegram:telegram && /^[a-z][a-z0-9_]{3,30}[a-z0-9]$/i.test(telegram)?telegram:undefined}});
    }
  }
  const description = d.description_mirror ? descriptionLines(d.description_mirror) :
    $('.event-about-card .spark-content').find('p, h1, h2, h3, h4, h5, h6, li').toArray().flatMap(el => {
      const block = $(el).clone();
      if (el.tagName === 'li' && block.find('p, li').length) return [];
      const links = block.find('a[href]').toArray().map(anchor => ({url:$(anchor).attr('href') ?? '',text:cleanText($(anchor).text())}));
      block.find('br').replaceWith('\n');
      return descriptionRows(block.text(), /^h[1-6]$/.test(el.tagName), el.tagName === 'li' || $(el).closest('li').length > 0, links);
    });
  const enriched = enrichListedProfiles([...people.values()], description, event.url);
  const lines = description.map(line => line.text);
  event.price??=publishedEventPrice(e.is_free,[],lines.join(' '));
  event.attendance_mode=publishedAttendanceMode(cleanText(e.location_type??e.event_type),Boolean(city),
    Boolean(e.virtual_info?.platform),lines.join(' '))??event.attendance_mode;
  let group = '', slot = '';
  for (const line of lines) {
    if (enriched.has(line)) continue;
    if (/demo (?:set|block)\b/i.test(line)) {
      group = 'demos'; slot = line.match(/(?:\d{1,2}:\d{2}\s*(?:am|pm)?\s*[-–—]\s*\d{1,2}:\d{2}\s*(?:am|pm)?)/i)?.[0]?.trim() ?? ''; continue;
    }
    if (/^(?:panell?ists|speakers|moderators)\s*:?\s*$/i.test(line)) { group = 'panel'; slot = ''; continue; }
    if (!group) continue;
    const comma = line.indexOf(',');
    if (comma < 1) { group = ''; continue; }
    const first = line.slice(0,comma).trim(), second = line.slice(comma+1).trim();
    const name = group === 'demos' ? second : first;
    if (!personName(name) || line.length > 190) { group = ''; continue; }
    const company = group === 'demos' ? first : '', role = group === 'demos' ? 'Demo presenter' : second;
    const id = 'agenda:' + fingerprint([event.id,name,company,role].join('|'));
    const source = {url:event.url,label:'Organizer agenda',quote:[slot,line].filter(Boolean).join(' · ')};
    const same = [...people.values()].find(p => p.name.toLowerCase() === name.toLowerCase() && company && p.bio.toLowerCase().includes(company.toLowerCase()));
    if (same) { same.sources.push(source); same.place ||= slot; if (slot) same.locationSource='Agenda · local time'; same.company ||= company; }
    else people.set(id,{id,name,company,role,bio:'',place:slot,locationSource:slot ? 'Agenda · local time' : '',sources:[source],socials:{},attendance:'speaker'});
  }
  return {event,people:[...people.values()],agenda:lines,description};
}
export async function fetchLuma(url: string, fetcher:typeof fetch=fetch) {
  let target = lumaUrl(url);
  const signal = AbortSignal.timeout(15000);
  for (let redirects = 0; target && redirects < 4; redirects++) {
    const res = await fetcher(target,{redirect:'manual',signal,headers:{accept:'text/html'}});
    if (res.status >= 300 && res.status < 400) { const next = res.headers.get('location'); if (!next) break; target = lumaUrl(new URL(next,target).href); continue; }
    if (!res.ok) throw Error('Luma could not open this public event. Check its link and retry.');
    const body = await res.text();
    if (body.length > 4_000_000) throw Error('This public event page is too large to read.');
    return parseLumaPage(body,target);
  }
  throw Error('Enter a public Luma event link.');
}
