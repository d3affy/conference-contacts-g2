import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { buildApi } from '../server/api.ts';
import { digest, migrate } from '../server/db.ts';
import { meteredStt } from '../server/deepgram.ts';
import { runBeforehiOne } from '../server/beforehi-work.ts';
import { ResearchBudget, reserve, settle } from '../server/budget.ts';
import { pcm16MonoWav } from '../src/voice.ts';

const databaseUrl = process.env.TEST_DATABASE_URL;
const enabled = { skip: !databaseUrl };
const botToken = '123456:synthetic-test-secret';
let admin, db, api, schema, config;
const googleFeeds = new Map();
const googleCode = new Map();
const botPosts = [];
const prefix = '/api/v1';

before(async () => {
  if (!databaseUrl) return;
  schema = 'test_' + randomUUID().replaceAll('-', '');
  admin = new pg.Pool({ connectionString: databaseUrl });
  await admin.query('CREATE SCHEMA ' + schema);
  const url = new URL(databaseUrl);
  url.searchParams.set('options', '-c search_path=' + schema);
  db = new pg.Pool({ connectionString: url.toString() });
  await migrate(db);
  config = {
    botToken, webhookSecret: 'synthetic_hook', origin: 'https://app.example.test',
    googleClientId: 'google-synthetic', googleClientSecret: 'secret',
    googleRedirectUri: 'http://127.0.0.1:8787/api/v1/calendar/callback',
    encryptionKey: randomBytes(32).toString('base64url'),
    fetcher: async (url, options) => {
      const target = new URL(url);
      if (target.hostname === 'api.telegram.org') {
        botPosts.push(JSON.parse(options.body));
        return Response.json({ ok: true, result: { message_id: 1 } });
      }
      if (target.hostname === 'oauth2.googleapis.com') {
        const form = new URLSearchParams(options.body);
        if (target.pathname === '/revoke') return Response.json({});
        if (form.get('grant_type') === 'authorization_code') {
          googleCode.set(form.get('code'), form.get('code_verifier'));
          return Response.json({refresh_token: 'synthetic-refresh', scope: 'https://www.googleapis.com/auth/calendar.events.readonly'});
        }
        assert.equal(form.get('refresh_token'), 'synthetic-refresh');
        return Response.json({access_token: 'synthetic-access'});
      }
      assert.equal(target.hostname, 'www.googleapis.com');
      const key = target.searchParams.get('pageToken') ?? target.searchParams.get('syncToken') ?? (target.searchParams.has('timeMin') ? 'window' : 'initial');
      const found = googleFeeds.get(key);
      return Response.json(found?.data ?? {}, { status: found?.status ?? 200 });
    },
  };
  api = await buildApi(db, async () => 'Who is next?', config);
});

after(async () => {
  await api?.close();
  await db?.end();
  if (admin) {
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});

function signedInit(user, age = 0) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000) - age),
    query_id: randomUUID(),
    user: JSON.stringify({ id: user, first_name: 'Synthetic' }),
  });
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const check = [...params].sort(([a], [b]) => a < b ? -1 : 1).map(([key, value]) => key + '=' + value).join('\n');
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}

const request = (method, path, token, payload, headers = {}) => api.inject({
  method, url: prefix + path, headers: token ? { ...headers, authorization: 'Bearer ' + token } : headers, payload,
});

test('the phone composer can transcribe WAV with a Telegram session', enabled, async () => {
  const token = (await request('POST','/auth/telegram',undefined,{initData:signedInit(7995400)})).json().token;
  const send=(authorization, payload)=>request('POST','/transcriptions',authorization,payload,{'content-type':'audio/wav'});
  assert.equal((await send(undefined,Buffer.from(pcm16MonoWav(new Uint8Array(3200))))).statusCode,401);
  assert.equal((await send(token,Buffer.from('bad encoding'))).statusCode,400);
  const result=await send(token,Buffer.from(pcm16MonoWav(new Uint8Array(3200))));
  assert.equal(result.statusCode,200,result.body);
  assert.equal(result.json().text,'Who is next?');
});

test('Deepgram automatically chooses between Russian and English voice recordings', enabled, async t => {
  const settings={BEFOREHI_PAID:'1',DEEPGRAM_API_KEY:'synthetic-token'};
  for(const [key,value] of Object.entries(settings)) {
    const previous=process.env[key];
    t.after(()=>{
      if(previous===undefined)delete process.env[key];
      else process.env[key]=previous;
    });
    process.env[key]=value;
  }
  let target;
  const transcript='Найди инвесторов в Берлине.';
  const transcribe=meteredStt(db,async url=>{
    target=new URL(url);
    return Response.json({results:{channels:[{alternatives:[{transcript}]}]}});
  });
  assert.equal(await transcribe(Buffer.from(pcm16MonoWav(new Uint8Array(3200)))),transcript);
  assert.deepEqual(target.searchParams.getAll('detect_language'),['ru','en']);
});

test('the chat home lists explicit imports and excludes lookup-only and revoked events', enabled, async () => {
  const user = 7995401;
  const owner = (await request('POST','/auth/telegram',undefined,{initData:signedInit(user)})).json().token;
  const other = (await request('POST','/auth/telegram',undefined,{initData:signedInit(user+1)})).json().token;
  const account = (await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[user])).rows[0].id;
  const install = randomUUID();
  await db.query('INSERT INTO installations(id,token_hash) VALUES($1,$2)',[install,digest(install)]);
  await db.query('INSERT INTO account_installations(installation_id,account_id) VALUES($1,$2)',[install,account]);
  const importId = randomUUID(), revokedId = randomUUID(), connection = randomUUID();
  const imported = {id:randomUUID(),name:'Imported Demo Day',url:'https://luma.com/imported-fixture',city:'Berlin'};
  const searched = {id:randomUUID(),name:'Searched Summit',url:'https://luma.com/searched-fixture'};
  const revoked = {id:randomUUID(),name:'Revoked Meetup',url:'https://luma.com/revoked-fixture'};
  for(const event of [imported,searched,revoked])await db.query('INSERT INTO events(id,info) VALUES($1,$2)',[event.id,event]);
  await db.query("INSERT INTO connections(id,owner,provider,active) VALUES($1,$2,'luma',false)",[connection,account]);
  await db.query(`INSERT INTO work_jobs(id,owner,connection_id,kind,input_key,input,state,result)
    VALUES($1,$2,NULL,'event',$1::uuid::text,$3,'done','{}'),
          ($4,$2,$5,'event',$4::uuid::text,$6,'done','{}')`,
    [importId,account,{eventUrl:imported.url},revokedId,connection,{eventUrl:revoked.url}]);
  await db.query("INSERT INTO searches(id,owner,event_id,query,profile,status) VALUES($1,$2,$3,'fixture','','done')",
    [randomUUID(),install,searched.id]);

  const response=await request('GET','/home-events',owner);
  assert.equal(response.statusCode,200);
  assert.deepEqual(response.json().items.map(e=>e.title),[imported.name]);
  assert.deepEqual((await request('GET','/home-events',other)).json().items,[]);
});

test('chat can save a verified event separately from adding it to Upcoming', enabled, async t => {
  const previous={paid:process.env.BEFOREHI_PAID,exa:process.env.EXA_API_KEY};
  process.env.BEFOREHI_PAID='1';
  process.env.EXA_API_KEY='event-test-exa';
  t.after(()=>{
    for(const [key,value] of Object.entries({BEFOREHI_PAID:previous.paid,EXA_API_KEY:previous.exa}))
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
  });
  const owner=await telegram(7995431),other=await telegram(7995432);
  const url='https://luma.com/upcoming-event-test', title='BeforeHi Robotics Demo Day';
  const alternate='https://luma.com/upcoming-event-alternate-test';
  let multiple=false;
  const start=new Date(Date.now()+3*86_400_000).toISOString();
  const data={event:{api_id:'evt-upcoming-event-test',name:title,start_at:start,timezone:'Europe/Berlin',
    geo_address_info:{city:'Berlin'}},hosts:[{api_id:'robotics-host',name:'Mira Lee',bio_short:'Engineering lead at Runbook, building tooling for distributed robotics teams.'}]};
  const fetcher=async input=>{
    const target=new URL(input);
    if(target.hostname==='api.exa.ai')return Response.json({results:multiple?[{title,url},{title,url:alternate}]:[{title,url}],costDollars:{total:0}});
    if(target.hostname==='api.openai.com')return Response.json({output:[]});
    assert.ok([url,alternate].includes(target.href));
    const edition=target.href===alternate?{event:{...data.event,api_id:'evt-alternate-test'},hosts:[
      {api_id:'alternate-host',name:'Alex Rivera',bio_short:'Robotics founder.'}]}:data;
    return new Response('<script id="__NEXT_DATA__" type="application/json">'+
      JSON.stringify({props:{pageProps:{initialData:{data:edition}}}})+'</script>');
  };
  async function ask(message,key,expected=title) {
    const started=await request('POST','/chat/turns',owner,{message,client_request_id:key});
    assert.equal(started.statusCode,202,started.body);
    await runBeforehiOne(db,{...config,fetcher});
    const job=(await request('GET','/jobs/'+started.json().job_id,owner)).json();
    assert.equal(job.result.brief.answer.event?.name,expected ?? undefined,JSON.stringify(job));
    return job.result;
  }
  const first=await ask('I’m going to '+title+'. Who should I meet?','event-find-by-name');
  const second=await ask('Who should I meet here? '+url,'event-find-by-url');
  assert.equal(first.brief.answer.event.start,start);
  assert.deepEqual((await request('GET','/home-events',owner)).json().items,[]);
  const [saved,again]=await Promise.all([first,second].map((result,index)=>
    request('POST','/bookmarks',owner,{brief_id:result.brief.id,client_action_id:'event-save-'+index})));
  assert.equal(saved.statusCode,201,saved.body);
  assert.equal(again.json().bookmark_id,saved.json().bookmark_id);
  const endpoint='/bookmarks/'+saved.json().bookmark_id;
  const [item]=(await request('GET','/bookmarks',owner)).json().items;
  assert.equal(item.event.name,title);
  assert.equal(item.upcoming,false);
  assert.deepEqual((await request('GET','/home-events',owner)).json().items,[]);
  assert.equal((await request('PATCH',endpoint,other,{upcoming:true},{'if-match':'"1"'})).statusCode,404);
  const added=await request('PATCH',endpoint,owner,{upcoming:true},{'if-match':'"1"'});
  assert.equal(added.statusCode,200,added.body);
  assert.equal(added.json().upcoming,true);
  assert.deepEqual((await request('GET','/home-events',owner)).json().items.map(event=>event.title),[title]);
  assert.deepEqual((await request('GET','/home-events',other)).json().items,[]);
  const opened=await request('POST','/chat/topics/open',owner,{ref:{kind:'brief',brief_id:first.brief.id,thread_id:first.thread_id}});
  assert.equal(opened.statusCode,200,opened.body);
  assert.equal(opened.json().topic.kind,'event');
  assert.equal(opened.json().thread_id,first.thread_id);
  const removed=await request('PATCH',endpoint,owner,{upcoming:false},{'if-match':added.headers.etag});
  assert.equal(removed.statusCode,200,removed.body);
  assert.deepEqual((await request('GET','/home-events',owner)).json().items,[]);
  assert.equal((await request('GET','/bookmarks',owner)).json().items.length,1);
  multiple=true;
  const choice=await ask('I’m going to '+title+'. Who should I meet?','event-find-ambiguous',null);
  assert.equal(choice.brief.answer.outcome,'ambiguous');
  assert.deepEqual(choice.brief.answer.event_choices.map(item=>item.organizer),['Mira Lee','Alex Rivera']);
  assert.deepEqual((await request('GET','/home-events',owner)).json().items,[]);
});

test('a Luma connection can be identified by its public event link in Sources', enabled, async () => {
  const owner=(await request('POST','/auth/telegram',undefined,{initData:signedInit(7995411)})).json().token;
  const imported=await request('POST','/imports',owner,{source:'luma_public',url:'https://lu.ma/source-link-test?ref=fixture',
    client_request_id:'source-link-test'});
  assert.equal(imported.statusCode,202,imported.body);
  const id=imported.json().connection_id;
  try {
    const listed=await request('GET','/connections',owner);
    assert.equal(listed.statusCode,200,listed.body);
    assert.equal(listed.json().items.find(item=>item.id===id)?.luma_url,'https://luma.com/source-link-test');
  } finally {
    await request('DELETE','/connections/'+id,owner);
  }
});

test('chat queues a complete new-name question, tolerates retries and isolates pending turns', enabled, async () => {
  const signed = async user => {
    const response = await request('POST','/auth/telegram',undefined,{initData:signedInit(user)});
    assert.equal(response.statusCode,200);
    return response.json().token;
  };
  const owner=await signed(7995301), other=await signed(7995302);
  const message='I see Veyla Oswick on the programme. What does she do now, and could we talk about robotics?';
  const payload={message,client_request_id:randomUUID()};
  const initial=await request('POST','/chat/turns',owner,payload);
  assert.equal(initial.statusCode,202);
  const {thread_id,job_id}=initial.json();
  assert.deepEqual((await request('POST','/chat/turns',owner,payload)).json(),{thread_id,job_id});
  const pending=await request('GET','/chat/threads/'+thread_id,owner);
  assert.equal(pending.json().items[0].question,message);
  assert.equal(pending.json().items[0].state,'queued');
  assert.equal((await request('GET','/chat/threads/'+thread_id,other)).statusCode,404);
  assert.equal((await request('POST','/chat/turns',other,{...payload,thread_id})).statusCode,404);
  await runBeforehiOne(db,config);
  const completed=(await request('GET','/chat/threads/'+thread_id,owner)).json();
  assert.equal(completed.items.length,1);
  assert.equal(completed.items[0].question,message);
  assert.ok(completed.items[0].brief.answer.missing.includes('external_search_unavailable'));
});

async function telegram(id) {
  const response = await request('POST', '/auth/telegram', null, { initData: signedInit(id) });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().token;
}

test('Telegram rejects expiry, tampering and replay, and does not cache an authenticated response', enabled, async () => {
  const valid = signedInit(101);
  assert.equal((await request('POST', '/auth/telegram', null, { initData: valid.replace('Synthetic', 'Tampered') })).statusCode, 401);
  assert.equal((await request('POST', '/auth/telegram', null, { initData: signedInit(101, 901) })).statusCode, 401);
  const accepted = await request('POST', '/auth/telegram', null, { initData: valid });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal(accepted.headers['cache-control'], 'private, no-store');
  assert.equal((await request('POST', '/auth/telegram', null, { initData: valid })).statusCode, 401);
});

test('pairing is atomically claimed, bookmarks are idempotent, and a second tenant cannot read them', enabled, async () => {
  const [a, b, installed] = await Promise.all([telegram(201), telegram(202), api.inject({ method: 'POST', url: '/api/sessions' })]);
  const g2 = installed.json().token;
  const started = await request('POST', '/pairings', g2);
  assert.equal(started.statusCode, 201, started.body);
  const { code, pairing_id } = started.json();
  const results = await Promise.all([a, b].map(token => request('POST', '/pairings/confirm', token, { code })));
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
  const [, owner, other] = results[0].statusCode === 200 ? [0, a, b] : [1, b, a];
  assert.equal((await request('GET', '/pairings/' + pairing_id, g2)).json().status, 'linked');

  const account = (await db.query('SELECT account_id FROM telegram_sessions WHERE token_hash=$1', [digest(owner)])).rows[0].account_id;
  const brief = randomUUID();
  await db.query("INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,'alice','Alice',$3)",
    [brief, account, { answer_id: brief, outcome: 'partial', hud: 'Alice', detail: 'No confirmed role.', evidence: [], missing: ['role'] }]);
  const [saved, again] = await Promise.all([owner, g2].map((token, i) => request('POST', '/bookmarks', token, { brief_id: brief, client_action_id: 'save-' + i })));
  assert.equal(saved.json().bookmark_id, again.json().bookmark_id);
  assert.ok(saved.json().bookmark_id);
  assert.equal((await request('GET', '/bookmarks', other)).json().items.length, 0);
  assert.equal((await request('GET', '/briefs/' + brief, other)).statusCode, 404);
  assert.equal((await request('POST', '/bookmarks', other, { brief_id: brief, client_action_id: 'cross' })).statusCode, 404);
  const pinned = await request('PATCH', '/bookmarks/' + saved.json().bookmark_id, owner, { pinned: true }, { 'if-match': '"1"' });
  assert.equal(pinned.statusCode, 200);
  assert.equal((await request('PATCH', '/bookmarks/' + saved.json().bookmark_id, g2, { pinned: false }, { 'if-match': '"1"' })).statusCode, 412);
  assert.equal((await request('GET', '/bookmarks', g2)).json().items[0].pinned, true);
});

test('webhook accepts only the secret and sends one start button to the test owner', enabled, async () => {
  const update = {update_id: 923, message: {text: '/start', from: {id: 301}, chat: {id: 301, type: 'private'}}};
  assert.equal((await request('POST','/telegram/webhook',null,update)).statusCode,401);
  const secret = {'x-telegram-bot-api-secret-token':'synthetic_hook'};
  await Promise.all([1,2].map(() => request('POST','/telegram/webhook',null,update,secret)));
  assert.equal(botPosts.length, 1);
  assert.equal(botPosts[0].reply_markup.inline_keyboard[0][0].web_app.url, 'https://app.example.test/mini.html');
  await request('POST','/telegram/webhook',null,{...update,update_id:924,message:{...update.message,chat:{id:302,type:'private'}}},secret);
  assert.equal(botPosts.length, 1);
});

test('Google authorization is one-use and queues the owner-scoped calendar; revocation hides data', enabled, async () => {
  const owner = await telegram(401);
  const other = await telegram(402);
  const auth = await request('GET', '/calendar/connect', owner);
  assert.equal(auth.statusCode, 200, auth.body);
  const url = new URL(auth.json().authorization_url);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), 'https://www.googleapis.com/auth/calendar.events.readonly');
  const qs = '?' + new URLSearchParams({state: url.searchParams.get('state'), code:'synthetic-code'});
  assert.equal((await request('GET', '/calendar/callback' + qs)).statusCode, 200);
  assert.equal((await request('GET', '/calendar/callback' + qs)).statusCode, 400);
  assert.match(googleCode.get('synthetic-code'), /^[A-Za-z0-9_-]{43}$/);
  const listed = await request('GET','/connections',owner);
  assert.equal(listed.statusCode, 200, listed.body);
  const id = listed.json().items[0].id;
  assert.ok(id);
  const record = (await db.query('SELECT credential FROM connections WHERE id=$1',[id])).rows[0];
  assert.doesNotMatch(record.credential, /synthetic-refresh/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM work_jobs WHERE connection_id=$1',[id])).rows[0].n, 1);
  const date = new Date(Date.now()+86400000).toISOString();
  const event = { id:'test-meeting',summary:'Intro with Alex from Acme',start:{dateTime:date},end:{dateTime:date} };
  googleFeeds.set('initial',{data:{items:[],nextPageToken:'p2'}});
  googleFeeds.set('p2',{data:{items:[event],nextSyncToken:'sync-test'}});
  googleFeeds.set('window',{data:{items:[event]}});
  for(let page=0;page<3;page++) assert.equal(await runBeforehiOne(db,config),true);
  const visible = (await request('GET','/meetings',owner)).json().items;
  assert.equal(visible[0].subject,'Alex');
  assert.equal(visible[0].organization,'Acme');
  assert.equal(visible[0].coverage,'ready');
  assert.equal((await request('GET','/meetings',other)).json().items.length,0);
  const prepared = await request('POST','/briefs',owner,{meeting_id:visible[0].id,client_request_id:'calendar-brief'});
  assert.equal(prepared.statusCode,202,prepared.body);
  await runBeforehiOne(db,config);
  const job = (await request('GET','/jobs/'+prepared.json().job_id,owner)).json();
  assert.equal(job.result.brief.answer.outcome,'partial');
  const saved = await request('POST','/bookmarks',owner,{brief_id:job.result.brief.id,client_action_id:'calendar-save'});
  assert.ok(saved.json().bookmark_id);
  assert.deepEqual((await request('GET','/connections',other)).json().items, []);
  assert.equal((await request('DELETE','/connections/'+id,other)).statusCode,404);
  assert.equal((await request('DELETE','/connections/'+id,owner)).statusCode,204);
  assert.deepEqual((await request('GET','/connections',owner)).json().items, []);
  assert.equal((await request('GET','/briefs/'+job.result.brief.id,owner)).json().answer.outcome,'unavailable');
  assert.equal((await request('GET','/history',owner)).json().items[0].question,'Prepare for a meeting');
});

test('published programme goes through the worker to a saved brief and an owner-only question',enabled,async()=>{
  process.env.BEFOREHI_DEMO='1';
  try {
    const [owner,other]=await Promise.all([telegram(501),telegram(502)]);
    const started=await request('POST','/demo',owner,{goal:'find investors',client_request_id:'event-1'});
    assert.equal(started.statusCode,202,started.body);
    await db.query("UPDATE work_jobs SET state='running',lease=$2,lease_until=now()-interval '1 second' WHERE id=$1",
      [started.json().job_id,randomUUID()]);
    await runBeforehiOne(db,config);
    const job=(await request('GET','/jobs/'+started.json().job_id,owner)).json();
    assert.equal(job.state,'done',JSON.stringify(job));
    assert.deepEqual(job.result.people.map(x=>x.name),['Mira Lee']);
    assert.equal(job.result.synthetic,true);
    assert.equal((await request('GET','/jobs/'+started.json().job_id,other)).statusCode,404);
    const person=(await request('GET','/briefs/'+job.result.people[0].brief_id,owner)).json();
    assert.ok(person.answer.evidence[0].id);
    assert.equal(person.answer.evidence[0].url,'https://app.example.test/demo-sources.html');
    const question=await request('POST','/briefs',owner,{brief_id:person.id,question:'Who is the previous CEO?',client_request_id:'turn-1'});
    await runBeforehiOne(db,config);
    const answer=(await request('GET','/jobs/'+question.json().job_id,owner)).json();
    assert.equal(answer.result.brief.answer.outcome,'partial');
    assert.equal((await request('GET','/history',owner)).json().items.length,1);
    assert.equal((await request('GET','/threads/'+question.json().thread_id+'/turns',other)).statusCode,404);
    // Alex was in the published roster but omitted from the investor shortlist.
    const company=await request('POST','/briefs',owner,{subject:'Alex Rivera at Northline Robotics',
      question:'What does this company do?',client_request_id:'company-1'});
    assert.equal(company.statusCode,202);
    await runBeforehiOne(db,config);
    const business=(await request('GET','/jobs/'+company.json().job_id,owner)).json().result.brief.answer;
    assert.equal(business.outcome,'supported');
    assert.match(business.detail,/builds robots for industrial inspection/i);
    assert.ok(business.evidence[0]?.id);
  } finally {delete process.env.BEFOREHI_DEMO;}
});

test('ledger reserves before work in one transaction and preserves uncertain spend after rotation',enabled,async()=>{
  const limits={total:300000,development:300000,judging:0};
  const results=await Promise.all(['key-old','key-next'].map(key=>reserve(db,'billing-test','development','exa',key,200000,'test',limits)));
  assert.equal(results.filter(Boolean).length,1);
  const admitted=results[0]?'key-old':'key-next';
  await settle(db,'exa',admitted,null);
  const stored=(await db.query('SELECT status,reserved_max,actual FROM spend_entries WHERE idempotency_key=$1',[admitted])).rows[0];
  assert.deepEqual(stored,{status:'uncertain',reserved_max:200000,actual:null});
  assert.equal(await reserve(db,'billing-test','development','getxapi','after-rotation',200000,'test',limits),false);
});

test('a turn can reuse unused settled capacity but keeps uncertain holds',enabled,async()=>{
  const budget=new ResearchBudget(db,'turn-capacity',Date.now()+5000,'development',4,200);
  const call=billed=>budget.call('openai',150,'test',async()=>true,()=>billed);
  assert.equal(await call(2),true);
  assert.equal(await call(2),true);
  assert.equal(await call(null),true);
  assert.equal(await call(2),undefined);
});

test('event and linked meeting open one topic with one background brief across channels',enabled,async()=>{
  const user=7995701;
  const [telegramToken,other,installed]=await Promise.all([telegram(user),telegram(user+1),
    api.inject({method:'POST',url:'/api/sessions'})]);
  const glasses=installed.json().token;
  const owner=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[user])).rows[0].id;
  await db.query(`INSERT INTO account_installations(installation_id,account_id)
    SELECT id,$2 FROM installations WHERE token_hash=$1`,[digest(glasses),owner]);
  const eventId='evt-topic-'+randomUUID(), meetingId=randomUUID(), connection=randomUUID();
  const url='https://luma.com/topic-test-programme';
  const start=new Date(Date.now()+86_400_000).toISOString();
  await db.query('INSERT INTO events(id,info) VALUES($1,$2)',[eventId,
    {id:eventId,name:'Topic Test Conference',url,start,city:'Berlin',timezone:'Europe/Berlin'}]);
  await db.query("INSERT INTO connections(id,owner,provider) VALUES($1,$2,'ics')",[connection,owner]);
  await db.query(`INSERT INTO meetings(id,owner,connection_id,external_id,title,starts_at,ends_at,event_url)
    VALUES($1,$2,$3,'fixture','Topic Test Conference',$4,$4,$5)`,[meetingId,owner,connection,start,url]);
  const ref={kind:'event',event_id:eventId,url};
  const open=(token,ref,options={})=>request('POST','/chat/topics/open',token,{ref,...options});
  const responses=await Promise.all([open(telegramToken,ref),open(glasses,{kind:'meeting',meeting_id:meetingId}),
    open(telegramToken,{kind:'event',url:'https://lu.ma/topic-test-programme/?utm_source=test'})]);
  for(const response of responses)assert.equal(response.statusCode,200,response.body);
  const [first,...equivalent]=responses.map(response=>response.json());
  assert.equal(first.topic.title,'Topic Test Conference');
  assert.ok(first.overview.job_id);
  for(const next of equivalent) {
    assert.equal(next.thread_id,first.thread_id);
    assert.equal(next.overview.job_id,first.overview.job_id);
  }
  const threadPath='/chat/threads/'+first.thread_id;
  assert.equal((await request('GET',threadPath,other)).statusCode,404);
  assert.deepEqual((await request('GET',threadPath,glasses)).json().items,[]);
  const started=await request('POST','/chat/turns',glasses,{thread_id:first.thread_id,
    message:'Who is speaking?',client_request_id:'topic-first-question'});
  assert.equal(started.statusCode,202,started.body);
  const input=(await db.query('SELECT input FROM work_jobs WHERE id=$1',[started.json().job_id])).rows[0].input;
  assert.ok(input.chat.context.event_id===eventId || input.chat.context.event_url===url);
  assert.equal((await request('GET',threadPath,telegramToken)).json().items.length,1);
  const data={event:{api_id:eventId,name:'Topic Test Conference',start_at:start},hosts:[
    {api_id:'test-speaker',name:'Mira Lee',bio_short:'Tech Lead at Runbook and host of the infrastructure programme.'},
    {api_id:'second-speaker',name:'Alex Rivera',bio_short:'Founder at Northline Robotics. Builds robots for factory inspections.'}],
    description_mirror:{type:'doc',content:['17:00 · Doors open','17:30 · Incident response panel','18:10 — Live demo of alert grouping'].map(text=>
      ({type:'paragraph',content:[{type:'text',text}]}))}};
  const localWorker={...config,fetcher:async target=>{
    assert.equal(new URL(target).hostname,'luma.com');
    return new Response('<html><script id="__NEXT_DATA__">'+JSON.stringify({props:{pageProps:{initialData:{data}}}})+'</script></html>');
  }};
  await runBeforehiOne(db,localWorker);
  await runBeforehiOne(db,localWorker);
  const overview=(await request('GET','/jobs/'+first.overview.job_id,telegramToken)).json();
  assert.equal(overview.result.brief.answer.outcome,'supported');
  assert.match(overview.result.brief.answer.detail,/Mira Lee/);
  const recommendations=overview.result.brief.answer.recommendations;
  assert.deepEqual(recommendations.meetings.map(item=>item.title).sort(),['Alex Rivera','Mira Lee']);
  assert.deepEqual(recommendations.talks,[
    {title:'Incident response panel',subtitle:'17:30',url},
    {title:'Live demo of alert grouping',subtitle:'18:10',url},
  ]);
  const fromPrepared=await open(telegramToken,{kind:'brief',brief_id:overview.result.brief.id,
    thread_id:overview.result.brief.thread_id});
  assert.equal(fromPrepared.statusCode,200,fromPrepared.body);
  assert.equal(fromPrepared.json().thread_id,first.thread_id);
  assert.deepEqual(fromPrepared.json().brief.answer.recommendations,recommendations);
  const openRecommendation=(token,group,index)=>open(token,{kind:'recommendation',brief_id:overview.result.brief.id,group,index});
  const mira=await openRecommendation(telegramToken,'meetings',0);
  const talk=await openRecommendation(telegramToken,'talks',0);
  assert.equal(mira.statusCode,200,mira.body);
  assert.equal(talk.statusCode,200,talk.body);
  assert.equal(mira.json().topic.kind,'person');
  assert.equal(talk.json().topic.kind,'talk');
  assert.equal(talk.json().topic.title,'Incident response panel');
  assert.equal(talk.json().topic.source,'17:30 · Topic Test Conference');
  assert.notEqual(talk.json().thread_id,mira.json().thread_id);
  assert.notEqual(talk.json().thread_id,first.thread_id);
  assert.equal((await openRecommendation(glasses,'talks',0)).json().thread_id,talk.json().thread_id);
  assert.equal((await openRecommendation(other,'talks',0)).statusCode,404);
  assert.equal((await openRecommendation(telegramToken,'talks',2)).statusCode,404);
  const laterTalk=(await openRecommendation(telegramToken,'talks',1)).json();
  assert.match(laterTalk.brief.answer.evidence[0].excerpt,/18:10 · Live demo of alert grouping/);
  const history=(await request('GET','/history',telegramToken)).json();
  assert.deepEqual(history.items.map(item=>item.question),['Who is speaking?']);
  const fromHistory=(await open(telegramToken,{kind:'brief',brief_id:history.items[0].brief.id,thread_id:first.thread_id})).json();
  assert.equal(fromHistory.thread_id,first.thread_id);
  assert.equal(fromHistory.topic.kind,'event');
  const saved=await request('POST','/bookmarks',telegramToken,{brief_id:history.items[0].brief.id,client_action_id:'topic-save'});
  assert.equal(saved.statusCode,201,saved.body);
  const fromSaved=(await open(glasses,{kind:'brief',brief_id:history.items[0].brief.id},{prepare:false})).json();
  assert.equal(fromSaved.thread_id,first.thread_id);
  assert.notEqual((await open(other,ref,{prepare:false})).json().thread_id,first.thread_id);
  await db.query("UPDATE work_jobs SET state='failed',result=NULL WHERE id=$1",[first.overview.job_id]);
  assert.equal((await open(telegramToken,ref)).json().overview.job_id,first.overview.job_id);
  const retry=(await open(telegramToken,ref,{retry:true})).json();
  assert.equal(retry.thread_id,first.thread_id);
  assert.notEqual(retry.overview.job_id,first.overview.job_id);
  await runBeforehiOne(db,localWorker);
  const followUp=await request('POST','/chat/turns',telegramToken,{thread_id:talk.json().thread_id,
    message:'What is this talk about?',client_request_id:'topic-talk-follow-up'});
  assert.equal(followUp.statusCode,202,followUp.body);
  await runBeforehiOne(db,localWorker);
  const answer=(await request('GET','/jobs/'+followUp.json().job_id,telegramToken)).json().result.brief;
  assert.match(answer.answer.detail,/17:30 · Incident response panel/);
  assert.equal((await open(telegramToken,{kind:'brief',brief_id:answer.id,thread_id:talk.json().thread_id})).json().topic.kind,'talk');
  const fromBrief=await open(glasses,{kind:'brief',brief_id:talk.json().brief.id,thread_id:talk.json().thread_id});
  assert.equal(fromBrief.statusCode,200,fromBrief.body);
  assert.equal(fromBrief.json().thread_id,talk.json().thread_id);
  const speakerQuestion=await request('POST','/chat/turns',glasses,{thread_id:talk.json().thread_id,
    message:'Что спросить у спикера после выступления?',client_request_id:'topic-ru-speaker-advice'});
  assert.equal(speakerQuestion.statusCode,202,speakerQuestion.body);
  await runBeforehiOne(db,{...config,fetcher:async()=>{throw Error('A published talk already has context');}});
  const speakerAnswer=(await request('GET','/jobs/'+speakerQuestion.json().job_id,telegramToken)).json().result.brief;
  assert.equal(speakerAnswer.answer.reply[0].kind,'advice');
  assert.match(speakerAnswer.answer.detail,/После «Incident response panel» спроси/u);
  assert.deepEqual(speakerAnswer.answer.followups,[]);
});

test('new evidence stays visible through the UTC date boundary',enabled,async()=>{
  const {transaction}=await import('../server/db.ts');
  const {getFacts,ingestObservation}=await import('../server/evidence.ts');
  await transaction(db,async client=>{
    await client.query("SET LOCAL TIME ZONE 'Europe/Berlin'");
    const subject='UTC Boundary Robotics';
    await ingestObservation('public',{url:'https://company.example/robots',issuer:subject,
      excerpt:'The company builds inspection robots.',observedAt:'2026-11-26T23:30:00.000Z'},
    [{subject,predicate:'organization_description',value:'Builds inspection robots'}],client);
    const result=await getFacts(client,randomUUID(),subject,['organization_description'],'2026-11-26');
    assert.equal(result.current[0]?.value,'Builds inspection robots');
  });
});

test('a portfolio follow-up reuses first-person evidence and History keeps the person brief',enabled,async()=>{
  const {transaction}=await import('../server/db.ts');
  const {ingestObservation}=await import('../server/evidence.ts');
  const {putBrief}=await import('../server/briefs.ts');
  const user=7995780;
  const token=await telegram(user);
  const owner=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[user])).rows[0].id;
  const thread=randomUUID(), profile=randomUUID(), failed=randomUUID();
  const quote='I build frontend products with a focus on interaction and usability.';
  await transaction(db,async client=>{
    const observation=await ingestObservation({owner},{
      url:'https://portfolio.example.com/alex',issuer:'Portfolio',excerpt:quote,observedAt:new Date().toISOString(),
    },[{subject:'Alex Example',predicate:'public_statement',value:quote}],client);
    await putBrief(client,owner,null,'Alex Example','Alex Example',{
      answer_id:profile,outcome:'supported',hud:quote,detail:quote,missing:[],evidence:observation.evidence,
      conversation:'What got you interested in frontend work?',
    });
    await putBrief(client,owner,null,'','Research brief',{
      answer_id:failed,outcome:'partial',hud:'Unverified',detail:'Unverified',missing:['no_verified_public_source'],evidence:[],
    });
    await client.query('INSERT INTO threads(id,owner,subject,brief_id) VALUES($1,$2,$3,$4)',[thread,owner,'',failed]);
    await client.query(`INSERT INTO turns(id,thread_id,brief_id,question,channel,created_at)
      VALUES($1,$2,$3,'Who is Alex Example?','telegram',now()-interval '1 minute'),
      ($4,$2,$5,'What should I ask them?','telegram',now())`,[randomUUID(),thread,profile,randomUUID(),failed]);
  });
  const reopen=await request('POST','/chat/topics/open',token,{
    ref:{kind:'brief',thread_id:thread,brief_id:failed},prepare:false,
  });
  assert.equal(reopen.statusCode,200,reopen.body);
  assert.equal(reopen.json().topic.title,'Alex Example');
  assert.equal(reopen.json().brief.id,profile);
  const follow=await request('POST','/chat/turns',token,{
    thread_id:thread,message:'О чём его спросить?',client_request_id:'portfolio-followup',
  });
  assert.equal(follow.statusCode,202,follow.body);
  await runBeforehiOne(db,{...config,fetcher:async()=>{throw Error('Advice should reuse the portfolio');}});
  const result=(await request('GET','/jobs/'+follow.json().job_id,token)).json().result.brief;
  assert.equal(result.answer.outcome,'supported');
  assert.match(result.answer.detail,/спроси|фронтенд|интерфейс/iu);
  assert.ok(result.answer.reply.some(item=>item.kind==='advice'));
  assert.ok(result.answer.evidence.some(item=>item.excerpt===quote));
  assert.ok(result.answer.followups.length>0);
  assert.ok((result.answer.followups ?? []).every(item=>item.intent!=='conversation'));
  const reopened=(await request('POST','/chat/topics/open',token,{
    ref:{kind:'brief',thread_id:thread,brief_id:result.id},prepare:false,
  })).json();
  assert.equal(reopened.brief.id,profile);

  const ask=async (message,key,fetcher)=>{
    const started=await request('POST','/chat/turns',token,{thread_id:thread,message,client_request_id:key});
    assert.equal(started.statusCode,202,started.body);
    await runBeforehiOne(db,{...config,fetcher});
    return (await request('GET','/jobs/'+started.json().job_id,token)).json().result.brief;
  };
  const original=await ask('Who is Alex Example?','portfolio-overview',async()=>{throw Error('Use the known profile');});
  assert.match(original.answer.detail,/^Alex Example builds frontend/);
  assert.deepEqual(original.answer.evidence.map(item=>item.id),result.answer.evidence.map(item=>item.id));
  for(const [message,key] of [['Where does Alex Example work now?','portfolio-current'],['Who is Teo Other?','portfolio-other']]) {
    const unknown=await ask(message,key,async()=>{throw Error('Source is offline');});
    assert.equal(unknown.answer.outcome,'partial');
    assert.deepEqual(unknown.answer.followups,[]);
    if(key==='portfolio-current') {
      assert.match(unknown.answer.detail,/couldn’t confirm the current information/);
      assert.deepEqual(unknown.answer.evidence.map(item=>item.id),result.answer.evidence.map(item=>item.id));
    } else assert.deepEqual(unknown.answer.evidence,[]);
    const sameTopic=await request('POST','/chat/topics/open',token,{ref:{kind:'brief',thread_id:thread,brief_id:unknown.id},prepare:false});
    assert.equal(sameTopic.json().brief.id,profile);
  }

  const oldPaid=process.env.BEFOREHI_PAID, oldKey=process.env.OPENAI_API_KEY;
  process.env.BEFOREHI_PAID='1';
  process.env.OPENAI_API_KEY='synthetic';
  try {
    await db.query("INSERT INTO chat_preferences(owner,runtime) VALUES($1,'responses')",[owner]);
    let calls=0;
    const contextual=await ask('What could I ask Alex Example?','portfolio-model-followup',async (url,options)=>{
      calls++;
      assert.equal(url,'https://api.openai.com/v1/responses');
      const request=JSON.parse(options.body);
      const input=JSON.parse(request.input[0].content);
      assert.equal(input.topic.title,'Alex Example');
      assert.ok(input.recent.some(turn=>turn.question==='Who is Alex Example?'));
      assert.ok(input.covered.includes('conversation'));
      assert.equal(request.tools,undefined);
      const source=input.availableSources.find(item=>item.text===quote).id;
      const draft={
        title:'Alex Example',person:'Alex Example',organization:'',conversation:'',clarification:'',candidates:[],
        facts:[{kind:'other',source,quote}],
        reply:[{kind:'advice',text:'Ask which interaction took the most usability testing to get right.',sources:[source]},
          {kind:'advice',text:'This surprise answer has an unknown source.',sources:['S99']}],
        followups:[{intent:'conversation',text:'How could I break the ice with Alex?'},{intent:'projects',text:'Can I see an example from Alex’s portfolio?'}],
      };
      return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},
        output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(draft)}]}]});
    });
    assert.equal(calls,1);
    assert.equal(contextual.answer.detail,'Ask which interaction took the most usability testing to get right.');
    assert.deepEqual(contextual.answer.followups,[{intent:'projects',text:'Can I see an example from Alex’s portfolio?'}]);
    assert.deepEqual(contextual.answer.reply[0].evidence_ids,[result.answer.evidence[0].id]);
  } finally {
    if(oldPaid===undefined)delete process.env.BEFOREHI_PAID;else process.env.BEFOREHI_PAID=oldPaid;
    if(oldKey===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=oldKey;
  }
});

test('topic identity reuses an exact directory match and keeps unconfirmed homonyms separate',enabled,async()=>{
  const user=7995703;
  const token=await telegram(user);
  const owner=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[user])).rows[0].id;
  const event='evt-topic-person-'+randomUUID(), person='person-topic-'+randomUUID();
  await db.query('INSERT INTO events(id,info) VALUES($1,$2)',[event,{name:'Directory topic fixture'}]);
  await db.query('INSERT INTO people(id,profile) VALUES($1,$2)',[person,{}]);
  await db.query('INSERT INTO event_people(event_id,person_id,entry) VALUES($1,$2,$3)',[event,person,
    {id:person,name:'Lane Kim',company:'Northline Robotics',role:'Founder'}]);
  const makeBrief=async subject=>{
    const id=randomUUID();
    await db.query('INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,$3,$3,$4)',[id,owner,subject,
      {answer_id:id,outcome:'supported',hud:'A profile',detail:'A profile',missing:[],evidence:[]}]);
    return id;
  };
  const refs=await Promise.all(['Lane Kim | Northline Robotics','Lane Kim | Northline Robotics','Lane Kim | Other company',
    'Lane Kim | Other company'].map(makeBrief));
  const opened=await Promise.all(refs.map(brief_id=>request('POST','/chat/topics/open',token,{ref:{kind:'brief',brief_id}})));
  for(const response of opened)assert.equal(response.statusCode,200,response.body);
  const [known,same,...unconfirmed]=opened.map(response=>response.json());
  assert.equal(known.topic.kind,'person');
  assert.equal(same.thread_id,known.thread_id);
  assert.equal(new Set([known,...unconfirmed].map(item=>item.thread_id)).size,3);
});
