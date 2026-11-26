import { randomUUID } from 'node:crypto';
import ICAL from 'ical.js';
import { parse } from 'csv-parse/sync';
import type { Pool } from 'pg';
import { lockPrincipal, receipt, telegramOnly } from './accounts.ts';
import type { Principal } from './accounts.ts';
import { calendarMeeting, writeMeetings } from './calendar.ts';
import type { Meeting } from './calendar.ts';
import { transaction } from './db.ts';
import { sourceUrl } from './evidence.ts';
import { field, fields, idField, problem } from './input.ts';
import { lumaUrl } from './luma.ts';

const day = 86_400_000;
function iso(time: InstanceType<typeof ICAL.Time>, zones: Map<string, InstanceType<typeof ICAL.Timezone>>, tzid?: string) {
  const custom = tzid && zones.get(tzid);
  if (custom) {
    const local = time.clone();
    local.zone = custom;
    return local.toJSDate().toISOString();
  }
  if (tzid && !['UTC', 'Etc/UTC', 'GMT'].includes(tzid) && time.zone.tzid === 'floating') {
    const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: tzid, year:'numeric', month:'2-digit', day:'2-digit',
      hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' });
    const wall = Date.UTC(time.year,time.month - 1,time.day,time.hour,time.minute,time.second);
    let guess = wall;
    for (let effort=0; effort<3; effort++) {
      const parts = Object.fromEntries(formatter.formatToParts(guess).map(part => [part.type, Number(part.value)]));
      const displayed = Date.UTC(parts.year,parts.month - 1,parts.day,parts.hour,parts.minute,parts.second);
      if (wall === displayed) return new Date(guess).toISOString();
      guess += wall - displayed;
    }
    throw Error('Ambiguous or nonexistent local date.');
  }
  return time.toJSDate().toISOString();
}

export function parseIcs(raw: string, now = Date.now()): Meeting[] {
  try {
    if (Buffer.byteLength(raw) > 1_000_000 || !/^BEGIN:VCALENDAR(?:\r?\n)/i.test(raw)) throw Error();
    const root = new ICAL.Component(ICAL.parse(raw));
    const parts = root.getAllSubcomponents('vevent');
    if (parts.length > 200 || root.getAllSubcomponents('vtimezone').length > 20) throw Error();
    const zones = new Map(root.getAllSubcomponents('vtimezone').map(component => {
      const zone = new ICAL.Timezone({component});
      return [zone.tzid, zone];
    }));
    const byUid = new Map<string, InstanceType<typeof ICAL.Event>[]>();
    for (const part of parts) {
      const event = new ICAL.Event(part);
      if (typeof event.uid !== 'string' || !event.uid || event.uid.length > 500) throw Error();
      byUid.set(event.uid, [...(byUid.get(event.uid) ?? []),event]);
    }
    const rows: Meeting[] = [];
    let iterations = 0;
    for (const [uid, group] of byUid) {
      const master = group.filter(ev => !ev.isRecurrenceException()).sort((a,b) => b.sequence - a.sequence)[0];
      if (!master || String(master.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED') continue;
      const exceptions = new Map<string,InstanceType<typeof ICAL.Event>>();
      for (const extension of group.filter(ev => ev.isRecurrenceException()).sort((a,b) => a.sequence - b.sequence)) {
        exceptions.set(extension.recurrenceId.toString(),extension);
      }
      const cancellations = new Set<string>();
      for (const [occurrence,extension] of exceptions) {
        if (String(extension.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED') cancellations.add(occurrence);
        else master.relateException(extension);
      }
      function capture(event: InstanceType<typeof ICAL.Event>, original: string, start: InstanceType<typeof ICAL.Time>, end: InstanceType<typeof ICAL.Time>) {
        const component = event.component;
        if (!start || !end || rows.length >= 1000) return;
        const timezone = (label: string) => String(component.getFirstProperty(label)?.getParameter('tzid') ?? '') || undefined;
        const attendees = event.attendees.map(attendee => ({ displayName: String(attendee.getParameter('cn') ?? '') }));
        const result = calendarMeeting({
          id: uid + ':' + original, status: String(component.getFirstPropertyValue('status') ?? '').toLowerCase(),
          summary: event.summary, start: {dateTime:iso(start,zones,timezone('dtstart'))},
          end: {dateTime:iso(end,zones,timezone('dtend') ?? timezone('dtstart'))}, attendees,
        }, now);
        if (result) rows.push(result);
      }
      if (!master.isRecurring()) {
        capture(master, '', master.startDate, master.endDate);
        continue;
      }
      if (master.component.getAllProperties('rrule').some(prop => {
        const rule = prop.getFirstValue() as {freq?: string};
        return rule?.freq === 'SECONDLY' || rule?.freq === 'MINUTELY';
      })) throw Error();
      const iterator = master.iterator();
      for (let original = iterator.next(); original; original = iterator.next()) {
        if (++iterations > 6000) throw Error();
        if (original.toJSDate().getTime() > now + 33 * day) break;
        if (cancellations.has(original.toString())) continue;
        const occurrence = master.getOccurrenceDetails(original);
        capture(occurrence.item, original.toString(), occurrence.startDate, occurrence.endDate);
      }
    }
    return rows;
  } catch { throw problem(422, 'Calendar file is invalid, too large, or contains an unsupported recurrence.'); }
}

export type RosterEntry = {name: string; organization: string; role: string; slot: string; url?: string; attendance: string};
const rosterColumns = new Set(['name','organization','company','role','slot','public_url','status']);

export function parseRoster(raw: string, basis: 'agenda' | 'organizer_csv') {
  try {
    if (Buffer.byteLength(raw) > 1_000_000) throw Error();
    const records = parse(raw, {
      columns: (headers: string[]) => headers.map(value => {
        const key=value.trim().toLowerCase().replace(/\s+/g,'_');
        return rosterColumns.has(key) ? key : false;
      }),
      bom: true, trim: true, skip_empty_lines: true, max_record_size: 4000, to: 1001,
    }) as Record<string, string>[];
    if (records.length > 1000) throw Error();
    return records.flatMap((row): RosterEntry[] => {
      const name = String(row.name ?? '').trim().slice(0,120);
      if (!name || name.includes('@')) return [];
      const status = String(row.status ?? '').toLowerCase();
      if (basis === 'organizer_csv' && !['approved','registered','confirmed'].includes(status)) return [];
      return [{name, organization:String(row.organization ?? row.company ?? '').slice(0,120), role:String(row.role ?? '').slice(0,100),
        slot:String(row.slot ?? '').slice(0,120), url:sourceUrl(String(row.public_url ?? '')),
        attendance:basis === 'agenda' ? 'published_schedule' : 'registration_confirmed'}];
    });
  } catch { throw problem(422, 'Use a valid CSV with up to 1,000 rows.'); }
}

export async function importData(db: Pool, p: Principal, input: unknown) {
  const body = fields(input);
  const source = body.source;
  const key = field(body.client_request_id,100,'request key');
  if (source === 'luma_public') {
    const eventUrl = lumaUrl(field(body.url,400,'Luma link'));
    if (!eventUrl) throw problem(422,'Enter a public Luma event link.');
    const goal = typeof body.goal === 'string' ? field(body.goal,600,'goal') : 'Show the public programme.';
    return transaction(db, async c => {
      await lockPrincipal(c,p);
      return receipt(c,p.account,'import',key,{source,eventUrl,goal},async () => {
        let id: string | null = null;
        if (p.channel === 'telegram') {
          id = randomUUID();
          await c.query("INSERT INTO connections(id,owner,provider,coverage) VALUES($1,$2,'luma','program_only')", [id,p.account]);
        }
        const job = randomUUID();
        await c.query("INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input) VALUES($1,$2,$3,'event',$4,$5)",
          [job,p.account,id,key,{eventUrl,goal}]);
        return { job_id: job, connection_id: id };
      });
    });
  }
  telegramOnly(p);
  if (!['ics','agenda','organizer_csv'].includes(String(source))) throw problem(400,'Import type unavailable.');
  if (source === 'organizer_csv' && typeof body.connection_id !== 'string') throw problem(403,'An organizer grant is required.');
  if (source !== 'organizer_csv' && body.confirmed !== true) throw problem(400,'Confirm this file is allowed for your personal workspace.');
  const text = field(body.text,1_000_000,'import file');
  const provided = typeof body.connection_id === 'string' ? idField(body.connection_id) : undefined;
  const meetings = source === 'ics' ? parseIcs(text) : undefined;
  const roster = source === 'ics' ? undefined : parseRoster(text, source === 'agenda' ? 'agenda' : 'organizer_csv');
  const provider = source === 'agenda' ? 'program' : source;
  return transaction(db, async c => {
    await lockPrincipal(c,p);
    return receipt(c,p.account,'import',key,{source,text,provided},async () => {
      const id = provided ?? randomUUID();
      if (provided) {
        const allowed = await c.query(`SELECT id FROM connections WHERE id=$1 AND owner=$2 AND provider=$3 AND active
          AND (expires_at>now() OR (expires_at IS NULL AND provider<>'organizer_csv')) FOR UPDATE`, [id,p.account,provider]);
        if (!allowed.rowCount) throw problem(source === 'organizer_csv' ? 403 : 404,'Import permission unavailable.');
      } else await c.query("INSERT INTO connections(id,owner,provider) VALUES($1,$2,$3)",[id,p.account,provider]);
      if (meetings) {
        const keep = meetings.map(row => row.externalId);
        await c.query('DELETE FROM meetings WHERE connection_id=$1 AND owner=$2 AND NOT(external_id=ANY($3))',[id,p.account,keep]);
        await writeMeetings(c,p.account,id,meetings);
      }
      if (roster) {
        await c.query('DELETE FROM private_roster WHERE connection_id=$1 AND owner=$2',[id,p.account]);
        await c.query(`INSERT INTO private_roster(id,connection_id,owner,name,organization,role,slot,public_url,attendance)
          SELECT id,$1,$2,name,organization,role,slot,url,attendance FROM jsonb_to_recordset($3)
          AS x(id uuid,name text,organization text,role text,slot text,url text,attendance text)`,
        [id,p.account,JSON.stringify(roster.map(entry => ({id:randomUUID(),...entry})))]);
      }
      const job = randomUUID();
      const count = meetings?.length ?? roster?.length ?? 0;
      await c.query(`UPDATE connections SET synced_at=now(),coverage=$2,revision=revision+1 WHERE id=$1`,
        [id,source === 'organizer_csv' ? 'approved_visible' : 'imported']);
      await c.query(`INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input,state,stage,result)
        VALUES($1,$2,$3,'event',$4,'{}','done','Imported',$5)`,[job,p.account,id,key,{count}]);
      return { job_id: job, connection_id: id };
    });
  });
}
