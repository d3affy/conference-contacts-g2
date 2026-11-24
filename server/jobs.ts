import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { directory } from './db.ts';
import { resolveEvents, collectEvent, enrichProfiles } from './discovery.ts';
import { parseIntent } from './models.ts';
import { browsePeople, normalizeFacets, rankPeople } from './ranking.ts';
import { lumaUrl } from './luma.ts';
import type { EventInfo, Intent } from './types.ts';

export const research = {parseIntent,resolveEvents,collectEvent,enrichProfiles,normalizeFacets,rankPeople};
export async function runOne(db:Pool, services=research) {
  const lease=randomUUID();
  const claim=await db.query(`WITH candidate AS (SELECT id FROM searches WHERE status='queued' OR
    (status='working' AND lease_until < now()) ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE searches s SET status='working',lease=$1,lease_until=now()+interval '90 seconds',attempts=attempts+1
    FROM candidate WHERE s.id=candidate.id RETURNING s.*`,[lease]);
  const job=claim.rows[0]; if (!job) return false;
  const update=async (fragment:string,values:unknown[]=[])=> {
    const r=await db.query('UPDATE searches SET '+fragment+' WHERE id=$1 AND lease=$2',[job.id,lease,...values]);
    if (!r.rowCount) throw Error('Lease expired.');
  };
  const stage=(message:string)=>update('stage=$3',[message]);
  const heartbeat=setInterval(()=>void update("lease_until=now()+interval '90 seconds'").catch(()=>{}),20000);
  try {
    if (job.attempts>3) throw Error('The search was interrupted. Please retry.');
    let intent: Intent | undefined;
    if (job.mode !== 'browse') {
      await stage('Understanding your request');
      intent = job.intent ?? await services.parseIntent(job.query,job.profile);
      await update('intent=$3',[intent]);
    }
    let event:EventInfo|undefined=job.selected;
    if (!event) {
      if (!intent) throw Error('Event not found. Choose a conference first.');
      await stage('Finding the event');
      if (intent.eventUrl && !lumaUrl(intent.eventUrl)) throw Error('Enter a public Luma event link.');
      const cached=await db.query(`SELECT info, collected_at > now()-interval '6 hours' AS fresh FROM events WHERE ($1 <> '' AND info->>'url'=$1) OR
        ($1='' AND length($2)>=3 AND position(lower($2) IN lower(info->>'name'))>0 AND ($3='' OR lower(info->>'city')=lower($3))) ORDER BY info->>'start' DESC LIMIT 3`,[lumaUrl(intent.eventUrl),intent.eventName,intent.city]);
      // A title can recur across editions. Always supplement cached titles when web discovery is available.
      let options:EventInfo[]=cached.rows.filter(r=>r.fresh).map(r=>r.info);
      if (!intent.eventUrl && !process.env.EXA_API_KEY && !options.length) {
        for (const row of cached.rows) options.push(...await services.resolveEvents({...intent,eventUrl:row.info.url}));
      }
      if (!options.length || (!intent.eventUrl && process.env.EXA_API_KEY)) {
        try { options.push(...await services.resolveEvents(intent)); } catch(error) { if (!options.length) throw error; }
      }
      options=[...new Map(options.map(e=>[e.id,e])).values()];
      if (intent.date && /^\d{4}-\d{2}-\d{2}$/.test(intent.date))
        options=options.filter(e=>e.start && new Intl.DateTimeFormat('sv-SE',{timeZone:e.timezone||'UTC'}).format(new Date(e.start))===intent.date);
      const current=options.filter(e=>!e.end && !e.start || Date.parse(e.end||e.start)>=Date.now());
      if (intent.upcoming && current.length) options=current;
      if (!options.length) throw Error('Event not found. Paste a public Luma link and your goal.');
      if (options.length>1 || (intent.upcoming && !current.length)) {
        await update("status='choice',stage=$3,choices=$4,lease=NULL,lease_until=NULL",
          [current.length||!intent.upcoming?'Choose your event':'Only past editions found. Confirm the event.',JSON.stringify(options.slice(0,3))]);
        return true;
      }
      event=options[0];
    }
    await stage('Reading public profiles and the event program');
    const people=await directory(db,event,services);
    await stage(intent ? 'Ranking people for your goal' : 'Preparing public profiles');
    const ranked = intent ? await services.rankPeople(people,intent,job.profile) : browsePeople(people);
    const byId=new Map(people.map(p=>[p.id,p]));
    const cards=ranked.slice(0,10).flatMap(match=>{
      const p=byId.get(match.id); if (!p) return [];
      return [{id:p.id,name:p.name,role:p.role,company:p.company,place:p.place,locationSource:p.locationSource,
        socials:p.socials,reason:match.reason,opener:match.opener,attendance:p.attendance,sources:p.sources,match:match.match}];
    });
    await update("status='done',stage='Complete',event_id=$3,results=$4,roster_size=$5,completed_at=now(),lease=NULL,lease_until=NULL",
      [event.id,JSON.stringify(cards),people.length]);
  } catch(error) {
    const message=error instanceof Error ? error.message : '';
    const safe=/^(?:Enter a public Luma|The link does not|This Luma page|Event not found|Luma could not open|The search was interrupted)/.test(message);
    await db.query("UPDATE searches SET status='failed',stage='Search failed',error=$3,lease=NULL,lease_until=NULL WHERE id=$1 AND lease=$2",
      [job.id,lease,safe?message:'Could not complete the search. Check the event link and retry.']);
  } finally { clearInterval(heartbeat); }
  return true;
}
