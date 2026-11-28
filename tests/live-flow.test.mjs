import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createServer} from 'vite';
import {getTextWidth} from '@evenrealities/pretext';
import {validWav} from '../server/api.ts';
import {parseIntent} from '../server/models.ts';

const vite=await createServer({configFile:false,appType:'custom',logLevel:'silent',server:{middlewareMode:true,hmr:false,watch:null}});
after(()=>vite.close());
const {ConferenceSession}=await vite.ssrLoadModule('/src/session.ts');
const {createVoiceCapture}=await vite.ssrLoadModule('/src/voice.ts');
const {connectHud}=await vite.ssrLoadModule('/src/hud.ts');
const {OsEventTypeList:G}=await import('@evenrealities/even_hub_sdk');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('dictation distinguishes a normal release, upward lock and cancellation', async()=>{
  const {dictationZone}=await import('../src/dictation-gesture.ts');
  const start={x:315,y:410};
  const bounds={left:20,right:360,top:390,bottom:435};
  assert.equal(dictationZone(start,{x:310,y:401},bounds),'hold');
  assert.equal(dictationZone(start,{x:310,y:342},bounds),'lock');
  assert.equal(dictationZone(start,{x:220,y:338},bounds),'cancel');
  assert.equal(dictationZone(start,{x:230,y:412},bounds),'cancel');
  assert.equal(dictationZone(start,{x:315,y:451},bounds),'cancel');
  assert.equal(dictationZone(start,{x:389,y:413},bounds),'cancel');
});

test('dictation cancel feedback follows the leftward drag before and after the threshold', async()=>{
  const {dictationCancelProgress}=await import('../src/dictation-gesture.ts');
  assert.equal(dictationCancelProgress(315,330),0);
  assert.equal(dictationCancelProgress(315,315),0);
  assert.equal(dictationCancelProgress(315,279),0.25);
  assert.equal(dictationCancelProgress(315,243),0.5);
  assert.equal(dictationCancelProgress(315,207),0.75);
  assert.equal(dictationCancelProgress(315,150),1);
});

test('a failed optional profile request leaves the conference list usable', async () => {
  const session = new ConferenceSession({
    demo: false,
    listConferences: async () => [{ id: 'event', name: 'Event', detail: '' }],
    getProfile: async () => { throw new Error('Offline'); },
  }, () => {});
  await session.load();
  assert.equal(session.view('').error, '');
  assert.equal(session.view('').events[0].id, 'event');
});

test('opening the app resumes the original event choice without creating a new job', async () => {
  let loadedSearch;
  let saved = { id: 'pending', text: 'Find seed investors' };
  const session = new ConferenceSession({
    demo: false,
    listConferences: async () => [],
    createSearch: async () => assert.fail('A reload must reuse the existing search.'),
    getSearch: async id => {
      loadedSearch = id;
      return { status: 'choice', stage: 'Choose the event', choices: [{ id: 'event', name: 'Demo Day', detail: 'Berlin' }] };
    },
  }, () => {}, { read: () => saved, write: job => { saved = job; } });
  await session.start();
  assert.equal(loadedSearch, 'pending');
  assert.equal(session.view('').searchText, 'Find seed investors');
  assert.equal(session.view('').searchChoices[0].id, 'event');
  await session.act('cancel-search');
  assert.equal(saved, undefined);
});

test('a failed event confirmation can be retried in the same search', async () => {
  let attempts = 0;
  let searches = 0;
  const choice = { id: 'event', name: 'Event', detail: 'Berlin' };
  const session = new ConferenceSession({
    demo: false,
    createSearch: async () => { searches++; return { id: 'job' }; },
    getSearch: async () => ({ status: 'choice', stage: 'Choose an edition', choices: [choice] }),
    chooseSearch: async () => { if (++attempts === 1) throw new Error('Offline'); },
  }, () => {});
  await session.act('search', undefined, 'Find investors');
  await session.act('choose-search', choice.id);
  assert.deepEqual(session.view('').searchChoices, [choice]);
  await session.act('choose-search', choice.id);
  assert.equal(attempts, 2);
  assert.equal(searches, 1);
});

test('a transient status error keeps polling the same search', async () => {
  let searches = 0;
  let reads = 0;
  const session = new ConferenceSession({
    demo: false,
    createSearch: async () => { searches++; return { id: 'job' }; },
    getSearch: async id => {
      assert.equal(id, 'job');
      if (++reads === 1) throw Error('Connection interrupted');
      return { status: 'choice', stage: 'Choose an edition', choices: [{ id: 'event', name: 'Event', detail: 'Berlin' }] };
    },
  }, () => {});
  await session.act('search', undefined, 'Find investors');
  assert.equal(reads, 2);
  assert.equal(searches, 1);
  assert.equal(session.view('').searchError, '');
  assert.equal(session.view('').searchChoices[0].id, 'event');
});

test('a late transcription cannot replace a phone search already in progress', async () => {
  let releaseSearch;
  const session = new ConferenceSession({
    demo: false,
    createSearch: () => new Promise(resolve => { releaseSearch = resolve; }),
    getSearch: async () => ({ status: 'failed', error: 'Demo failure' }),
  }, () => {});
  await session.act('voice', undefined, 'Transcribing…');
  const pending = session.act('search', undefined, 'Find speakers');
  await session.act('transcript', undefined, 'Earlier request');
  assert.equal(session.view('').transcript, '');
  releaseSearch({ id: 'job' });
  await pending;
});

test('release during opening closes the G2 microphone and uploads one correctly framed WAV',async()=>{
  let grant;
  const calls=[],audio=[];
  const bridge={audioControl:(open,source)=>{calls.push([open,source]);return open?new Promise(r=>grant=r):Promise.resolve(true);}};
  const mic=createVoiceCapture(bridge,()=>{},wave=>audio.push(Buffer.from(wave)));
  mic.start(); mic.start(); mic.append(Uint8Array.of(0,1,2,3));
  const release=mic.finish(); grant(true); await release; await mic.finish();
  assert.deepEqual(calls.map(c=>c[0]),[true,false]);
  assert.equal(audio.length,1);assert.ok(validWav(audio[0]));assert.deepEqual([...audio[0].subarray(44)],[0,1,2,3]);
});
test('cancel drops buffered audio and always closes capture',async()=>{
  const calls=[];
  const mic=createVoiceCapture({audioControl:async flag=>{calls.push(flag);return true;}},()=>{},()=>assert.fail('Unexpected upload'));
  mic.start();await flush();mic.append(Uint8Array.of(1,0));await mic.finish(true);
  assert.deepEqual(calls,[true,false]);assert.equal(mic.isActive(),false);
});
test('the native hold-release gesture opens the microphone only on the live home screen',async()=>{
  const control=[], actions=[]; let event;
  const bridge={audioControl:async open=>{control.push(open);return true;},createStartUpPageContainer:async()=>0,
    rebuildPageContainer:async()=>true,onEvenHubEvent:fn=>{event=fn;}};
  let view={demo:false,events:[],mode:'events',searchChoices:[],searchStage:'',transcript:'',voiceStatus:'',notice:''};
  await connectHud(bridge,()=>view,(action,id,value)=>{
    actions.push([action,value]);
    if (action === 'voice') view = { ...view, voiceStatus: value };
  },()=>{}, async b=>{assert.ok(validWav(Buffer.from(b)));return 'Find speakers';});
  event({sysEvent:{eventType:G.LONG_PRESS_EVENT}});await flush();
  event({audioEvent:{audioPcm:Uint8Array.of(4,0)}});event({sysEvent:{eventType:G.LONG_PRESS_RELEASE_EVENT}});await flush();
  assert.deepEqual(control,[true,false]);assert.deepEqual(actions.at(-1),['transcript','Find speakers']);
  view={...view,mode:'people',person:{id:'x',socials:{}}};
  event({sysEvent:{eventType:G.LONG_PRESS_EVENT}});event({sysEvent:{eventType:G.LONG_PRESS_RELEASE_EVENT}});
  assert.deepEqual(control,[true,false]);assert.equal(actions.at(-1)[0],'events');
});

test('BeforeHi on the lenses selects the tapped result and receives hold-to-speak while the directory is open',async()=>{
  let event,redraw,page;
  const control=[],actions=[];
  const view={demo:false,mode:'people',person:{id:'directory-contact',socials:{}},beforehi:{active:true,title:'Berlin meetups',
    info:'Two matches for your goal.',busy:'',error:'',badge:'',voice:'',
    rows:[{id:'first',label:'Pitch night'},{id:'second',label:'Meetup'}]}};
  redraw=await connectHud({
    audioControl:async open=>{control.push(open);return true;},
    createStartUpPageContainer:async p=>{page=p;return 0;},rebuildPageContainer:async()=>true,onEvenHubEvent:cb=>{event=cb;},
  },()=>view,(action,id,value)=>{
    actions.push([action,id,value]);
    if(action==='bh-voice'){view.beforehi.voice=value;void redraw?.();}
  },()=>{},async wav=>{assert.ok(validWav(Buffer.from(wav)));return 'Сохрани первый';});
  assert.deepEqual(page.listObject[0].itemContainer.itemName,['Pitch night','Meetup']);
  assert.ok(page.textObject.some(row=>row.content.includes('Two matches')));
  event({listEvent:{eventType:G.CLICK_EVENT,currentSelectItemIndex:1}});
  assert.deepEqual(actions.at(-1).slice(0,2),['bh-select','second']);
  event({sysEvent:{eventType:G.LONG_PRESS_EVENT}});await flush();
  event({audioEvent:{audioPcm:new Uint8Array(3200)}});event({sysEvent:{eventType:G.LONG_PRESS_RELEASE_EVENT}});await flush();
  assert.deepEqual(control,[true,false]);
  assert.deepEqual(actions.at(-1),['bh-question',undefined,'Сохрани первый']);
});

test('the glasses submit the transcript as edited in the phone companion', async () => {
  let listener;
  let submitted;
  const session = new ConferenceSession({
    demo: false,
    createSearch: async text => { submitted = text; return { id: 'job' }; },
    getSearch: async () => ({ status: 'failed', error: 'Test result' }),
  }, () => {});
  await session.act('transcript', undefined, 'Find founders');
  await session.act('edit-transcript', undefined, '');
  assert.equal(session.view('').reviewingTranscript, true);
  await session.act('edit-transcript', undefined, 'Find seed investors');
  await connectHud({
    createStartUpPageContainer: async () => 0,
    rebuildPageContainer: async () => true,
    onEvenHubEvent: fn => { listener = fn; },
  }, () => session.view(''), (action, id, value) => { void session.act(action, id, value); }, () => {});
  listener({ textEvent: { eventType: G.CLICK_EVENT } });
  assert.equal(submitted, 'Find seed investors');
});

test('a first glasses tap stays on the card until the bookmark is confirmed', async () => {
  let listener, redraw, page, unblockSave;
  const person = { id: 'p', name: 'Presenter', role: 'Founder', company: 'Acme', opener: '', reason: '', socials: {} };
  const entry = { person, contact: { saved: false, met: false, note: '', recipient: '' } };
  const session = new ConferenceSession({
    demo: true,
    listAttendees: async () => [entry],
    updateContact: async () => {
      await new Promise(resolve => { unblockSave = resolve; });
      return { ...entry.contact, saved: true };
    },
  }, () => { void redraw?.(); });
  await session.load('event');
  redraw = await connectHud({
    createStartUpPageContainer: async initial => { page = initial; return 0; },
    rebuildPageContainer: async rebuilt => { page = rebuilt; return true; },
    onEvenHubEvent: fn => { listener = fn; },
  }, () => session.view(''), (action, id) => { void session.act(action, id); }, () => {});
  const tap = () => listener({ textEvent: { eventType: G.CLICK_EVENT } });
  tap();
  await flush();
  assert.equal(page.listObject?.length ?? 0, 0);
  assert.ok(page.textObject.some(line => line.content === 'Saving…'));
  unblockSave();
  await flush();
  assert.equal(page.listObject?.length ?? 0, 0);
  tap();
  await flush();
  assert.ok(page.listObject[0].itemContainer.itemName.includes('Remove from saved'));
});

test('a rapid swipe skips superseded card art and sends the newest name and socials together', async t => {
  const people = ['Alpha', 'Bravo', 'Charlie'].map(name => ({
    id: name, name, role: 'Founder', company: name + ' Labs', opener: 'How did it start?',
    reason: '', place: '', locationSource: '', socials: { telegram:'example', x:'example' },
  }));
  let view, redraw, releaseRebuild;
  const art = [], rendered = [];
  const viewOf = index => ({ events:[], eventId:'demo', mode:'people', person:people[index],
    position:index+1, total:people.length, demo:true, agendaOpen:false });
  view = viewOf(0);
  let heading;
  const ctx = { font:'', fillRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, closePath(){}, fill(){}, stroke(){},
    rect(){}, save(){}, restore(){}, translate(){}, arc(){}, strokeRect(){},
    measureText:name=>({width:name.length*20}),
    fillText(name){if(this.font.includes('35px')) heading=name;},
  };
  Object.defineProperty(globalThis, 'document', { configurable:true, value:{
    addEventListener(){}, createElement:()=>({getContext:()=>ctx, toBlob:callback=>callback(new Blob([heading]))}),
  } });
  t.after(()=>{delete globalThis.document;});
  const bridge = {
    createStartUpPageContainer: async () => 0,
    rebuildPageContainer: async page => {
      rendered.push(page);
      if (rendered.length===1) await new Promise(resolve=>{releaseRebuild=resolve;});
      return true;
    },
    updateImageRawData: async image => {
      const page = rendered.at(-1);
      assert.equal(page.imageObject?.[0]?.containerID, image.containerID);
      assert.equal(page.imageObject.length, 1);
      art.push(new TextDecoder().decode(image.imageData));
      assert.ok(page.textObject.some(text=>text.content.includes(art.at(-1) + ' Labs')));
      assert.ok(page.textObject.every(text=>!text.content.includes('Telegram · X')));
      return 'success';
    },
    onEvenHubEvent: () => {},
  };
  redraw = await connectHud(bridge,()=>view,()=>{},()=>{});
  const work = redraw();
  await flush();
  assert.ok(releaseRebuild, 'the first graphic page is waiting for the bridge');
  view=viewOf(1); void redraw();
  view=viewOf(2); void redraw();
  releaseRebuild();
  await work;
  assert.deepEqual(art, ['Charlie']);
  assert.notEqual(rendered[0].imageObject[0].containerID, rendered.at(-1).imageObject[0].containerID);
});

test('the location box fits the time and place and stays at the right edge', async () => {
  let page;
  const view = { events:[], eventId:'demo', mode:'people', position:1, total:1, demo:true,
    person:{ id:'person', name:'Mira Lee', role:'Tech Lead', company:'Runbook', socials:{}, opener:'',
      place:'12:30 · Booth A3', locationSource:'Booth map' } };
  const redraw = await connectHud({
    createStartUpPageContainer: async initial=>{page=initial;return 0;},
    rebuildPageContainer: async next=>{page=next;return true;},
    onEvenHubEvent:()=>{},
  },()=>view,()=>{},()=>{});
  const box=page.textObject.find(text=>text.borderWidth===1);
  const room=box.width-2*(box.borderWidth+box.paddingLength);
  assert.equal(box.xPosition+box.width,565);
  assert.equal(box.content,'12:30 · Booth A3');
  const slack=room-getTextWidth(box.content);
  assert.ok(slack>=0 && slack<=3, `the box had ${slack} px of extra room`);

  view.person.place='12:30 · Northern Pavilion, Demo Booth A3';
  await redraw();
  const longBox=page.textObject.find(text=>text.borderWidth===1);
  assert.ok(longBox.width>box.width && longBox.width<=211);
  assert.equal(longBox.xPosition+longBox.width,565);
  assert.match(longBox.content,/^12:30.*\.{3}$/);
});
test('confirming an edition polls the original job and saved-only people stay in the saved view',async()=>{
  const calls=[]; let choice=false;
  const entry=id=>({person:{id,name:id,socials:{}},contact:{saved:id==='previous',met:false,note:'',recipient:''}});
  const repo={demo:false,getProfile:async()=>'Existing profile',listConferences:async()=>choice?[{id:'e',name:'My event',detail:''}]:[],
    createSearch:async text=>{calls.push(text);return {id:'job'};},
    getSearch:async id=>{assert.equal(id,'job');return choice?{status:'done',eventId:'e'}:{status:'choice',stage:'Choose your event',choices:[{id:'e',name:'My event',detail:'London'}]};},
    chooseSearch:async(id,e)=>{assert.equal(id,'job');assert.equal(e,'e');choice=true;return {id};},
    listAttendees:async()=>[entry('current'),{...entry('previous'),savedOnly:true}]};
  const session=new ConferenceSession(repo,()=>{});await session.load();assert.equal(session.view('').profile,'Existing profile');
  await session.act('search',undefined,'Find founders'); assert.equal(session.view('').searchChoices.length,1);
  await session.act('choose-search','e');assert.equal(calls.length,1);assert.equal(session.view('').events[0].name,'My event');
  assert.equal(session.view('').total,1);assert.equal(session.view('').person.id,'current');
  await session.act('saved');assert.equal(session.view('').person.id,'previous');
  assert.deepEqual(session.view('').people.map(p => p.id), ['previous']);
});
test('typed Russian and English links preserve explicit role over a saved preference without providers',async()=>{
  const key=process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    for(const text of ['https://luma.com/test хочу найти инвесторов','Find investors https://luma.com/test']) {
      const i=await parseIntent(text,'I usually meet engineers in fintech');
      assert.equal(i.eventUrl,'https://luma.com/test');assert.deepEqual(i.requiredRoles,['investor']);assert.deepEqual(i.roles,['investor']);
    }
  } finally {if(key!==undefined) process.env.OPENAI_API_KEY=key;}
});

test('goal-first searches extract the conference name in both supported languages', async () => {
  const oldKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const english = await parseIntent('Find seed investors at Super Demo Day', '');
    assert.equal(english.eventName, 'Super Demo Day');
    assert.deepEqual(english.requiredRoles, ['investor']);
    assert.deepEqual(english.stages, ['seed']);
    const russian = await parseIntent('Хочу найти инженеров на Software Craftsmanship For The AI Age', '');
    assert.equal(russian.eventName, 'Software Craftsmanship For The AI Age');
    assert.deepEqual(russian.requiredRoles, ['engineer']);
  } finally { if (oldKey !== undefined) process.env.OPENAI_API_KEY = oldKey; }
});

test('editing an empty result keeps the same conference and the original list visible during work', async () => {
  const conference = { id: 'event', name: 'Demo Day', detail: '' };
  let submitted, finish;
  const session = new ConferenceSession({
    demo: false,
    listConferences: async () => [conference],
    getResults: async () => ({ attendees: [], summary: { mode: 'match', goal: 'Find investors', rosterSize: 12 } }),
    createSearch: async (text, options) => {
      submitted = { text, options };
      return { id: 'new' };
    },
    getSearch: () => new Promise(resolve => { finish = resolve; }),
  }, () => {});
  await session.load('event');
  await session.act('refine');
  assert.equal(session.view('').refineText, 'Find investors');
  const pending = session.act('refine-search', undefined, 'Find speakers');
  await flush();
  assert.equal(session.view('').eventId, 'event');
  assert.equal(session.view('').results.goal, 'Find investors');
  assert.deepEqual(submitted, { text: 'Find speakers', options: { eventId: 'event' } });
  await session.act('cancel-search');
  finish({ id:'new', status:'failed', stage:'Cancelled' });
  await pending;
  assert.equal(session.view('').refineText, 'Find speakers');
  assert.equal(session.view('').mode, 'people');
});
