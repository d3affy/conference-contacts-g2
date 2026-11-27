import { cleanText, fetchLuma, fingerprint, lumaUrl, personName } from './luma.ts';
import type { Candidate, EventInfo } from './types.ts';
import type { ProgrammeItem } from './personal.ts';

type LumaPage = Awaited<ReturnType<typeof fetchLuma>>;
const meetingKinds = [/\breception\b/iu, /\bmixer\b/iu, /\bnetworking\b/iu];
const clockRange = /\b(\d{1,2}:[0-5]\d\s*(?:[ap]m)?)\s*[-–—]\s*(\d{1,2}:[0-5]\d\s*(?:[ap]m)?)\b/iu;
const listedInvestors = '(?:our|the (?:listed|workshop|pitch|session)) investors';
const investorParticipation = new RegExp(`\\b(?:(?:join|meet) ${listedInvestors}|${listedInvestors}\\s+(?:join|attend|will (?:join|attend)|are invited))\\b`, 'iu');

function clockMinutes(text: string) {
  const [, hours, minutes, period] = /^(\d{1,2}):([0-5]\d)\s*(am|pm)?$/iu.exec(text.trim()) ?? [];
  const hour = Number(hours);
  if ((period && (hour < 1 || hour > 12)) || hour > 23) return NaN;
  return (period ? hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0) : hour) * 60 + Number(minutes);
}

function agendaSlot(text: string) {
  const range = text.match(clockRange);
  if (!range) return '';
  const start = clockMinutes(range[1]), end = clockMinutes(range[2]);
  return Number.isFinite(start) && Number.isFinite(end) ? `${start}-${end}` : '';
}

export function programmeTalks(page:LumaPage):ProgrammeItem[] {
  const items=new Map<string,ProgrammeItem>();
  for(const {text} of page.description) {
    const match=/^(\d{1,2}:[0-5]\d(?:\s*[ap]m)?)(?:\s*[-–—]\s*(\d{1,2}:[0-5]\d(?:\s*[ap]m)?))?(?:\s+[·|–—-]\s*|\s*:\s+|\s+)(.{3,140})$/iu.exec(text);
    if(!match)continue;
    const [,start,end,title]=match;
    if(!Number.isFinite(clockMinutes(start))||(end&&!Number.isFinite(clockMinutes(end))))continue;
    if(!/\b(?:keynote|panel|fireside|talk|workshop|demo|presentation|roundtable)\b/iu.test(title))continue;
    const subtitle=end?`${start}–${end}`:start;
    items.set(`${subtitle} ${title.toLowerCase()}`,{title,subtitle,url:page.event.url});
    if(items.size===5)break;
  }
  return [...items.values()];
}

function participationEvidence(target: LumaPage, program: LumaPage) {
  const event = target.event;
  const targetStart = Date.parse(event.start), targetEnd = Date.parse(event.end);
  const source = program.event;
  const kind = meetingKinds.find(pattern => pattern.test(event.name));
  if (!kind || !event.city || event.city.toLowerCase() !== source.city.toLowerCase()
    || !(Date.parse(source.start) <= targetStart && targetStart < targetEnd && targetEnd <= Date.parse(source.end))) return '';

  // Compare the published local time as well as the timestamp. The two can differ on Luma.
  const matchingSlots = new Set(target.description.filter(line => /^(?:date\s*(?:&|and|\/)\s*time|time)\s*:/iu.test(line.text))
    .map(line => agendaSlot(line.text)).filter(Boolean));
  try {
    const local = new Intl.DateTimeFormat('en-GB', {timeZone:event.timezone || source.timezone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
    matchingSlots.add(`${clockMinutes(local.format(targetStart))}-${clockMinutes(local.format(targetEnd))}`);
  } catch { /* Use the published time if the time zone is unavailable. */ }

  for (const [index, line] of program.description.entries()) {
    if (!kind.test(line.text) || !matchingSlots.has(agendaSlot(line.text))) continue;
    const next = program.description[index + 1];
    const context = next && !next.heading && !clockRange.test(next.text) ? next.text : '';
    const quote = [line.text, context].find(text => investorParticipation.test(text) && !/\b(?:not|may|might|could)\b/iu.test(text));
    if (quote) return quote === line.text ? quote : `${line.text} ${quote}`;
  }
  return '';
}

function programInvestors(program: LumaPage, target: EventInfo, participation: string): Candidate[] {
  const people: Candidate[] = [];
  let readingList = false;
  for (const line of program.description) {
    if (!line.listItem) {
      readingList = /^investor (?:list|line[- ]?up|roster)(?:\s*\([^)]*\))?\s*:?$/iu.test(line.text.replace(/^[^\p{L}]+/u,''));
      continue;
    }
    if (!readingList) continue;
    const entry = line.text.match(/^(.+?)\s+\(([^()]{2,100})\)(?:\s|$)/u) ?? line.text.match(/^(.+?)\s+[·–—-]\s+(.{2,100})$/u);
    if (!entry || !personName(entry[1])) continue;
    const [,name,affiliation] = entry;
    const linkedin = line.links.find(link => link.text === name)?.url
      .match(/^https:\/\/(?:www\.)?linkedin\.com\/in\/([\w%.-]+)\/?(?:[?#].*)?$/iu)?.[1];
    const angel = /^angel investor$/iu.test(affiliation);
    const id = 'program:' + fingerprint([target.id,name,affiliation].map(s=>s.toLowerCase()).join('|'));
    people.push({id,name,role:angel?'Angel investor':'Investor',company:angel?'':cleanText(affiliation),bio:line.text,
      socials:linkedin?{linkedin}:{},place:'',locationSource:'',attendance:'announced',sources:[
        {url:program.event.url,label:'Investor list · related Luma program',quote:line.text},
        {url:program.event.url,label:'Reception · related Luma program',quote:participation},
      ]});
    if (people.length === 40) break;
  }
  return people;
}

export async function linkedLumaInvestors(target: LumaPage): Promise<Candidate[]> {
  const links = target.description.flatMap(line => [
    ...line.links.map(link=>link.url), ...(line.text.match(/https:\/\/(?:luma\.com|lu\.ma)\/[\w-]+\/?/gu) ?? []),
  ]);
  const urls = [...new Set(links.map(lumaUrl).filter(url => url && url !== target.event.url))].slice(0,4);
  const pages = await Promise.allSettled(urls.map(url=>fetchLuma(url)));
  const people = new Map<string, Candidate>();
  for (const page of pages) {
    if (page.status !== 'fulfilled' || page.value.event.id === target.event.id) continue;
    const evidence = participationEvidence(target,page.value);
    if (!evidence) continue;
    for (const person of programInvestors(page.value,target.event,evidence)) {
      const existing = people.get(person.id);
      if (existing) existing.sources.push(...person.sources.filter(source => !existing.sources.some(s => s.url === source.url && s.quote === source.quote)));
      else people.set(person.id,person);
    }
  }
  return [...people.values()];
}
