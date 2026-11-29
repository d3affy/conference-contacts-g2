import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {randomBytes,randomUUID,createHash,createHmac} from 'node:crypto';
import pg from 'pg';
import {buildApi} from '../server/api.ts';
import {migrate,digest} from '../server/db.ts';
import {runBeforehiOne} from '../server/beforehi-work.ts';
import {calendarMeeting,listUpcomingForOwner} from '../server/calendar.ts';
import {lumaAccessToken} from '../server/luma-oauth.ts';
import {researchChat} from '../server/chat-research.ts';
import {resolveUpcoming} from '../server/chat-upcoming.ts';

const databaseUrl=process.env.TEST_DATABASE_URL, enabled={skip:!databaseUrl};
let db,admin,api,config,schema,challenge,refreshes=0,fail=false,revoked=false,tokenLifetime=3600;
const day=n=>new Date(Date.now()+n*86400000).toISOString();
const fixture=(id,n,approval_status,visibility='public')=>({event:{id,name:'Event '+id,url:'https://luma.com/'+id,
  start_at:day(n),end_at:day(n+0.05),location:'Room '+id,visibility},approval_status});
let events=[];
async function fetcher(input,options) {
  const url=new URL(input);
  if(url.hostname==='api.luma.com') {
    if(url.pathname==='/oauth/revoke'){revoked=true;return Response.json({});}
    assert.equal(options.body.get('resource'),'https://mcp.luma.com');
    if(options.body.get('grant_type')==='authorization_code'){
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'),challenge);
      return Response.json({access_token:'access-initial',refresh_token:'refresh-test',expires_in:tokenLifetime});
    }
    refreshes++;assert.equal(options.body.get('refresh_token'),'refresh-test');
    return Response.json({access_token:'renewed',expires_in:3600});
  }
  assert.equal(url.origin,'https://mcp.luma.com');
  const req=JSON.parse(options.body);
  if(req.method==='notifications/initialized')return new Response(null,{status:202});
  if(req.method==='tools/call'){assert.equal(req.params.name,'list_events');if(fail)return new Response('',{status:503});}
  return Response.json({jsonrpc:'2.0',id:req.id,result:req.method==='initialize'?{protocolVersion:'2025-06-18'}:
    {content:[{type:'text',text:JSON.stringify({events,next_cursor:null})}]}});
}
before(async()=>{
  if(!databaseUrl)return;
  schema='test_luma_'+randomUUID().replaceAll('-','');admin=new pg.Pool({connectionString:databaseUrl});
  await admin.query('CREATE SCHEMA '+schema);
  const url=new URL(databaseUrl);url.searchParams.set('options','-c search_path='+schema);db=new pg.Pool({connectionString:url.href});
  await migrate(db);config={origin:'https://app.example.test',encryptionKey:randomBytes(32).toString('base64url'),
    botToken:'local-test-bot',botUsername:'beforehi_test_bot',fetcher};
  api=await buildApi(db,async()=>'',config);
});
after(async()=>{
  await api?.close();await db?.end();if(admin){await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();}
});
const call=(method,path,token,payload)=>api.inject({method,url:'/api/v1'+path,headers:token?{authorization:'Bearer '+token}:{},payload});
async function owner(){
  const token=(await api.inject({method:'POST',url:'/api/sessions'})).json().token;
  await call('GET','/session',token);
  const {rows:[account]}=await db.query('SELECT account_id FROM account_installations ai JOIN installations i ON i.id=ai.installation_id WHERE i.token_hash=$1',[digest(token)]);
  return {token,id:account.account_id};
}
async function start(token,returnTo='onboarding'){
  const r=await call('POST','/connections/luma/start',token,{return_to:returnTo});assert.equal(r.statusCode,200,r.body);
  const url=new URL(r.json().authorization_url);challenge=url.searchParams.get('code_challenge');
  assert.equal(url.searchParams.get('client_id'),config.origin+'/api/v1/connections/luma/client.json');
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  return url.searchParams.get('state');
}
const callback=(state,extra)=>call('GET','/connections/luma/callback?'+new URLSearchParams({state,...extra}));
test('Telegram callback returns to the launching screen with a tappable fallback',enabled,async()=>{
  const params=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:51422,first_name:'Test'})});
  const key=createHmac('sha256','WebAppData').update(config.botToken).digest();
  params.set('hash',createHmac('sha256',key).update([...params].map(([k,v])=>k+'='+v).join('\n')).digest('hex'));
  const auth=await call('POST','/auth/telegram',undefined,{initData:params.toString()});assert.equal(auth.statusCode,200,auth.body);
  const {token}=auth.json();
  const cancel=await callback(await start(token),{error:'access_denied'});
  assert.match(cancel.body,/href="https:\/\/t.me\/beforehi_test_bot\?startapp=onboarding"/);
  const linked=await callback(await start(token,'settings'),{code:'signed-account'});
  assert.match(linked.body,/http-equiv="refresh" content="0;url=https:\/\/t.me\/beforehi_test_bot\?startapp=settings_sources"/);
  const id=(await call('GET','/connections',token)).json().items[0].id;
  await call('DELETE','/connections/'+id,token);
});
test('Google calendar invitations preserve the Luma event ID across different link formats',()=>{
  const event={id:'google',summary:'My RSVP',start:{dateTime:day(1)},end:{dateTime:day(1)}};
  const byId=calendarMeeting({...event,description:'RSVP: https://lu.ma/e/evt-123?from=calendar'},Date.now());
  assert.equal(byId.lumaId,'evt-123');assert.equal(byId.eventUrl,undefined);
  const byUrl=calendarMeeting({...event,description:'See https://lu.ma/demo-night.',iCalUID:'evt-123@lu.ma'},Date.now());
  assert.equal(byUrl.eventUrl,'https://luma.com/demo-night');assert.equal(byUrl.lumaId,'evt-123');
  assert.equal(byUrl.publicUrl,false);
});
test('personal consent is account-bound, cancellable and one-time; connecting keeps the calendar screen',enabled,async()=>{
  const meta=await call('GET','/connections/luma/client.json');assert.equal(meta.statusCode,200,meta.body);
  assert.deepEqual(meta.json().redirect_uris,[config.origin+'/api/v1/connections/luma/callback']);
  const a=await owner(),b=await owner(),state=await start(a.token);
  assert.equal((await callback(state,{error:'access_denied'})).statusCode,200);
  assert.equal((await callback(state,{code:'replay'})).statusCode,400);
  const linked=await callback(await start(a.token),{code:'synthetic'}); assert.equal(linked.statusCode,200,linked.body);
  assert.equal((await call('GET','/profile/setup',a.token)).json().step,'calendar');
  const {rows:[c]}=await db.query('SELECT id,credential FROM connections WHERE owner=$1',[a.id]);
  assert.ok(c.credential && !c.credential.includes('refresh-test'));
  assert.deepEqual((await call('GET','/connections',b.token)).json().items,[]);
  assert.equal((await call('POST','/connections/'+c.id+'/sync',b.token)).statusCode,404);
  assert.equal((await call('DELETE','/connections/'+c.id,a.token)).statusCode,204);
  assert.equal(revoked,true);
});
test('successful snapshots reconcile Upcoming, preserve Brief and notes, and retain the last good list during outages',enabled,async()=>{
  const a=await owner(),b=await owner();
  const authorized=await callback(await start(a.token),{code:'test'});assert.equal(authorized.statusCode,200,authorized.body);
  const connection=(await call('GET','/connections',a.token)).json().items[0];
  const sync=async()=>{
    const r=await call('POST','/connections/'+connection.id+'/sync',a.token);assert.equal(r.statusCode,202,r.body);
    assert.equal(await runBeforehiOne(db,config),true);
  };
  const meetings=async()=>(await call('GET','/meetings',a.token)).json().items;
  events=[fixture('forum',1,'approved'),fixture('pitch',1,'waitlist','private'),fixture('invite',3,'invited')];
  assert.equal(await runBeforehiOne(db,config),true); // The OAuth callback queues the first sync.
  const initial=await meetings();
  const first=initial.find(e=>e.title==='Event forum'),second=initial.find(e=>e.title==='Event pitch');
  assert.equal((await meetings()).length,2);assert.equal(first.registration_status,'confirmed');assert.equal(second.registration_status,'waitlisted');
  assert.equal(second.event_url,null);assert.equal((await call('GET','/meetings',b.token)).json().items.length,0);
  assert.equal((await call('GET','/connections',a.token)).json().items[0].upcoming_count,2);
  const topic=(await call('POST','/chat/topics/open',a.token,{ref:{kind:'meeting',meeting_id:second.id},prepare:false})).json();
  const edit=await call('POST','/chat/topics/'+topic.thread_id+'/brief',a.token,{action:'add_note',text:'Ask about the demo',version:topic.personal.version,client_request_id:randomUUID()});
  assert.equal(edit.statusCode,200,edit.body);
  const brief=randomUUID();await db.query("INSERT INTO briefs(id,owner,subject,title,connection_id,answer) VALUES($1,$2,'','My brief',$3,$4)",[brief,a.id,connection.id,{outcome:'supported',evidence:[],missing:[],detail:'Notes',hud:'Notes'}]);
  await db.query('INSERT INTO bookmarks(id,owner,brief_id) VALUES($1,$2,$3)',[randomUUID(),a.id,brief]);
  const google=randomUUID();await db.query("INSERT INTO connections(id,owner,provider) VALUES($1,$2,'google_calendar')",[google,a.id]);
  await db.query("INSERT INTO meetings(id,owner,connection_id,external_id,title,starts_at,ends_at,event_url) VALUES($1,$2,$3,'copy','Other title',$4,$4,'https://luma.com/forum')",[randomUUID(),a.id,google,day(1)]);
  await db.query("INSERT INTO events(id,info) VALUES('forum',$1)",[{id:'forum',name:first.title,url:'https://luma.com/forum',start:first.starts_at}]);
  await db.query("INSERT INTO work_jobs(id,owner,kind,input_key,input,state,result) VALUES($1,$2,'event','manual',$3,'done',$4)",
    [randomUUID(),a.id,{eventUrl:'https://luma.com/forum'},{event_id:'forum'}]);
  assert.equal((await meetings()).length,2);
  assert.equal((await call('GET','/home-events',a.token)).json().items.length,0);
  const tomorrow=day(1).slice(0,10);
  assert.equal((await listUpcomingForOwner(db,a.id,{from:tomorrow,through:tomorrow,timezone:'UTC'})).length,2);
  events=[fixture('forum',6,'approved'),fixture('new',8,'pending'),fixture('pitch',1,'declined','private')];
  const scheduled=await db.query("SELECT run_after BETWEEN now()+interval '14 minutes' AND now()+interval '16 minutes' AS due FROM work_jobs WHERE connection_id=$1 AND kind='calendar'",[connection.id]);
  assert.equal(scheduled.rows[0].due,true);
  await db.query("UPDATE work_jobs SET run_after=now() WHERE connection_id=$1 AND kind='calendar'",[connection.id]);
  assert.equal(await runBeforehiOne(db,config),true);
  const changed=await meetings();
  assert.deepEqual(changed.map(e=>e.title),['Event forum','Event new']);assert.equal(changed[0].id,first.id);
  assert.equal(changed[0].starts_at,events[0].event.start_at);
  assert.equal((await call('GET','/chat/threads/'+topic.thread_id,a.token)).json().personal.notes[0].text,'Ask about the demo');
  assert.equal((await db.query('SELECT 1 FROM bookmarks WHERE brief_id=$1',[brief])).rowCount,1);
  fail=true;await sync();fail=false;
  assert.deepEqual(await meetings(),changed.map(e=>({...e,coverage:'partial'})));
  assert.equal((await call('GET','/connections',a.token)).json().items.find(c=>c.id===connection.id).sync_status,'error');
  events=[{...fixture('forum',6,'approved'),event:{...events[0].event,canceled_at:new Date().toISOString()}}];
  await sync();assert.equal((await meetings()).length,0);
  assert.equal((await call('GET','/home-events',a.token)).json().items.length,0);
  events=[];await sync();assert.equal((await meetings()).length,0);
  assert.equal((await call('GET','/connections',a.token)).json().items.find(c=>c.id===connection.id).coverage,'ready');
  await call('DELETE','/connections/'+connection.id,a.token);
});
test('simultaneous token renewals consume a refresh token once even when the provider omits its replacement',enabled,async()=>{
  tokenLifetime=0;const a=await owner();
  assert.equal((await callback(await start(a.token),{code:'rotate'})).statusCode,200);
  const {rows:[grant]}=await db.query("SELECT id,owner,revision FROM connections WHERE owner=$1 AND active",[a.id]);
  assert.deepEqual(await Promise.all([lumaAccessToken(db,config,grant),lumaAccessToken(db,config,grant)]),['renewed','renewed']);
  assert.equal(refreshes,1);
});

test('the chat resolves the owner’s local day and asks which event without searching for private meeting titles',enabled,async(t)=>{
  const a=await owner(),b=await owner(),c=randomUUID();
  await db.query("INSERT INTO connections(id,owner,provider) VALUES($1,$2,'luma_account')",[c,a.id]);
  const dayLocal=day(2).slice(0,10);
  for(const [index,title] of ['Private pitch breakfast','Private evening demo'].entries()){
    const time=dayLocal+(index?'T16:00:00Z':'T08:00:00Z');
    await db.query(`INSERT INTO meetings(id,owner,connection_id,external_id,title,starts_at,ends_at,registration_status,public_event_url)
      VALUES($1,$2,$3,$4,$5,$6,$6,'confirmed',false)`,[randomUUID(),a.id,c,String(index),title,time]);
  }
  const env={BEFOREHI_PAID:'1',OPENAI_API_KEY:'fixture',EXA_API_KEY:'fixture'};
  for(const [key,value] of Object.entries(env)){const previous=process.env[key];process.env[key]=value;
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});}
  const args={from:dayLocal,through:dayLocal,timezone:'UTC',purpose:'identify'};
  const outputs=[];
  const question='С кем поговорить на моём мероприятии?';
  const job={id:randomUUID(),owner:a.id,lease:randomUUID(),attempts:1,input:{chat:{message:question,timezone:'Europe/Berlin',context:{},runtime:'responses'}}};
  const simulatedModel=async(url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const input=JSON.parse(opts.body).input,calls=input.filter(i=>i.type==='function_call_output');
    if(calls.length)outputs.push(JSON.parse(calls.at(-1).output));
    const fn=(name,args)=>[{type:'function_call',name,call_id:'call-'+calls.length,arguments:JSON.stringify(args)}];
    const output=!calls.length?fn('list_upcoming',args):calls.length===1?fn('search_exa',{query:'Private pitch breakfast'}):
      [{type:'message',content:[{type:'output_text',text:'{}'}]}];
    return Response.json({status:'completed',output,usage:{input_tokens:10,output_tokens:10}});
  };
  const result=await researchChat(db,job,simulatedModel);
  assert.deepEqual(outputs[0].items.map(x=>x.title),['Private pitch breakfast','Private evening demo']);
  assert.ok(outputs[0].items.every(x=>x.public_source===null));
  assert.equal(outputs[1].status,'policy_blocked');
  assert.match(result.reply[0].text,/О каком из этих мероприятий/);
  assert.equal(result.upcomingChoices.timezone,'Europe/Berlin');
  const pick={window:result.upcomingChoices,id:result.upcomingChoices.ids[0]};
  assert.equal((await resolveUpcoming(db,a.id,args,'Europe/Berlin',pick)).items[0].title,'Private pitch breakfast');
  assert.deepEqual((await resolveUpcoming(db,b.id,args,'Europe/Berlin',pick)).items,[]);
  const brief=randomUUID(),thread=randomUUID();
  await db.query("INSERT INTO threads(id,owner) VALUES($1,$2)",[thread,a.id]);
  await db.query("INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,'','Upcoming',$3)",
    [brief,a.id,{outcome:'partial',detail:result.reply[0].text,upcoming_choices:result.upcomingChoices,missing:[],evidence:[]}]);
  await db.query("INSERT INTO turns(id,thread_id,brief_id,question,channel) VALUES($1,$2,$3,$4,'telegram')",[randomUUID(),thread,brief,question]);
  const followup=await researchChat(db,{...job,id:randomUUID(),input:{...job.input,thread_id:thread,
    chat:{...job.input.chat,message:'Во сколько первый?'}}},async()=>Response.json({status:'completed',output:[]}));
  assert.match(followup.reply[0].text,/Private pitch breakfast/);
  assert.doesNotMatch(followup.reply[0].text,/Private evening demo/);
});
