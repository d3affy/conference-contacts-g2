import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { BeforehiConfig } from './config.ts';
import { authenticate, lockPrincipal, receipt, telegramOnly } from './accounts.ts';
import type { Principal } from './accounts.ts';
import { restartTelegramSession, telegramSession } from './auth-telegram.ts';
import { deleteAccount } from './account-deletion.ts';
import { allowUsage, digest, transaction } from './db.ts';
import { chooseTransfer, confirmPairing, pairingStatus, startPairing, unlinkInstallation } from './pairing.ts';
import { bookmarkVersion, briefView, deleteBookmark, listBookmarks, listChatHistory, listHistory, pageLimit, updateBookmark, removeHistory, saveBookmark } from './personal.ts';
import { field, fields, idField, problem } from './input.ts';
import { receiveUpdate } from './telegram-bot.ts';
import { disconnect, finishCalendar, listConnections, listMeetings, startCalendar } from './calendar.ts';
import { finishLuma,lumaClientMetadata,requestLumaSync,startLuma } from './luma-oauth.ts';
import { importData } from './imports.ts';
import { directorySearch, selectCandidate, startBrief, viewJob } from './briefs.ts';
import { chatTurns,readPreferences,recentChat,savePreferences,startChat } from './chat.ts';
import { listHomeEvents } from './home-events.ts';
import { openTopic } from './topics.ts';
import { applyTopicEdit, confirmTopicProposal, parseEdit, readTopicPersonal } from './topic-personal.ts';
import { addProfileSource,advanceProfileSetup,deleteProfileSource,finishGithubProfile,readProfileSetup,startGithubProfile } from './profile-sources.ts';
import { importLinkedinArchive,refreshProfileSource } from './profile-sources.ts';
import { registerGithubPrivateApi,registerGithubPrivatePublic } from './github-private-routes.ts';
import { refreshPrivateRepo } from './github-private.ts';
import { listMemoryFacts,editMemoryFact } from './user-memory.ts';
import { draftProfileDescription } from './profile-description.ts';
import { excludeImportedProject } from './project-exclusions.ts';
import { invalidateSourceDescription } from './automatic-profile.ts';

type Id = {Params: {id: string}};
type Page = {Querystring: {limit?: string; cursor?: string}};

function providerReturnPage(provider:string,message:string,username='',startParam='onboarding',autoReturn=false) {
  const url=/^[a-z0-9_]{5,32}$/i.test(username)?'https://t.me/'+username+'?startapp='+encodeURIComponent(startParam):'';
  const back=url?'<p><a href="'+url+'">Open BeforeHi in Telegram</a></p>':'';
  const redirect=url&&autoReturn?'<meta http-equiv="refresh" content="0;url='+url+'">':'';
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'+
    redirect+'<title>BeforeHi · '+provider+'</title><p>'+message+'</p>'+back+'</html>';
}

export async function beforehiApi(app: FastifyInstance, db: Pool, config: BeforehiConfig,
  transcribe:(audio:unknown,account:string)=>Promise<{text:string}>) {
  const pairingSecret = () => {
    const key = config.pairingSecret ?? config.botToken;
    if (!key) throw problem(503, 'Device linking is unavailable.');
    return key;
  };
  async function limit(key: string, maximum: number) {
    if (!await allowUsage(db, key, maximum)) throw problem(429, 'Too many attempts. Try later.');
  }
  registerGithubPrivatePublic(app,db,config);
  app.get('/connections/luma/client.json', (_req,reply) =>
    reply.header('Cache-Control','public, max-age=300').send(lumaClientMetadata(config)));
  app.get<{Querystring:{state?:string;code?:string;error?:string;iss?:string}}>('/connections/luma/callback', async(req,reply)=>{
    const {connected,telegram,startParam}=await finishLuma(db,config,req.query);
    return reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer')
      .header('Content-Security-Policy',"default-src 'none'; base-uri 'none'").type('text/html; charset=utf-8')
      .send(providerReturnPage('Luma',connected?'Luma connected. Return to BeforeHi to see your upcoming events.':
        'Connection cancelled. Return to BeforeHi to continue.',telegram?config.botUsername:undefined,startParam,true));
  });
  app.post('/auth/telegram', {bodyLimit: 12_000}, async req => {
    if (!config.botToken) throw problem(503, 'Telegram sign-in is unavailable.');
    await limit('telegram:ip:' + digest(req.ip), 120);
    return telegramSession(db, field(fields(req.body).initData, 8192, 'Telegram authorization'), config.botToken);
  });
  app.post('/auth/telegram/restart', {bodyLimit: 1024}, async req => {
    if (!config.botToken) throw problem(503, 'Telegram sign-in is unavailable.');
    await limit('telegram:ip:' + digest(req.ip), 120);
    return restartTelegramSession(db, field(fields(req.body).restart_token, 512, 'Restart token'), config.botToken);
  });
  app.post('/telegram/webhook', {bodyLimit: 64_000}, async req => {
    await receiveUpdate(db, config, req.headers['x-telegram-bot-api-secret-token'], req.body);
    return {ok: true};
  });
  app.get<{Querystring: {state?: string; code?: string; error?: string}}>('/calendar/callback', async (req, reply) => {
    const {connected,telegram} = await finishCalendar(db, config, req.query);
    return reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer')
      .header('Content-Security-Policy',"default-src 'none'; base-uri 'none'").type('text/html; charset=utf-8')
      .send(providerReturnPage('Calendar',connected?'Calendar connected. Return to BeforeHi to continue.':
        'Calendar connection cancelled. You can continue in BeforeHi.',telegram?config.botUsername:undefined));
  });
  app.get<{Querystring:{state?:string;code?:string;error?:string}}>('/profile/github/callback',async(req,reply)=>{
    const {connected,telegram}=await finishGithubProfile(db,config,req.query);
    return reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer')
      .header('Content-Security-Policy',"default-src 'none'; base-uri 'none'").type('text/html; charset=utf-8')
      .send(providerReturnPage('GitHub',connected?'GitHub projects imported. Return to BeforeHi to continue.':
        'GitHub connection cancelled. You can continue in BeforeHi.',telegram?config.botUsername:undefined));
  });

  await app.register(async api => {
    const principals = new WeakMap<FastifyRequest, Principal>();
    const principal = (req: FastifyRequest) => principals.get(req)!;
    registerGithubPrivateApi(api,db,config,principal);
    api.addHook('preHandler', async req => {
      principals.set(req, await authenticate(db, req.headers.authorization));
    });

    api.get('/session', async req => {
      const p = principal(req);
      const account = await db.query<{linked: boolean; devices: number}>(`SELECT telegram_user_id IS NOT NULL AS linked,
        (SELECT count(*)::int FROM account_installations WHERE account_id=$1) AS devices FROM accounts WHERE id=$1`, [p.account]);
      return { channel: p.channel, linked: account.rows[0].linked, devices: account.rows[0].devices };
    });
    api.delete('/account', {bodyLimit: 1024}, async req => {
      const p = principal(req);
      const body = fields(req.body ?? {});
      if (body.confirm !== true) throw problem(400, 'Confirm that you want to delete your account.');
      return deleteAccount(db, p, config.botToken);
    });
    api.get<{Querystring:{stay?:string}}>('/calendar/connect', async req => {
      const p = principal(req);
      await limit('calendar:connect:' + p.account, 12);
      return startCalendar(db, p, config,req.query.stay==='1');
    });
    api.post('/connections/luma/start', async req=>{
      const p=principal(req);
      await limit('luma:connect:'+p.account,12);
      return startLuma(db,p,config,fields(req.body??{}).return_to==='settings');
    });
    api.post<Id>('/connections/:id/sync', async(req,reply)=>{
      const p=principal(req);
      await limit('luma:sync:'+p.account,30);
      return reply.code(202).send(await requestLumaSync(db,p,idField(req.params.id)));
    });
    api.get('/connections', req => listConnections(db, principal(req).account));
    api.get('/meetings', req => listMeetings(db, principal(req).account));
    api.get('/home-events', req => listHomeEvents(db, principal(req).account));
    api.post('/transcriptions',req=>transcribe(req.body,principal(req).account));
    api.post('/imports', {bodyLimit:1_300_000}, async (req, reply) => {
      const p = principal(req);
      await limit('imports:' + p.account, 20);
      return reply.code(202).send(await importData(db, p, req.body));
    });
    api.get<{Querystring:{q?:string;kind?:string;context_id?:string}}>('/directory', req => directorySearch(db, principal(req),
      field(req.query.q,120,'search'), req.query.kind ?? 'person', req.query.context_id ? idField(req.query.context_id) : undefined));
    api.post('/demo', {bodyLimit:2048}, async (req, reply) => {
      if (process.env.BEFOREHI_DEMO !== '1' || !config.origin) throw problem(404,'Demo unavailable.');
      const p = principal(req);
      const body = fields(req.body);
      const goal = field(body.goal ?? 'Show the programme',600,'goal');
      const key = field(body.client_request_id,100,'request key');
      await limit('demo:' + p.account, 30);
      const result = await transaction(db,async c => {
        await lockPrincipal(c,p);
        return receipt(c,p.account,'demo',key,{goal},async () => {
          const job = randomUUID();
          await c.query("INSERT INTO work_jobs(id,owner,kind,input_key,input) VALUES($1,$2,'event',$3,$4)",
            [job,p.account,'demo:' + key,{demo:true,goal}]);
          return {job_id:job};
        });
      });
      return reply.code(202).send(result);
    });
    api.delete<Id>('/connections/:id', async (req, reply) => {
      await disconnect(db, principal(req), idField(req.params.id), config);
      return reply.code(204).send();
    });
    api.post('/pairings', async (req, reply) => {
      const p = principal(req);
      await limit('pairing:start:' + p.account, 10);
      const result = await startPairing(db, p, pairingSecret(),fields(req.body??{}).resume===true);
      const username = (config.botUsername ?? '').replace(/^@/, '');
      const telegram_url = /^[a-z0-9_]{5,32}$/i.test(username)
        ? `https://t.me/${username}?startapp=pair_${result.link_token}` : undefined;
      return reply.code(201).send(telegram_url ? {...result, telegram_url} : result);
    });
    api.post('/pairings/confirm', {bodyLimit: 1024}, async (req, reply) => {
      const p = principal(req);
      telegramOnly(p);
      const bucket = Math.floor(Date.now() / 300_000);
      await limit('pairing:attempt:' + p.account + ':' + bucket, 5);
      await limit('pairing:attempt-ip:' + digest(req.ip) + ':' + bucket, 20);
      const body = fields(req.body);
      const credential = typeof body.link_token === 'string' ? body.link_token : field(body.code, 8, 'link code');
      const result = await confirmPairing(db, p, credential, pairingSecret(), typeof body.link_token === 'string' ? 'link_token' : 'code');
      return reply.code(result.status === 'linked' ? 200 : 409).send(result);
    });
    api.get<Id>('/pairings/:id', req => pairingStatus(db, principal(req), idField(req.params.id)));
    api.post<Id>('/pairings/:id/legacy-choice', {bodyLimit: 2048}, async req => {
      const body = fields(req.body);
      return chooseTransfer(db, principal(req), idField(req.params.id), body.choice, body.revision, config);
    });
    api.delete('/pairings/current', async (req, reply) => {
      await unlinkInstallation(db, principal(req));
      return reply.code(204).send();
    });

    api.get<Id>('/briefs/:id', req => briefView(db, principal(req).account, idField(req.params.id)));
    api.get<Id>('/briefs/:id/bookmark', async req => {
      const owner=principal(req).account;
      const brief=await briefView(db,owner,idField(req.params.id));
      const {rows}=await db.query(`SELECT id,brief_id,pinned,upcoming,version FROM bookmarks
        WHERE owner=$1 AND (brief_id=$2 OR event_id=$3) ORDER BY (brief_id=$2) DESC LIMIT 1`,
        [owner,brief.id,brief.answer.event?.id ?? null]);
      return {bookmark:rows[0] ?? null};
    });
    api.get('/preferences', req => readPreferences(db, principal(req).account));
    api.patch('/preferences',{bodyLimit:4096},req=>savePreferences(db,principal(req),req.body));
    api.get('/profile/setup',req=>readProfileSetup(db,principal(req).account,config));
    api.post('/profile/description',{bodyLimit:1024},async req=>{
      const p=principal(req);
      await limit('profile:description:'+p.account,10);
      return draftProfileDescription(db,p.account,fields(req.body??{}).language,config);
    });
    api.get<{Querystring:{q?:string;offset?:string}}>('/profile/memory',req=>{
      const p=principal(req);
      const offset=Number(req.query.offset??0);
      if(!Number.isSafeInteger(offset)||offset<0)throw problem(400,'Invalid offset.');
      return listMemoryFacts(db,p.account,config,String(req.query.q??'').slice(0,160),offset);
    });
    api.patch<Id>('/profile/memory/:id',{bodyLimit:4096},async(req,reply)=>{
      await editMemoryFact(db,principal(req),req.params.id,field(fields(req.body).text,600,'memory'),config);
      return reply.code(204).send();
    });
    api.delete<Id>('/profile/memory/:id',async(req,reply)=>{
      await editMemoryFact(db,principal(req),req.params.id,null,config);return reply.code(204).send();
    });
    api.post('/profile/linkedin/archive',{bodyLimit:27_000_000},async(req,reply)=>{
      const p=principal(req);await limit('linkedin-archive:'+p.account,5);
      const data=fields(req.body).data;
      if(typeof data!=='string'||!data.length||data.length>26_666_668||/[^a-z0-9+/=]/iu.test(data))throw problem(400,'Choose a ZIP archive up to 20 MB.');
      const bytes=Buffer.from(data,'base64');
      if(bytes.length>20_000_000)throw problem(413,'Choose a ZIP archive up to 20 MB.');
      await importLinkedinArchive(db,p,bytes,fields(req.body).language);
      return reply.code(201).send({imported:true});
    });
    api.post<Id>('/profile/sources/:id/refresh',async req=>{
      const p=principal(req);await limit('profile-refresh:'+p.account,20);
      const id=idField(req.params.id);
      const row=(await db.query('SELECT provider FROM profile_sources WHERE owner=$1 AND id=$2',[p.account,id])).rows[0];
      if(!row)throw problem(404,'Source unavailable.');
      if(row.provider==='linkedin_archive')throw problem(400,'Upload a newer export to update this snapshot.');
      return row.provider==='github_private'?refreshPrivateRepo(db,p.account,id,config):refreshProfileSource(db,config,p.account,id);
    });
    api.patch('/profile/setup',{bodyLimit:1024},req=>advanceProfileSetup(db,principal(req),req.body,config));
    api.post('/profile/sources',{bodyLimit:2048},async(req,reply)=>{
      const p=principal(req);
      await limit('profile:source:'+p.account,20);
      return reply.code(201).send(await addProfileSource(db,p,req.body,config));
    });
    api.delete<Id>('/profile/sources/:id/projects',{bodyLimit:12_000},async(req,reply)=>{
      const p=principal(req), id=idField(req.params.id), body=fields(req.body);
      const name=field(body.name,700,'project name');
      if(typeof body.url!=='string'||body.url.length>8192)throw problem(400,'Invalid project link.');
      const project={name,url:body.url};
      await transaction(db,async c=>{
        await lockPrincipal(c,p);
        if(await excludeImportedProject(c,p.account,id,project))await invalidateSourceDescription(c,p.account);
      });
      return reply.code(204).send();
    });
    api.delete<Id>('/profile/sources/:id',async(req,reply)=>{
      await deleteProfileSource(db,principal(req),idField(req.params.id));
      return reply.code(204).send();
    });
    api.post('/profile/github/connect',async req=>{
      const p=principal(req);
      await limit('profile:github:'+p.account,12);
      return startGithubProfile(db,p,config);
    });
    api.get('/chat/recent',req=>recentChat(db,principal(req).account));
    api.get<Page>('/chat/history',req=>listChatHistory(db,principal(req).account,pageLimit(req.query.limit),req.query.cursor));
    api.post('/chat/topics/open',{bodyLimit:4096},async (req,reply)=>{
      const p=principal(req); await limit('topic:'+p.account,60);
      return reply.send(await openTopic(db,p,req.body));
    });
    api.post<Id>('/chat/topics/:id/brief',{bodyLimit:8192},async (req,reply)=>{
      const p=principal(req);
      await limit('topic-edit:'+p.account,90);
      const body=fields(req.body);
      const thread=idField(req.params.id);
      const version=body.version;
      if(typeof version!=='number')throw problem(400,'Invalid brief version.');
      const key=field(body.client_request_id,100,'request key');
      const result=await transaction(db,async c=>{
        await lockPrincipal(c,p);
        if(body.action==='confirm') {
          const job=idField(body.job_id);
          if(typeof body.approved!=='boolean')throw problem(400,'Invalid proposal decision.');
          return confirmTopicProposal(c,p.account,thread,job,body.approved,key);
        }
        const edit=parseEdit(body);
        if(!await readTopicPersonal(c,p.account,thread))throw problem(404,'Topic not found.');
        return receipt(c,p.account,'topic-edit',key,{thread,edit,version},
          ()=>applyTopicEdit(c,p.account,thread,edit,version));
      });
      return reply.send(result);
    });
    api.get<Id & {Querystring:{before?:string}}>('/chat/threads/:id',req=>chatTurns(db,principal(req).account,idField(req.params.id),req.query.before));
    api.post('/chat/turns',{bodyLimit:28_000},async (req,reply)=>{
      const p=principal(req);
      await limit('chat:'+p.account,45);
      return reply.code(202).send(await startChat(db,p,req.body));
    });
    api.post('/briefs', {bodyLimit:4096}, async (req, reply) => {
      const p = principal(req);
      await limit('brief:' + p.account, 60);
      const result = await startBrief(db,p,req.body);
      return reply.code(result.resolution_id ? 409 : 202).send(result);
    });
    api.get<Id>('/jobs/:id',req=>viewJob(db,principal(req).account,idField(req.params.id)));
    api.post<Id>('/resolutions/:id/choice',{bodyLimit:2048},async (req,reply) => {
      const body=fields(req.body);
      return reply.code(202).send(await selectCandidate(db,principal(req),idField(req.params.id),
        field(body.candidate_id,180,'person'),field(body.client_request_id,100,'request key')));
    });
    api.get<Page>('/bookmarks', req => listBookmarks(db, principal(req).account, pageLimit(req.query.limit), req.query.cursor));
    api.post('/bookmarks', {bodyLimit: 2048}, async (req, reply) => {
      const body = fields(req.body);
      return reply.code(201).send(await saveBookmark(db, principal(req), idField(body.brief_id), field(body.client_action_id, 100, 'request key')));
    });
    api.patch<Id>('/bookmarks/:id', {bodyLimit: 1024}, async (req, reply) => {
      const { pinned,upcoming } = fields(req.body);
      if ((pinned===undefined&&upcoming===undefined)||(pinned!==undefined&&typeof pinned!=='boolean')||
        (upcoming!==undefined&&typeof upcoming!=='boolean'))throw problem(400,'Invalid saved brief change.');
      const result = await updateBookmark(db, principal(req), idField(req.params.id), {pinned,upcoming}, bookmarkVersion(req.headers['if-match']));
      return reply.header('ETag', '"' + result.version + '"').send(result);
    });
    api.delete<Id>('/bookmarks/:id', async (req, reply) => {
      await deleteBookmark(db, principal(req), idField(req.params.id));
      return reply.code(204).send();
    });
    api.post<Id>('/bookmarks/:id/deliveries',{bodyLimit:2048},async (req,reply)=>{
      const p=principal(req);
      const id=idField(req.params.id);
      const key=field(fields(req.body).delivery_action_id,100,'request key');
      await limit('delivery:' + p.account,10);
      const result=await transaction(db,async c=>{
        await lockPrincipal(c,p);
        return receipt(c,p.account,'delivery',key,{id},async()=>{
          const row=(await c.query(`SELECT a.telegram_user_id,t.chat_id FROM bookmarks b JOIN accounts a ON a.id=b.owner
            LEFT JOIN telegram_chats t ON t.user_id=a.telegram_user_id WHERE b.owner=$1 AND b.id=$2`,[p.account,id])).rows[0];
          if(!row) throw problem(404,'Saved brief not found.');
          if(!row.chat_id) return { status:'no_private_chat' };
          const job=randomUUID();
          await c.query("INSERT INTO work_jobs(id,owner,kind,input_key,input) VALUES($1,$2,'delivery',$3,$4)",[job,p.account,key,{bookmark_id:id}]);
          return {job_id:job,status:'queued'};
        });
      });
      return reply.code(202).send(result);
    });

    api.get<Page>('/history', req => listHistory(db, principal(req).account, pageLimit(req.query.limit), req.query.cursor));
    api.delete('/history', async (req, reply) => {
      await removeHistory(db, principal(req));
      return reply.code(204).send();
    });
    api.get('/threads', async req => {
      const { rows } = await db.query('SELECT id,created_at FROM threads WHERE owner=$1 ORDER BY created_at DESC,id DESC LIMIT 50', [principal(req).account]);
      return { items: rows };
    });
    api.post('/threads', {bodyLimit: 2048}, async (req, reply) => {
      const p = principal(req);
      const body = fields(req.body ?? {});
      const brief = body.brief_id === undefined ? undefined : await briefView(db, p.account, idField(body.brief_id));
      if (brief?.answer.outcome === 'unavailable') throw problem(404, 'Brief not found.');
      const id = randomUUID();
      await transaction(db, async c => {
        await lockPrincipal(c, p);
        await c.query('INSERT INTO threads(id,owner,subject,brief_id) VALUES($1,$2,$3,$4)', [id, p.account, brief?.subject ?? '', brief?.id ?? null]);
      });
      return reply.code(201).send({id});
    });
    api.get<Id & Page>('/threads/:id/turns', async req => {
      const id = idField(req.params.id);
      const owner = principal(req).account;
      if (!(await db.query('SELECT 1 FROM threads WHERE id=$1 AND owner=$2', [id, owner])).rowCount) throw problem(404, 'Conversation not found.');
      return listHistory(db, owner, pageLimit(req.query.limit), req.query.cursor, id);
    });
    api.post<Id>('/threads/:id/turns',{bodyLimit:4096},async (req,reply)=>{
      const p=principal(req);
      await limit('brief:' + p.account,60);
      const result=await startBrief(db,p,req.body,idField(req.params.id));
      return reply.code(result.resolution_id ? 409 : 202).send(result);
    });
    api.delete<Id>('/threads/:id', async (req, reply) => {
      await removeHistory(db, principal(req), idField(req.params.id));
      return reply.code(204).send();
    });
  });
}
