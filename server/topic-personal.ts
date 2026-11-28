import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { receipt } from './accounts.ts';
import { field, fields, idField, problem } from './input.ts';
import { grantActive } from './personal.ts';
import type { TopicProposal } from './topic-chat.ts';

export type TopicNote = {id:string;text:string};
export type TopicPersonal = {version:number;marked:boolean;notes:TopicNote[];conversation?:string};
export type TopicEdit =
  | {action:'add_note';text:string}
  | {action:'edit_note';note_id:string;text:string}
  | {action:'remove_note';note_id:string}
  | {action:'mark';marked:boolean}
  | {action:'set_conversation';text:string};

const visibleTopic = `
  SELECT x.owner,x.topic_kind,x.topic_key FROM topic_threads x
  JOIN threads t ON t.owner=x.owner AND t.id=x.thread_id
  LEFT JOIN briefs b ON b.owner=x.owner AND b.id::text=COALESCE(x.context->>'brief_id',t.brief_id::text)
  LEFT JOIN meetings m ON m.owner=x.owner AND m.id::text=x.context->>'meeting_id'
  LEFT JOIN connections c ON c.owner=x.owner AND c.id=COALESCE(m.connection_id,b.connection_id)
  WHERE x.owner=$1 AND x.thread_id=$2
    AND (x.context->>'meeting_id' IS NULL OR m.id IS NOT NULL)
    AND (COALESCE(m.connection_id,b.connection_id) IS NULL OR ${grantActive})
`;

export async function readTopicPersonal(client:Pool|PoolClient,owner:string,thread:string):Promise<TopicPersonal|undefined> {
  const {rows:[state]}=await client.query<TopicPersonal&{conversation:string|null}>(`
    WITH topic AS (${visibleTopic})
    SELECT COALESCE(p.version,0) AS version,COALESCE(p.marked,false) AS marked,p.conversation,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',n.id,'text',n.text) ORDER BY n.created_at,n.id)
        FROM topic_notes n WHERE (n.owner,n.topic_kind,n.topic_key)=(t.owner,t.topic_kind,t.topic_key)),'[]') AS notes
    FROM topic t LEFT JOIN topic_personal p USING(owner,topic_kind,topic_key)`,[owner,thread]);
  if(!state)return;
  const {conversation,...rest}=state;
  return conversation?{...rest,conversation}:rest;
}

export function parseEdit(value:unknown):TopicEdit {
  const body=fields(value);
  const {action}=body;
  if(action==='add_note')return {action,text:field(body.text,1000,'note')};
  if(action==='edit_note')return {action,note_id:idField(body.note_id),text:field(body.text,1000,'note')};
  if(action==='remove_note')return {action,note_id:idField(body.note_id)};
  if(action==='mark'&&typeof body.marked==='boolean')return {action,marked:body.marked};
  if(action==='set_conversation')return {action,text:field(body.text,1000,'conversation starter')};
  throw problem(400,'Invalid brief action.');
}

export async function applyTopicEdit(c:PoolClient,owner:string,thread:string,edit:TopicEdit,version:number) {
  if(!Number.isSafeInteger(version)||version<0)throw problem(400,'Invalid brief version.');
  const {rows:[binding]}=await c.query<{topic_kind:string;topic_key:string}>(visibleTopic,[owner,thread]);
  if(!binding)throw problem(404,'Topic not found.');
  const key=[owner,binding.topic_kind,binding.topic_key];
  await c.query(`INSERT INTO topic_personal(owner,topic_kind,topic_key) VALUES($1,$2,$3)
    ON CONFLICT(owner,topic_kind,topic_key) DO NOTHING`,key);
  const {rows:[current]}=await c.query<{version:number;marked:boolean;conversation:string|null}>(`
    SELECT version,marked,conversation FROM topic_personal
    WHERE (owner,topic_kind,topic_key)=($1,$2,$3) FOR UPDATE`,key);
  if(current.version!==version)throw problem(409,'Brief changed. Refresh it and try again.');
  if(edit.action==='add_note') {
    const {rows:[{count}]}=await c.query<{count:number}>(`SELECT count(*)::int AS count FROM topic_notes
      WHERE (owner,topic_kind,topic_key)=($1,$2,$3)`,key);
    if(count>=50)throw problem(422,'This Brief already has 50 notes. Remove a note before adding another.');
    await c.query('INSERT INTO topic_notes(owner,topic_kind,topic_key,id,text) VALUES($1,$2,$3,$4,$5)',[...key,randomUUID(),edit.text]);
  } else if(edit.action==='edit_note'||edit.action==='remove_note') {
    const predicate='WHERE (owner,topic_kind,topic_key)=($1,$2,$3) AND id=$4';
    const result=edit.action==='edit_note'?
      await c.query('UPDATE topic_notes SET text=$5 '+predicate,[...key,edit.note_id,edit.text]):
      await c.query('DELETE FROM topic_notes '+predicate,[...key,edit.note_id]);
    if(!result.rowCount)throw problem(404,'Note not found.');
  }
  await c.query(`UPDATE topic_personal SET version=version+1,marked=$4,conversation=$5
    WHERE (owner,topic_kind,topic_key)=($1,$2,$3)`,[...key,edit.action==='mark'?edit.marked:current.marked,
    edit.action==='set_conversation'?edit.text:current.conversation]);
  const state=await readTopicPersonal(c,owner,thread);
  if(!state)throw problem(404,'Topic not found.');
  return state;
}

export async function confirmTopicProposal(c:PoolClient,owner:string,thread:string,jobId:string,approved:boolean,key:string) {
  if(!await readTopicPersonal(c,owner,thread))throw problem(404,'Topic not found.');
  return receipt(c,owner,'topic-proposal',key,{thread,jobId,approved},async()=>{
    const {rows:[job]}=await c.query<{proposal:TopicProposal|null}>(`
      SELECT j.result->'topic_proposal' AS proposal FROM work_jobs j
      LEFT JOIN connections c ON c.owner=j.owner AND c.id=j.connection_id
      WHERE j.id=$1 AND j.owner=$2 AND j.kind='brief' AND j.input->>'thread_id'=$3
        AND j.state IN ('done','partial') AND (j.connection_id IS NULL OR ${grantActive})
      FOR UPDATE OF j`,[jobId,owner,thread]);
    const proposal=job?.proposal;
    if(!proposal||proposal.resolved)throw problem(409,'This proposal is no longer available.');
    const edit=approved?parseEdit(proposal.edit):undefined;
    const state=edit?await applyTopicEdit(c,owner,thread,edit,proposal.version):await readTopicPersonal(c,owner,thread);
    const change=edit?{topic_change:edit}:{};
    await c.query(`UPDATE work_jobs SET result=jsonb_set(result,'{topic_proposal,resolved}','true') || $2::jsonb
      WHERE id=$1`,[jobId,change]);
    return {...state,...change};
  });
}
