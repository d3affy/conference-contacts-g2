import { randomUUID } from 'node:crypto';
import type { Pool,PoolClient } from 'pg';
import type { Principal } from './accounts.ts';
import { lockPrincipal,receipt } from './accounts.ts';
import { transaction } from './db.ts';
import { field,fields,idField,problem } from './input.ts';
import { normalized,splitLookup,sameSubject } from './identity.ts';
import { briefView,grantActive } from './personal.ts';
import type { Answer,Brief } from './personal.ts';
import type { Candidate } from './types.ts';
import type { ChatInput } from './chat.ts';
import { readTopicPersonal } from './topic-personal.ts';

type SubjectCandidate = {candidate_id:string;label:string;qualifier:string;role:string;entry?:Candidate;connection?:string};
type BriefInput = {
  name: string; organization: string; question: string; thread_id: string; channel: Principal['channel'];
  external: boolean; meeting_id?: string; selected?: string; selection?: SubjectCandidate; chat?:ChatInput;
};
export type WorkItem = {
  id: string; owner: string; connection_id: string | null; kind: 'brief'|'event'|'calendar'|'delivery'; input_key: string;
  input: BriefInput & {eventUrl?: string; goal?: string; demo?: boolean; bookmark_id?: string; again?: boolean; topic_overview?: boolean};
  lease: string; attempts: number;
};

export function publicProgrammeContact(person:Candidate):Answer['contact'] {
  if(!person.sources.some(source=>/^(Luma host|Luma featured guest|Published programme|Public profile)$/i.test(source.label)))return;
  const {telegram,linkedin,x}=person.socials;
  if(telegram&&/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(telegram))return {label:'Open Telegram',url:'https://t.me/'+telegram};
  if(linkedin&&/^[A-Za-z0-9_.%-]{2,140}$/.test(linkedin))return {label:'Open LinkedIn',url:'https://www.linkedin.com/in/'+linkedin};
  if(x&&/^[A-Za-z0-9_]{1,15}$/.test(x))return {label:'Open X',url:'https://x.com/'+x};
}

export async function candidatesFor(db: Pool | PoolClient, owner: string, name: string, kind: 'person'|'organization', context?: string) {
  const query = name.trim().toLocaleLowerCase('en');
  const col = kind === 'person' ? 'name' : 'company';
  const rows = await db.query<{entry:Candidate}>(`SELECT DISTINCT ON (person_id) entry FROM event_people
    WHERE position(lower($1) in lower(entry->>$2))>0 ORDER BY person_id,retrieved_at DESC LIMIT 40`,[query,col]);
  const publicRows: SubjectCandidate[] = rows.rows.map(({entry}) => ({
    candidate_id:entry.id,label:entry.name,qualifier:entry.company,role:entry.role,entry,
  }));
  const privateRows = await db.query(`SELECT r.id,r.name,r.organization,r.role,c.id AS connection
    FROM private_roster r JOIN connections c ON c.id=r.connection_id AND c.owner=r.owner
    WHERE r.owner=$1 AND ${grantActive} AND ($4::uuid IS NULL OR c.id=$4)
    AND position(lower($2) in lower(CASE WHEN $3='name' THEN r.name ELSE r.organization END))>0
    ORDER BY r.name,r.id LIMIT 30`,[owner,query,col,context ?? null]);
  const result:SubjectCandidate[] = [...publicRows,...privateRows.rows.map(r => ({
    candidate_id:r.id,label:r.name,qualifier:r.organization,role:r.role,connection:r.connection,
  }))];
  if (kind === 'person') return result;
  return [...new Map(result.filter(r => r.qualifier).map(r => [normalized(r.qualifier),r])).values()];
}

export async function directorySearch(db: Pool, p: Principal, q: string, kind: string, context?: string) {
  if (kind !== 'person' && kind !== 'organization') throw problem(400,'Invalid directory type.');
  const found = await candidatesFor(db,p.account,q,kind,context);
  const items = found.slice(0,20).map(({candidate_id,label,qualifier,role,connection}) => ({
    id:candidate_id,label:kind === 'person' ? label : qualifier,qualifier:kind === 'person' ? qualifier : 'Organization',role,
    visibility:connection ? 'private' : 'public',
  }));
  return {items,next_cursor:null};
}

export async function startBrief(db: Pool,p: Principal,request: unknown,thread?: string) {
  const body = fields(request);
  const key = field(body.client_request_id,100,'request key');
  const question = body.question === undefined ? '' : field(body.question,800,'question');
  const meeting = body.meeting_id === undefined ? undefined : idField(body.meeting_id);
  const selected = body.person_id === undefined ? undefined : field(body.person_id,180,'person');
  const existing = body.brief_id === undefined ? undefined : idField(body.brief_id);
  const subject = body.subject === undefined ? { name:'',company:'' } : splitLookup(field(body.subject,240,'name or organization'));
  if (!meeting && !selected && !subject.name && !thread && !existing) throw problem(400,'Choose a meeting or enter a person or company.');
  return transaction(db,async c => {
    await lockPrincipal(c,p);
    return receipt(c,p.account,'brief',key,{question,meeting,subject,selected,thread,existing,external:body.allow_external === true},async () => {
      let connection: string | null = null;
      let name = subject.name;
      let organization = subject.company;
      let display = question;
      let contextBrief = existing;
      if (thread) {
        const row = (await c.query<{subject:string;brief_id:string|null}>('SELECT subject,brief_id FROM threads WHERE owner=$1 AND id=$2',[p.account,thread])).rows[0];
        if (!row) throw problem(404,'Conversation not found.');
        name ||= row.subject;
        contextBrief ??= row.brief_id ?? undefined;
      }
      if (contextBrief) {
        const old = await briefView(c,p.account,contextBrief);
        if (old.answer.outcome === 'unavailable') throw problem(404,'Brief not found.');
        const previous = (await c.query<{connection_id:string|null}>('SELECT connection_id FROM briefs WHERE owner=$1 AND id=$2',[p.account,contextBrief])).rows[0];
        connection = previous.connection_id;
        const prior = splitLookup(old.subject);
        name ||= prior.name;
        organization ||= prior.company;
      }
      if (meeting) {
        const row = (await c.query(`SELECT m.subject,m.organization,m.connection_id FROM meetings m JOIN connections c ON c.id=m.connection_id
          WHERE m.owner=$1 AND m.id=$2 AND c.owner=$1 AND ${grantActive}`,[p.account,meeting])).rows[0];
        if (!row) throw problem(404,'Meeting not found.');
        connection = row.connection_id;
        name ||= row.subject ?? '';
        organization ||= row.organization ?? '';
        display ||= 'Prepare for a meeting';
      }
      let selection: SubjectCandidate | undefined;
      if (selected) {
        const pub = (await c.query<{entry:Candidate}>('SELECT entry FROM event_people WHERE person_id=$1 ORDER BY retrieved_at DESC LIMIT 1',[selected])).rows[0];
        if (pub) selection = {candidate_id:selected,label:pub.entry.name,qualifier:pub.entry.company,role:pub.entry.role,entry:pub.entry};
        else if (/^[a-f0-9-]{36}$/i.test(selected)) {
          const privateRow = (await c.query(`SELECT r.*,c.id AS grant_id FROM private_roster r JOIN connections c ON c.id=r.connection_id
            WHERE r.id=$2 AND r.owner=$1 AND c.owner=$1 AND ${grantActive}`,[p.account,idField(selected)])).rows[0];
          if (privateRow) {
            connection = privateRow.grant_id;
            selection = {candidate_id:selected,label:privateRow.name,qualifier:privateRow.organization,role:privateRow.role,connection:privateRow.grant_id};
          }
        }
        if (!selection) throw problem(404,'Person not found.');
        name = selection.label;
        organization = selection.qualifier;
      }
      const threadId = thread ?? randomUUID();
      if (!thread) await c.query('INSERT INTO threads(id,owner,subject,brief_id) VALUES($1,$2,$3,$4)',[threadId,p.account,name,contextBrief ?? null]);
      const job = randomUUID();
      const payload: BriefInput = {name,organization,thread_id:threadId,question:display || name || 'Prepare a brief',channel:p.channel,
        external:body.allow_external === true,meeting_id:meeting,selected,selection};
      const options = (!name || selected) ? [] : (await candidatesFor(c,p.account,name,'person',connection ?? undefined))
        .filter(candidate => sameSubject(candidate.label,candidate.qualifier,name,organization));
      if (options.length > 1) {
        const expires = new Date(Date.now()+600_000).toISOString();
        const id = randomUUID();
        const choices = options.slice(0,3);
        await c.query(`INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input,state,stage)
          VALUES($1,$2,$3,'brief',$4,$5,'waiting_input','Choose a person')`,[job,p.account,connection,key,payload]);
        await c.query('INSERT INTO resolutions(id,job_id,candidates,expires_at) VALUES($1,$2,$3,$4)',[id,job,JSON.stringify(choices),expires]);
        return { job_id:job,thread_id:threadId,resolution_id:id,expires_at:expires,candidates:choices.map(({candidate_id,label,qualifier})=>({candidate_id,label,qualifier})) };
      }
      if (options.length === 1) {
        payload.selection = options[0];
        connection ??= options[0].connection ?? null;
      }
      await c.query("INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input) VALUES($1,$2,$3,'brief',$4,$5)",[job,p.account,connection,key,payload]);
      return {job_id:job,thread_id:threadId};
    });
  });
}

export async function selectCandidate(db:Pool,p:Principal,resolution:string,candidate:string,key:string) {
  return transaction(db,async c => {
    await lockPrincipal(c,p);
    return receipt(c,p.account,'resolution',key,{resolution,candidate},async () => {
      const row = (await c.query<{job_id:string; candidates:SubjectCandidate[]; choice:string|null; expired:boolean; input:BriefInput}>(`
        SELECT r.job_id,r.candidates,r.choice,r.expires_at<=now() AS expired,j.input FROM resolutions r JOIN work_jobs j ON j.id=r.job_id
        LEFT JOIN connections c ON c.id=j.connection_id WHERE r.id=$1 AND j.owner=$2 AND
        (j.connection_id IS NULL OR (c.owner=$2 AND ${grantActive})) FOR UPDATE OF r,j`,[resolution,p.account])).rows[0];
      if (!row) throw problem(404,'Choice unavailable.');
      if (row.choice) {
        if (row.choice !== candidate) throw problem(409,'A different person is already selected.');
        return {job_id:row.job_id};
      }
      if (row.expired) throw problem(410,'Choice expired. Search again.');
      const selection = row.candidates.find(item=>item.candidate_id===candidate);
      if (!selection) throw problem(422,'Choose one of the displayed people.');
      if (selection.connection && !(await c.query(`SELECT 1 FROM connections c WHERE c.id=$1 AND c.owner=$2 AND ${grantActive}`,
      [selection.connection,p.account])).rowCount) throw problem(404,'Choice unavailable.');
      await c.query(`UPDATE work_jobs SET state='queued',stage='Queued',input=$2,connection_id=COALESCE(connection_id,$3),run_after=now()
        WHERE id=$1`,[row.job_id,{...row.input,selection,name:selection.label,organization:selection.qualifier},selection.connection ?? null]);
      await c.query('UPDATE resolutions SET choice=$2 WHERE id=$1',[resolution,candidate]);
      return {job_id:row.job_id};
    });
  });
}

export async function viewJob(db:Pool,owner:string,id:string) {
  const row = (await db.query(`SELECT j.id,j.state,j.stage,j.result FROM work_jobs j LEFT JOIN connections c ON c.id=j.connection_id
    WHERE j.id=$1 AND j.owner=$2 AND (j.connection_id IS NULL OR (c.owner=$2 AND ${grantActive}))`,[id,owner])).rows[0];
  if (!row) throw problem(404,'Job not found.');
  const result = row.result as {brief_id?:string;people?:{brief_id:string}[];thread_id?:string;topic_personal_updated?:boolean} | null;
  if (result?.brief_id) {
    const brief = await briefView(db,owner,result.brief_id);
    row.result = brief.answer.outcome === 'unavailable' || brief.answer.missing.includes('evidence')
      ? {brief_id:brief.id,brief}
      : {...result,brief,...(result.topic_personal_updated&&result.thread_id?
        {personal:await readTopicPersonal(db,owner,result.thread_id)}:{})};
  }
  return row as { id:string; state:string; stage:string; result: (typeof result & {brief?:Brief}) | null };
}

export async function putBrief(c:PoolClient,owner:string,connection:string|null,subject:string,title:string,answer:Answer) {
  await c.query('INSERT INTO briefs(id,owner,connection_id,subject,title,answer) VALUES($1,$2,$3,$4,$5,$6)',
    [answer.answer_id,owner,connection,subject,title,answer]);
  return answer.answer_id;
}
