import Fastify from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { install, digest, allowUsage } from './db.ts';
import { meteredStt } from './deepgram.ts';
import type { EventInfo } from './types.ts';
import { beforehiApi } from './beforehi-api.ts';
import { beforehiConfig } from './config.ts';
import type { BeforehiConfig } from './config.ts';
import { structuredLog } from './logs.ts';
import { serveBuild } from './static.ts';

const defaults = { saved:false, met:false, note:'', recipient:'' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function problem(statusCode:number,message:string) { return Object.assign(new Error(message),{statusCode}); }
function textBody(body:unknown,max:number,required=false) {
  const value=(body as {text?:unknown})?.text;
  if (typeof value!=='string' || value.length>max || (required && !value.trim())) throw problem(400,'Enter a valid text.');
  return value.trim();
}
const resultColumns = "results, query, mode, intent->>'goal' AS goal, roster_size";
const completedSearch = `SELECT ${resultColumns} FROM searches WHERE owner=$1 AND event_id=$2 AND status='done'`;
const latest = completedSearch + " ORDER BY (mode='match') DESC,created_at DESC,id DESC LIMIT 1";
export function validWav(b:Buffer) {
  return Buffer.isBuffer(b) && b.length>=46 && b.length<=44+16000*2*60 && b.toString('ascii',0,4)==='RIFF'
    && b.readUInt32LE(4)===b.length-8 && b.toString('ascii',8,16)==='WAVEfmt ' && b.readUInt32LE(16)===16
    && b.readUInt16LE(20)===1 && b.readUInt16LE(22)===1 && b.readUInt32LE(24)===16000
    && b.readUInt32LE(28)===32000 && b.readUInt16LE(32)===2 && b.readUInt16LE(34)===16 && b.toString('ascii',36,40)==='data'
    && b.readUInt32LE(40)===b.length-44 && (b.length-44)%2===0;
}
export async function buildApi(db:Pool, stt=meteredStt(db), config: BeforehiConfig = beforehiConfig()) {
  const app=Fastify({bodyLimit:2_000_000,logger:false,trustProxy:['127.0.0.1/32','::1/128'],genReqId:()=>randomUUID(),requestIdHeader:false});
  const origins=(process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173').split(',').map(s=>s.trim());
  await app.register(cors,{origin:origins,methods:['GET','POST','PATCH','PUT','DELETE','OPTIONS'],
    allowedHeaders:['authorization','content-type','if-match'],exposedHeaders:['etag']});
  app.addHook('onRequest', async (req, reply) => {
    if (/^\/api(?:[/?]|$)/.test(req.url)) reply.header('Cache-Control','private, no-store');
  });
  if (process.env.BEFOREHI_LOG === 'structured') app.addHook('onResponse', async (req, reply) => {
    if (req.routeOptions.url === '/health') return;
    structuredLog(reply.statusCode >= 500 ? 'error' : reply.statusCode >= 400 ? 'warn' : 'info', 'api.response',
      {trace:req.id,route:req.routeOptions.url,method:req.method,status:reply.statusCode,ms:reply.elapsedTime});
  });
  app.addContentTypeParser('audio/wav',{parseAs:'buffer'},(_req,body,done)=>done(null,body));
  app.setErrorHandler((err,_,reply)=>{
    const status=(err as {statusCode?:number}).statusCode??500;
    reply.code(status).send({error:status>=500 && status!==503 ? 'Service unavailable.' : (err as Error).message});
  });
  app.get('/health',async()=>{ await db.query('SELECT 1'); return {ok:true}; });
  app.get('/healthz',async(req,reply)=>{
    await db.query('SELECT 1');
    return reply.header('Cache-Control','no-store').send({ok:true,service:'beforehi',release:process.env.BEFOREHI_RELEASE || 'local'});
  });
  if (process.env.BEFOREHI_DIST) serveBuild(app,process.env.BEFOREHI_DIST);
  async function quota(key:string,limit:number) { if (!await allowUsage(db,key,limit)) throw problem(429,'Hourly limit reached. Try later.'); }
  async function transcribe(body:unknown,scope:string,account?:string) {
    try {
      if (!Buffer.isBuffer(body)||!validWav(body)) throw problem(400,'Expected mono 16 kHz PCM WAV, up to one minute.');
      await quota('voice:'+scope,30); await quota('all:voice',300);
      try { const text=await stt(body,account); if(!text.trim())throw Error(); return {text}; }
      catch { throw problem(503,'Transcription unavailable. Type or try again.'); }
    } finally { if(Buffer.isBuffer(body))body.fill(0); }
  }
  app.post('/api/sessions',async(req,reply)=>{ await quota('install:'+digest(req.ip),30); reply.code(201); return install(db); });
  await app.register(async v1 => beforehiApi(v1,db,config,
    (audio,account)=>transcribe(audio,'account:'+account,account)),{prefix:'/api/v1'});
  await app.register(async api=>{
    api.decorateRequest('owner','');
    api.decorateRequest('voiceAccount','');
    const owner=(r:unknown)=>(r as {owner:string}).owner;
    api.addHook('preHandler',async req=>{
      const match=/^Bearer ([\w-]{43})$/.exec(req.headers.authorization??'');
      if (!match) throw problem(401,'Session required.');
      const row=await db.query(`SELECT i.id,ai.account_id FROM installations i
        LEFT JOIN account_installations ai ON ai.installation_id=i.id WHERE i.token_hash=$1`,[digest(match[1])]);
      if (!row.rowCount) throw problem(401,'Session expired.');
      (req as typeof req & {owner:string}).owner=row.rows[0].id;
      (req as typeof req & {voiceAccount?:string}).voiceAccount=row.rows[0].account_id??undefined;
    });
    api.get('/profile',async(req)=>({text:(await db.query('SELECT profile FROM installations WHERE id=$1',[owner(req)])).rows[0].profile}));
    api.put('/profile',async(req)=>{const text=textBody(req.body,1600); await db.query('UPDATE installations SET profile=$2 WHERE id=$1',[owner(req),text]); return {text};});
    api.post('/transcriptions',req=>transcribe(req.body,owner(req),(req as typeof req & {voiceAccount?:string}).voiceAccount));
    api.post('/searches',async(req,reply)=>{
      const options = req.body as { eventId?: unknown; mode?: unknown } | null;
      const mode = options?.mode ?? 'match';
      const eventId = options?.eventId;
      if (mode !== 'match' && mode !== 'browse') throw problem(400,'Invalid search mode.');
      if (eventId !== undefined && (typeof eventId !== 'string' || !eventId || eventId.length > 200)) throw problem(400,'Invalid conference.');
      if (mode === 'browse' && !eventId) throw problem(400,'Choose a conference first.');
      const query = mode === 'browse' ? 'Public profiles' : textBody(req.body,2000,true);
      let selected: EventInfo | undefined;
      if (eventId) {
        const event = await db.query(`SELECT info FROM events e WHERE e.id=$2 AND EXISTS(
          SELECT 1 FROM searches WHERE owner=$1 AND event_id=e.id AND status='done')`, [owner(req), eventId]);
        if (!event.rowCount) throw problem(404,'Conference not found.');
        selected = event.rows[0].info;
      }
      await quota('search:'+owner(req),30); await quota('all:search',300);
      const id = randomUUID();
      await db.query(`INSERT INTO searches(id,owner,query,profile,selected,mode)
        SELECT $2,id,$3,profile,$4,$5 FROM installations WHERE id=$1`, [owner(req),id,query,selected ?? null,mode]);
      reply.code(202); return {id};
    });
    type JobParams = {Params:{id:string}};
    api.get<JobParams>('/searches/:id',async req=>{
      if (!uuid.test(req.params.id)) throw problem(404,'Search not found.');
      const r=await db.query('SELECT id,status,stage,choices,event_id,error FROM searches WHERE owner=$1 AND id=$2',[owner(req),req.params.id]);
      if (!r.rowCount) throw problem(404,'Search not found.');
      const j=r.rows[0];
      return {id:j.id,status:j.status,stage:j.stage,choices:j.status==='choice'?(j.choices as EventInfo[]).map(e=>({id:e.id,name:e.name,detail:e.detail})):undefined,eventId:j.event_id??undefined,error:j.error??undefined};
    });
    api.post<JobParams>('/searches/:id/cancel',async req=>{
      if (!uuid.test(req.params.id)) throw problem(404,'Search not found.');
      const r=await db.query("UPDATE searches SET status='failed',stage='Cancelled',error='Search cancelled.',lease=NULL,lease_until=NULL WHERE owner=$1 AND id=$2 AND status IN ('working','choice','queued') RETURNING id",[owner(req),req.params.id]);
      if (!r.rowCount && !(await db.query('SELECT 1 FROM searches WHERE owner=$1 AND id=$2',[owner(req),req.params.id])).rowCount) throw problem(404,'Search not found.');
      return {id:req.params.id};
    });
    api.post<JobParams>('/searches/:id/choice',async(req)=>{
      const choice=(req.body as {id?:unknown})?.id;
      if (!uuid.test(req.params.id) || typeof choice!=='string' || choice.length>200) throw problem(400,'Invalid choice.');
      const r=await db.query(`UPDATE searches SET selected=(SELECT e FROM jsonb_array_elements(choices) e WHERE e->>'id'=$3 LIMIT 1),
        status='queued',stage='Queued',attempts=0 WHERE owner=$1 AND id=$2 AND status='choice'
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(choices) e WHERE e->>'id'=$3) RETURNING id`,[owner(req),req.params.id,choice]);
      if (!r.rowCount) {
        const saved=await db.query("SELECT id FROM searches WHERE owner=$1 AND id=$2 AND selected->>'id'=$3",[owner(req),req.params.id,choice]);
        if (!saved.rowCount) throw problem(404,'Choice unavailable.');
      }
      return {id:req.params.id};
    });
    api.get('/conferences',async req=>{
      const r=await db.query(`SELECT e.info, saved.total AS "savedCount" FROM events e JOIN
        (SELECT event_id,max(created_at) AS newest FROM searches WHERE owner=$1 AND status='done' GROUP BY event_id) s
        ON s.event_id=e.id
        CROSS JOIN LATERAL (SELECT count(*)::integer AS total FROM contacts
          WHERE owner=$1 AND event_id=e.id AND state @> '{"saved":true}'::jsonb) saved
        ORDER BY s.newest DESC`,[owner(req)]);
      return r.rows.map(({info:e,savedCount})=>({
        id:e.id,name:e.name,detail:e.detail,shareUrl:e.url,savedCount,start:e.start,end:e.end,timezone:e.timezone,
      }));
    });
    api.get<{Params:{event:string};Querystring:{search?:string;summary?:string}}>('/conferences/:event/attendees',async req=>{
      const args=[owner(req),req.params.event];
      const search = req.query.search;
      if (search !== undefined && (typeof search !== 'string' || !uuid.test(search))) throw problem(400,'Invalid search ID.');
      const result = search
        ? await db.query(completedSearch + ' AND id=$3', [...args, search])
        : await db.query(latest,args);
      if (!result.rowCount) throw problem(404,'Conference not found.');
      const contacts=await db.query('SELECT person_id,state,card FROM contacts WHERE owner=$1 AND event_id=$2',args);
      const state=new Map(contacts.rows.map(r=>[r.person_id,r.state]));
      const job = result.rows[0];
      const cards=job.results as {id:string}[];
      const shown=new Set(cards.map(c=>c.id));
      const attendees = [...cards.map(person=>({person,contact:{...defaults,...state.get(person.id)}})),
        ...contacts.rows.filter(r=>r.state.saved && !shown.has(r.person_id)).map(r=>({person:r.card,contact:{...defaults,...r.state},savedOnly:true}))];
      if (req.query.summary === '1') {
        const rosterSize: number = job.roster_size ?? (await db.query(
          'SELECT count(*)::integer AS size FROM event_people WHERE event_id=$1', [req.params.event],
        )).rows[0].size;
        return { attendees, summary: { mode: job.mode, goal: job.goal || job.query, rosterSize } };
      }
      return attendees;
    });
    api.patch<{Params:{event:string;person:string}}>('/conferences/:event/contacts/:person',async req=>{
      const {event,person}=req.params, body=req.body as Partial<typeof defaults>;
      if (!body || typeof body!=='object' || Array.isArray(body) || !Object.keys(body).length ||
        Object.entries(body).some(([k,v])=> !Object.hasOwn(defaults,k) || typeof v!==typeof defaults[k as keyof typeof defaults]) ||
        (body.note?.length??0)>2000 || (body.recipient && !/^@?[a-z][a-z0-9_]{3,30}[a-z0-9]$/i.test(body.recipient))) throw problem(400,'Invalid contact change.');
      const r=await db.query(`WITH owned AS (SELECT card FROM contacts WHERE owner=$1 AND event_id=$2 AND person_id=$3 UNION ALL
        SELECT item FROM searches s CROSS JOIN LATERAL jsonb_array_elements(s.results) AS item
        WHERE s.owner=$1 AND s.event_id=$2 AND s.status='done' AND item->>'id'=$3 LIMIT 1)
        INSERT INTO contacts(owner,event_id,person_id,state,card) SELECT $1,$2,$3,$4,card FROM owned
        ON CONFLICT(owner,event_id,person_id) DO UPDATE SET state=contacts.state || excluded.state RETURNING state`,[owner(req),event,person,body]);
      if (!r.rowCount) throw problem(404,'Contact not found.');
      return {...defaults,...r.rows[0].state};
    });
  },{prefix:'/api'});
  return app;
}
