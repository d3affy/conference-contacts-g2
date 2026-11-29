import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {createServer} from 'vite';
import pg from 'pg';
import {buildApi} from '../server/api.ts';
import {digest, migrate} from '../server/db.ts';
import {runBeforehiOne} from '../server/beforehi-work.ts';
import {paidOwner} from '../server/budget.ts';
import {authenticate} from '../server/accounts.ts';
import {startPairing,confirmPairing,chooseTransfer} from '../server/pairing.ts';
import {selectUserContext} from '../server/user-memory.ts';
import {pcm16MonoWav} from '../src/wav.ts';
const enabled={skip:!process.env.TEST_DATABASE_URL};
let admin,db,api,vite,GlassesAssistant,schema;
before(async()=>{
  if(enabled.skip)return;
  const url=new URL(process.env.TEST_DATABASE_URL);
  admin=new pg.Pool({connectionString:url.href});
  schema='test_lens_'+randomUUID().replaceAll('-','');
  await admin.query('CREATE SCHEMA '+schema);
  url.searchParams.set('options','-c search_path='+schema);
  db=new pg.Pool({connectionString:url.href});
  await migrate(db);
  api=await buildApi(db,async()=> 'Сохрани первый');
  vite=await createServer({configFile:false,appType:'custom',logLevel:'silent',server:{middlewareMode:true,hmr:false,watch:null}});
  ({GlassesAssistant}=await vite.ssrLoadModule('/src/glasses-assistant.ts'));
});
after(async()=>{await vite?.close();await api?.close();await db?.end();if(admin){
  await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();
}});
async function install(){
  const {token}=(await api.inject({method:'POST',url:'/api/sessions'})).json();
  const request=client(token);
  await request('/session');
  const account=(await db.query('SELECT account_id FROM account_installations i JOIN installations s ON s.id=i.installation_id WHERE s.token_hash=$1',[digest(token)])).rows[0].account_id;
  return {token,request,account,hud:new GlassesAssistant({beforehi:request},()=>{})};
}
function client(token){
  return async(path,method='GET',payload,extra={})=>{
    const response=await api.inject({method,url:'/api/v1'+path,headers:{authorization:'Bearer '+token,...extra},payload});
    assert.ok(response.statusCode<300,method+' '+path+' '+response.body);
    if(path==='/chat/turns'&&method==='POST')await runBeforehiOne(db,{});
    return response.statusCode===204?undefined:response.json();
  };
}
const choose=async(hud,id)=>{
  assert.ok(hud.snapshot().rows.some(row=>row.id===id),'Missing '+id+' on '+JSON.stringify(hud.snapshot()));
  await hud.act('bh-select',id);assert.equal(hud.snapshot().error,'');
};
const say=async(hud,text)=>{await hud.act('bh-question',undefined,text);assert.equal(hud.snapshot().error,'');};

test('the glasses home only offers conference searches when there is something to reopen',enabled,async()=>{
  const {request}=await install();
  let available=false;
  let opened=0;
  const hud=new GlassesAssistant({beforehi:request},()=>{},{
    available:()=>available,
    open:()=>{opened++;},
  });
  await hud.act('bh-open');
  assert.ok(!hud.snapshot().rows.some(row=>row.id==='directory'));
  await hud.act('bh-select','directory');
  await hud.act('bh-back');
  assert.equal(opened,0);
  assert.equal(hud.snapshot().title,'BeforeHi');
  assert.equal(hud.snapshot().active,true);

  available=true;
  assert.ok(hud.snapshot().rows.some(row=>row.id==='directory'&&row.label==='Conference searches'));
  await hud.act('bh-back');
  assert.equal(opened,0);
  await choose(hud,'directory');
  assert.equal(opened,1);
  assert.equal(hud.snapshot().active,false);
});

test('standalone glasses dictate a goal, retain it across account linking and use it in personalization',enabled,async t=>{
  const {token,account,hud,request}=await install();
  const restore=process.env.BEFOREHI_PAID;
  t.after(()=>{if(restore===undefined)delete process.env.BEFOREHI_PAID;else process.env.BEFOREHI_PAID=restore;});
  process.env.BEFOREHI_PAID='1';
  const voice=await api.inject({method:'POST',url:'/api/transcriptions',headers:{authorization:'Bearer '+token,'content-type':'audio/wav'},
    payload:Buffer.from(pcm16MonoWav(new Uint8Array(3200)))});
  assert.equal(voice.statusCode,200,voice.body);
  assert.equal(await paidOwner(db,account),true);
  await hud.act('bh-open');
  for(const [field,value] of [['about','Делаю визуальный редактор'],['goal','Хочу встретить основателей дизайн-студий']]){
    await choose(hud,field==='about'?'profile':field);
    if(field==='about')await choose(hud,'about');
    await choose(hud,'edit');await say(hud,value);
    assert.equal((await request('/preferences'))[field],'');
    await say(hud,'Да, сохрани');
    assert.equal((await request('/preferences'))[field],value);
  }
  assert.ok((await selectUserContext(db,account,'студии',{limit:8})).facts.some(f=>f.text.includes('основателей')));
  await request('/preferences','PATCH',{runtime:'codex'});
  assert.equal((await request('/preferences')).runtime,'codex');
  const phoneAccount=randomUUID(),phoneToken=randomBytes(32).toString('base64url');
  await db.query('INSERT INTO accounts(id,telegram_user_id) VALUES($1,5110001)',[phoneAccount]);
  await db.query("INSERT INTO telegram_sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[digest(phoneToken),phoneAccount]);
  const phone=client(phoneToken),g=await authenticate(db,'Bearer '+token),p=await authenticate(db,'Bearer '+phoneToken);
  await phone('/preferences','PATCH',{goal:'Keep this existing goal'});
  const pair=await startPairing(db,g,'pair-test');
  const pending=await confirmPairing(db,p,pair.code,'pair-test');
  assert.equal(pending.status,'legacy_selection_required');
  assert.equal((await chooseTransfer(db,g,pair.pairing_id,'transfer_all',pending.snapshot.revision)).status,'waiting_for_other_device');
  assert.equal((await chooseTransfer(db,p,pair.pairing_id,'transfer_all',pending.snapshot.revision)).status,'linked');
  assert.equal((await phone('/preferences')).about,'Делаю визуальный редактор');
  assert.equal((await request('/preferences')).goal,'Keep this existing goal');
});

test('a live directory contact opens the same personal Brief on the lenses and phone',enabled,async()=>{
  const {account,hud,token}=await install();
  const {installation}=await authenticate(db,'Bearer '+token);
  const eventId=randomUUID(),personId=randomUUID(),url='https://luma.com/berlin-product-night';
  const person={id:personId,name:'Mira Lee',company:'FrameLab',role:'Designer',attendance:'speaker',socials:{},
    bio:'Designer at FrameLab',place:'',locationSource:'',sources:[{url,label:'Programme',quote:'Mira Lee, Designer at FrameLab, is speaking at the product night.'}]};
  await db.query('INSERT INTO events(id,info) VALUES($1,$2)',[eventId,{id:eventId,name:'Product Night',url}]);
  await db.query('INSERT INTO people(id,profile) VALUES($1,$2)',[personId,person]);
  await db.query('INSERT INTO event_people(event_id,person_id,entry) VALUES($1,$2,$3)',[eventId,personId,person]);
  await db.query("INSERT INTO searches(id,owner,query,profile,event_id,results,status) VALUES($1,$2,'meet designers','',$3,$4,'done')",
    [randomUUID(),installation,eventId,JSON.stringify([{id:personId,reason:'Discuss prototypes',opener:'How do you test prototypes?'}])]);
  await hud.act('bh-person',personId,eventId);
  assert.equal(hud.snapshot().title,'Mira Lee',hud.snapshot().error);
  const brief=hud.snapshot().brief;
  await choose(hud,'notes');await choose(hud,'add');await say(hud,'Send the deck on Monday');
  const phoneToken=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO telegram_sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '1 day')",[digest(phoneToken),account]);
  const topic=await client(phoneToken)('/chat/topics/open','POST',{ref:{kind:'brief',brief_id:brief.id},prepare:false});
  assert.deepEqual(topic.personal.notes.map(note=>note.text),['Send the deck on Monday']);
  const unrelated=await install();
  await assert.rejects(unrelated.request('/chat/topics/open','POST',{ref:{kind:'directory_person',event_id:eventId,person_id:personId}}),/Contact not found/);
});

test('lenses and Mini App share the selected event, Upcoming, notes, quoted context and pending decisions',enabled,async()=>{
  const {account,hud,request}=await install();
  const phoneToken=randomBytes(32).toString('base64url');
  await db.query('INSERT INTO telegram_sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval \'1 day\')',[digest(phoneToken),account]);
  const phone=client(phoneToken);
  const events=[];
  for(const name of ['AI Pitch Night','AI Product Meetup']){
    const event={id:randomUUID(),name,start:new Date(Date.now()+86400000).toISOString(),city:'Berlin',timezone:'Europe/Berlin',
      url:'https://luma.com/'+randomUUID(),end:'',detail:name,source:'luma'};
    const id=randomUUID();
    await db.query('INSERT INTO events(id,info) VALUES($1,$2)',[event.id,event]);
    await db.query('INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,$3,$3,$4)',[id,account,name,
      {answer_id:id,hud:name,detail:'A published programme',event,why:'Meet product teams',conversation:'What are you building?',missing:[],evidence:[],outcome:'supported'}]);
    events.push({...event,brief_id:id});
  }
  const answer=randomUUID(),thread=randomUUID(),job=randomUUID(),q='Найди AI-митапы в Берлине';
  await db.query('INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,$3,$3,$4)',[answer,account,'Berlin meetups',
    {hud:'Two relevant events',detail:'Two events to explore',missing:[],evidence:[],events,outcome:'supported'}]);
  await db.query('INSERT INTO threads(id,owner,brief_id) VALUES($1,$2,$3)',[thread,account,answer]);
  await db.query("INSERT INTO turns(id,thread_id,brief_id,question,channel) VALUES($1,$2,$3,$4,'telegram')",[randomUUID(),thread,answer,q]);
  await db.query("INSERT INTO work_jobs(id,owner,kind,input_key,input,state,result) VALUES($1,$2,'brief',$3,$4,'done',$5)",
    [job,account,job,{chat:{message:q},thread_id:thread,question:q},{brief_id:answer}]);
  await hud.act('bh-open');await choose(hud,'history');await choose(hud,thread);await choose(hud,'turn:'+job);
  assert.equal(hud.snapshot().rows.filter(row=>row.id.startsWith('result:')).length,2);
  await say(hud,'Сохрани первый');
  assert.deepEqual((await phone('/bookmarks')).items.map(b=>b.brief_id),[events[0].brief_id]);
  await choose(hud,'details');assert.match(hud.snapshot().info,/Berlin/);
  await choose(hud,'phone:'+events[0].url);
  assert.deepEqual(hud.route(),{kind:'link',label:'Event page',url:events[0].url});
  await hud.act('bh-back');await hud.act('bh-back');
  await choose(hud,'upcoming');
  assert.equal((await phone('/home-events')).items[0].event_id,events[0].id);
  await hud.act('bh-open');await choose(hud,'upcoming');await choose(hud,hud.snapshot().rows[0].id);
  const ref={kind:'brief',brief_id:events[0].brief_id};
  const same=()=>phone('/chat/topics/open','POST',{ref,prepare:false});
  await choose(hud,'mark');assert.equal((await same()).personal.marked,true);
  await choose(hud,'notes');await choose(hud,'add');await say(hud,'Мира попросила прислать демо');
  let state=await same();assert.deepEqual(state.personal.notes.map(n=>n.text),['Мира попросила прислать демо']);
  await choose(hud,'note:'+state.personal.notes[0].id);await choose(hud,'attach');
  await say(hud,'О чём моя заметка?');
  assert.equal((await phone('/chat/threads/'+state.thread_id)).items.at(-1).attachments[0].text,'Мира попросила прислать демо');
  await say(hud,'Мира попросила ссылку на прототип');
  assert.ok(hud.snapshot().rows.some(r=>r.id==='yes'));
  assert.equal((await same()).personal.notes.length,1);
  await say(hud,'Да, сохрани');state=await same();
  assert.equal(state.personal.notes.length,2);
  await hud.act('bh-open');await choose(hud,'saved');await choose(hud,hud.snapshot().rows[0].id);
  await choose(hud,'upcoming');assert.equal((await phone('/home-events')).items.length,0);
  await choose(hud,'unsave');await choose(hud,'yes');
  assert.equal((await phone('/bookmarks')).items.length,0);
});
