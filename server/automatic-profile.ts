import type { Pool,PoolClient } from 'pg';
import type { BeforehiConfig } from './config.ts';
import { draftProfileDescription } from './profile-description.ts';

export type DescriptionStatus='ready'|'pending'|'failed'|'manual';

export async function invalidateSourceDescription(c:PoolClient,owner:string) {
  await c.query(`INSERT INTO source_descriptions(owner,revision,status) VALUES($1,gen_random_uuid(),'pending')
    ON CONFLICT(owner) DO UPDATE SET description='',private_ids='{}',status='pending',
      revision=excluded.revision,attempts=0,run_after=now() WHERE source_descriptions.status<>'manual'`,[owner]);
}

/** Called in the transaction that first makes a new source's evidence available. */
export async function scheduleSourceDescription(c:PoolClient,owner:string,aboutText?:string,language?:unknown) {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('profile-description:' || $1,0))",[owner]);
  const {rows:[{count}]}=await c.query<{count:number}>(`SELECT count(*)::int FROM profile_sources
    WHERE owner=$1 AND refresh_status<>'revoked' AND (summary<>'' OR facts<>'[]'::jsonb OR projects<>'[]'::jsonb)`,[owner]);
  const direct=count===1&&aboutText&&aboutText.length<=320?aboutText:'';
  const locale=typeof language==='string'&&language.length<=35&&/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language)?language:null;
  await c.query(`INSERT INTO source_descriptions(owner,revision,status,description,language)
    VALUES($1,gen_random_uuid(),$2,$3,COALESCE($4,'en')) ON CONFLICT(owner) DO UPDATE SET
      revision=excluded.revision,status=excluded.status,run_after=now(),attempts=0,
      language=COALESCE($4,source_descriptions.language),
      description=CASE WHEN excluded.status='ready' THEN excluded.description ELSE source_descriptions.description END,
      private_ids=CASE WHEN excluded.status='ready' THEN '{}'::uuid[] ELSE source_descriptions.private_ids END`,
    [owner,direct?'ready':'pending',direct,locale]);
}

export async function runSourceDescription(db:Pool,config:BeforehiConfig,owner?:string) {
  const {rows:[job]}=await db.query<{owner:string;revision:string;language:string;attempts:number}>(`
    WITH due AS (SELECT owner FROM source_descriptions WHERE status='pending' AND run_after<=now()
      AND ($1::uuid IS NULL OR owner=$1) ORDER BY run_after,owner LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE source_descriptions d SET run_after=now()+interval '90 seconds',attempts=d.attempts+1
      FROM due WHERE d.owner=due.owner RETURNING d.owner,d.revision,d.language,d.attempts`,[owner??null]);
  if(!job)return false;
  const claim=[job.owner,job.revision,job.attempts];
  const current="owner=$1 AND revision=$2 AND attempts=$3 AND status='pending'";
  try {
    let sources:string[]=[];
    const {description}=await draftProfileDescription(db,job.owner,job.language,config,ids=>{sources=ids;});
    await db.query(`UPDATE source_descriptions SET status='ready',description=$4,
      private_ids=ARRAY(SELECT id FROM profile_sources WHERE owner=$1 AND provider='github_private' AND id=ANY($5::uuid[]))
      WHERE `+current,[...claim,description,sources]);
  } catch(error) {
    const retry=Boolean(process.env.OPENAI_API_KEY)&&process.env.BEFOREHI_PAID==='1'&&job.attempts<2&&
      (error as {statusCode?:number}).statusCode!==422;
    await db.query("UPDATE source_descriptions SET status=$4,run_after=now()+interval '5 seconds' WHERE "+current,
      [...claim,retry?'pending':'failed']);
  }
  return true;
}
