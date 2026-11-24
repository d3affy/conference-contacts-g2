import { eventClock, eventLocalWindow, publishedAgendaRange } from './contact-context';
import type { Attendee, Conference, Person } from './domain';

export interface AgendaContact { id: string; name: string; identity: string; place?: string; met: boolean }
export interface AgendaGroup { time: string; contacts: AgendaContact[] }
export interface SavedAgenda { groups: AgendaGroup[]; unscheduled: number }

function demoSlot(person: Person) {
  if (!['Program', 'Booth map'].includes(person.locationSource)) return;
  const slot = /^(\d{2}):(\d{2})\s*·\s*(.+)$/u.exec(person.place);
  if (!slot || Number(slot[1]) > 23 || Number(slot[2]) > 59) return;
  return { from: Number(slot[1]) * 60 + Number(slot[2]), place: slot[3] };
}

export function buildSavedAgenda(attendees: Attendee[], event: Conference | undefined, demo: boolean): SavedAgenda {
  const window = eventLocalWindow(event);
  const groups = new Map<string, AgendaGroup & { from: number; to: number }>();
  let unscheduled = 0;
  for (const { person, contact } of attendees) {
    if (!contact.saved) continue;
    const range = window ? publishedAgendaRange(person, window) : undefined;
    const fixture = demo ? demoSlot(person) : undefined;
    const slot = range ?? fixture;
    if (!slot) { unscheduled++; continue; }

    const from = slot.from;
    const to = range?.to ?? from;
    const key = from + '/' + to;
    let group = groups.get(key);
    if (!group) {
      group = { from, to, time: eventClock(from) + (to === from ? '' : '–' + eventClock(to)), contacts: [] };
      groups.set(key, group);
    }
    group.contacts.push({
      id: person.id, name: person.name, identity: [person.role, person.company].filter(Boolean).join(' · '),
      place: fixture?.place, met: contact.met,
    });
  }
  return {
    groups: [...groups.values()].sort((a, b) => a.from - b.from || a.to - b.to)
      .map(({ time, contacts }) => ({ time, contacts: contacts.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) })),
    unscheduled,
  };
}
