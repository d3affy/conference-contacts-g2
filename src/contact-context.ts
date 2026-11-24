import type { Conference, ContactSource, MatchCriterion, Person } from './domain';

const criterionLabels = new Map([['ai', 'AI'], ['saas', 'SaaS'], ['us', 'US'], ['web3', 'Web3'],
  ['seed', 'Seed stage'], ['pre-seed', 'Pre-seed stage'], ['devtools', 'Developer tools']]);

export function criterionLabel(criterion: MatchCriterion) {
  return criterionLabels.get(criterion.term) ?? criterion.term.replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

export function attendanceLabel(person: Person): string {
  switch (person.attendance) {
    case 'host': return 'Listed host';
    case 'featured': return 'Featured guest';
    case 'speaker': return 'On the agenda';
    case 'announced': return 'Announced';
    default: return '';
  }
}

export function eventLocalWindow(event?: Conference) {
  if (!event?.start || !event.end || !event.timezone) return;
  try {
    const local = new Intl.DateTimeFormat('sv-SE', {
      timeZone: event.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const date = (value: string) => {
      const parts = new Map(local.formatToParts(new Date(value)).map(part => [part.type, part.value]));
      const day = [parts.get('year'), parts.get('month'), parts.get('day')].join('-');
      return { day, minutes: Number(parts.get('hour')) * 60 + Number(parts.get('minute')) };
    };
    const start = date(event.start), end = date(event.end);
    if (start.day === end.day && end.minutes > start.minutes) return { start: start.minutes, end: end.minutes };
  } catch { /* Keep the organizer’s text when the time zone or dates are unavailable. */ }
}

function clockOptions(hour: number, minute: number, meridiem?: string): number[] {
  if (hour > 23 || minute > 59 || (meridiem && (hour === 0 || hour > 12))) return [];
  if (meridiem) return [(hour % 12 + (meridiem.toLowerCase() === 'pm' ? 12 : 0)) * 60 + minute];
  if (hour === 0 || hour > 12) return [hour * 60 + minute];
  const morning = (hour % 12) * 60 + minute;
  return [morning, morning + 720];
}

const isAgenda = (person: Person) => ['Agenda · local time', 'Organizer agenda'].includes(person.locationSource);
export const eventClock = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':');

export function publishedAgendaRange(person: Person, window?: { start: number; end: number }) {
  if (!isAgenda(person) || !person.place) return;
  const range = /^(\d{1,2}):(\d{2})\s*(am|pm)?\s*[-–—]\s*(\d{1,2}):(\d{2})\s*(am|pm)?$/i.exec(person.place.trim());
  if (!range) return;
  const start = clockOptions(Number(range[1]), Number(range[2]), range[3]);
  const end = clockOptions(Number(range[4]), Number(range[5]), range[6]);
  if (!window && (start.length !== 1 || end.length !== 1)) return;
  const plausible = start.flatMap(from => end.filter(to => to > from && (!window || (from >= window.start && to <= window.end)))
    .map(to => ({ from, to })));
  if (plausible.length === 1) return plausible[0];
}

export function meetingPlace(person: Person, event?: Conference) {
  if (!person.place) return;
  if (!isAgenda(person)) return { value: person.place, label: person.locationSource };
  const range = publishedAgendaRange(person, eventLocalWindow(event));
  return range ? { value: eventClock(range.from) + '–' + eventClock(range.to), label: 'Event local time' }
    : { value: person.place, label: 'Published local time' };
}

export function contactOpener(person: Person) {
  if (person.attendance === 'speaker' && person.company && person.opener === 'What are you showing with ' + person.company + ' today?') {
    return 'What inspired your demo with ' + person.company + '?';
  }
  return person.opener;
}

export function contactEvidence(person: Person) {
  const seen = new Set<string>();
  const sources: ContactSource[] = [];
  for (const source of person.sources ?? []) {
    try {
      const url = new URL(source.url);
      if (url.protocol !== 'https:' || url.username || url.password) continue;
      const key = JSON.stringify([url.href, source.label, source.quote]);
      if (seen.has(key)) continue;
      seen.add(key);
      sources.push({ ...source, url: url.href });
    } catch { /* Ignore malformed references. */ }
  }
  const reason = person.reason?.trim() ?? '';
  const primary = reason ? sources.find(source => source.quote?.trim().startsWith(reason)) : undefined;
  return { reason, primary, more: sources.filter(source => source !== primary) };
}
