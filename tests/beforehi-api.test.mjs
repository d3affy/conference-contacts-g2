import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { buildApi } from '../server/api.ts';
import { digest, migrate } from '../server/db.ts';
import { meteredStt } from '../server/deepgram.ts';
import { runBeforehiOne } from '../server/beforehi-work.ts';
import { refreshProfileSources } from '../server/profile-sources.ts';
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

test('onboarding progress and public project sources follow the Telegram account', enabled, async () => {
  const owner=await telegram(8095101), other=await telegram(8095102);
  assert.equal((await request('GET','/profile/setup',owner)).json().step,'calendar');
  assert.equal((await request('PATCH','/profile/setup',owner,{step:'profile'})).json().step,'profile');
  const fixture=await buildApi(db,async()=>'',{...config,fetcher:async input=>{
    assert.equal(new URL(input).href,'https://project.example.com/editor');
    return new Response('<title>ClearFrame</title><meta name="description" content="A visual editor for design teams.">',{
      headers:{'content-type':'text/html'},
    });
  }});
  try {
    const added=await fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:{authorization:'Bearer '+owner},
      payload:{provider:'website',url:'project.example.com/editor?utm_source=share'}});
    assert.equal(added.statusCode,201,added.body);
    const {id}=added.json();
    assert.equal(added.json().url,'https://project.example.com/editor');
    for(const url of ['https://project.example.com/editor','https://www.project.example.com/editor/?utm_source=share#demo']) {
      const duplicate=await fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:{authorization:'Bearer '+owner},
        payload:{provider:'website',url}});
      assert.equal(duplicate.statusCode,409,duplicate.body);
      assert.equal(duplicate.json().error,'This website is already added.');
    }
    assert.deepEqual((await request('GET','/profile/setup',owner)).json().sources.map(source=>source.id),[id]);
    assert.equal((await request('GET','/profile/setup',owner)).json().description_status,'pending');
    assert.match((await request('GET','/preferences',owner)).json().source_about,/ClearFrame/);
    assert.deepEqual((await request('GET','/profile/setup',other)).json().sources,[]);
    assert.equal((await request('DELETE','/profile/sources/'+id,other)).statusCode,404);
    assert.equal((await request('PATCH','/profile/setup',owner,{step:'goal'})).json().step,'goal');
    assert.equal((await request('GET','/profile/setup',owner)).json().step,'goal');
    assert.equal((await request('PATCH','/profile/setup',owner,{step:'profile'})).json().step,'goal');
    assert.equal((await request('PATCH','/profile/setup',owner,{step:'done'})).json().step,'done');
    assert.equal((await request('PATCH','/profile/setup',owner,{step:'profile'})).json().step,'done');
    assert.equal((await request('DELETE','/profile/sources/'+id,owner)).statusCode,204);
    assert.equal((await request('GET','/preferences',owner)).json().source_about,'');
  } finally {await fixture.close();}
});

test('removing an imported project is owner-scoped and restores after explicit source recovery', enabled, async t => {
  const token = await telegram(8095110);
  const other = await telegram(8095111);
  const oldPaid = process.env.BEFOREHI_PAID, oldKey = process.env.OPENAI_API_KEY;
  process.env.BEFOREHI_PAID = '1';
  process.env.OPENAI_API_KEY = 'fixture-project-removal';
  let refreshFails = false, includeEditor = true;
  t.after(() => {
    if (oldPaid === undefined) delete process.env.BEFOREHI_PAID; else process.env.BEFOREHI_PAID = oldPaid;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey;
  });
  const sourceUrl = 'https://projects.example.com';
  const importConfig = { ...config, fetcher: async (input, options) => {
    const target = new URL(input);
    if (target.hostname === 'api.openai.com') {
      assert.doesNotMatch(options.body, /Alpha Editor|Collaborative editing|\/alpha/);
      return Response.json({ status: 'completed', usage: { input_tokens: 10, output_tokens: 10 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ description: 'I build planning tools.' }) }] }] });
    }
    assert.equal(target.origin, sourceUrl);
    if (refreshFails) throw new Error('Synthetic source outage');
    if (target.pathname === '/') return new Response(
      '<title>Project Studio</title><meta name="description" content="I build useful software.">' +
      '<main>' + (includeEditor ? '<article><a class="project-card" href="/alpha">Alpha Editor</a><p>Collaborative editing for teams.</p></article>' : '') +
      '<article><a class="project-card" href="/beta">Beta Planner</a><p>Planning tools for product teams.</p></article></main>',
      { headers: { 'content-type': 'text/html' } });
    throw new Error('Unexpected project fetch: ' + target.href);
  } };
  const fixture = await buildApi(db, async () => '', importConfig);
  try {
    const headers = { authorization: 'Bearer ' + token };
    const added = await fixture.inject({ method: 'POST', url: prefix + '/profile/sources', headers,
      payload: { provider: 'website', url: sourceUrl } });
    assert.equal(added.statusCode, 201, added.body);
    const source = added.json();
    assert.deepEqual(source.projects.map(project => project.name), ['Alpha Editor', 'Beta Planner']);

    const forbidden = await fixture.inject({ method: 'DELETE', url: prefix + '/profile/sources/' + source.id + '/projects',
      headers: { authorization: 'Bearer ' + other }, payload: { name: 'Alpha Editor', url: sourceUrl + '/alpha' } });
    assert.equal(forbidden.statusCode, 404, forbidden.body);

    const removed = await fixture.inject({ method: 'DELETE', url: prefix + '/profile/sources/' + source.id + '/projects',
      headers, payload: { name: 'Alpha Editor', url: sourceUrl + '/alpha' } });
    assert.equal(removed.statusCode, 204, removed.body);
    const invented = await fixture.inject({ method: 'DELETE', url: prefix + '/profile/sources/' + source.id + '/projects',
      headers, payload: { name: 'Never Imported', url: sourceUrl + '/never-imported' } });
    assert.equal(invented.statusCode, 404, invented.body);
    const repeated = await fixture.inject({ method: 'DELETE', url: prefix + '/profile/sources/' + source.id + '/projects',
      headers, payload: { name: 'Alpha Editor', url: sourceUrl + '/alpha' } });
    assert.equal(repeated.statusCode, 204, repeated.body);

    const setup = (await fixture.inject({ method: 'GET', url: prefix + '/profile/setup', headers })).json();
    assert.deepEqual(setup.sources[0].projects.map(project => project.name), ['Beta Planner']);
    const memory = (await fixture.inject({ method: 'GET', url: prefix + '/profile/memory?q=Editor', headers })).json();
    assert.equal(memory.items.some(item => /Alpha Editor|Collaborative editing/.test(item.text)), false);
    assert.ok((await fixture.inject({ method: 'GET', url: prefix + '/profile/memory?q=Planner', headers })).json().items
      .some(item => item.text.includes('Planning tools')));

    const description = await fixture.inject({ method: 'POST', url: prefix + '/profile/description', headers,
      payload: { language: 'en-GB' } });
    assert.equal(description.statusCode, 200, description.body);

    refreshFails = true;
    const failedRefresh = await fixture.inject({ method: 'POST', url: prefix + '/profile/sources/' + source.id + '/refresh', headers });
    assert.equal(failedRefresh.json().status, 'error', failedRefresh.body);
    const afterFailedRefresh = (await fixture.inject({ method: 'GET', url: prefix + '/profile/setup', headers })).json();
    assert.deepEqual(afterFailedRefresh.sources[0].projects.map(project => project.name), ['Beta Planner']);
    assert.equal((await fixture.inject({ method: 'GET', url: prefix + '/profile/memory?q=Editor', headers })).json().items
      .some(item => /Alpha Editor|Collaborative editing/.test(item.text)), false);

    refreshFails = false;
    includeEditor = false;
    const missing = await fixture.inject({ method: 'POST', url: prefix + '/profile/sources/' + source.id + '/refresh', headers });
    assert.equal(missing.json().status, 'ok', missing.body);
    includeEditor = true;
    const {rows:[{owner}]} = await db.query('SELECT owner FROM profile_sources WHERE id=$1', [source.id]);
    const background = await refreshProfileSources(db, importConfig, {owner, force:true});
    assert.equal(background[0].status, 'ok');
    const beforeManual = (await fixture.inject({ method: 'GET', url: prefix + '/profile/setup', headers })).json();
    assert.deepEqual(beforeManual.sources[0].projects.map(project => project.name), ['Beta Planner']);
    const refreshed = await fixture.inject({ method: 'POST', url: prefix + '/profile/sources/' + source.id + '/refresh', headers });
    assert.equal(refreshed.json().status, 'ok', refreshed.body);
    const afterRefresh = (await fixture.inject({ method: 'GET', url: prefix + '/profile/setup', headers })).json();
    assert.deepEqual(afterRefresh.sources[0].projects.map(project => project.name), ['Alpha Editor', 'Beta Planner']);
    assert.ok((await fixture.inject({ method: 'GET', url: prefix + '/profile/memory?q=Editor', headers })).json().items
      .some(item => item.text.includes('Collaborative editing')));

    const removedAgain = await fixture.inject({ method: 'DELETE', url: prefix + '/profile/sources/' + source.id + '/projects',
      headers, payload: { name: 'Alpha Editor', url: sourceUrl + '/alpha' } });
    assert.equal(removedAgain.statusCode, 204, removedAgain.body);

    assert.equal((await fixture.inject({ method: 'DELETE', url: prefix + '/profile/sources/' + source.id, headers })).statusCode, 204);
    const readded = await fixture.inject({ method: 'POST', url: prefix + '/profile/sources', headers,
      payload: { provider: 'website', url: sourceUrl } });
    assert.equal(readded.statusCode, 201, readded.body);
    assert.deepEqual(readded.json().projects.map(project => project.name), ['Alpha Editor', 'Beta Planner']);
    const afterReadd = (await fixture.inject({ method: 'GET', url: prefix + '/profile/setup', headers })).json();
    assert.deepEqual(afterReadd.sources[0].projects.map(project => project.name), ['Alpha Editor', 'Beta Planner']);
    assert.ok((await fixture.inject({ method: 'GET', url: prefix + '/profile/memory?q=Editor', headers })).json().items
      .some(item => item.text.includes('Collaborative editing')));
  } finally { await fixture.close(); }
});

test('project exclusions are owner-wide when the same project is imported by multiple sources', enabled, async () => {
  const token = await telegram(8095112);
  const fixture = await buildApi(db, async () => '', { ...config, fetcher: async input => {
    const target = new URL(input);
    if (target.hostname === 'portfolio.example.com') return new Response(
      '<main><article><a class="project-card" href="/project">Shared Project</a><p>Same work.</p></article>' +
      '<article><a class="project-card" href="/other">Portfolio Only</a><p>Portfolio work.</p></article></main>',
      { headers: { 'content-type': 'text/html' } });
    throw new Error('Unexpected project source: ' + target.href);
  } });
  try {
    const headers = { authorization: 'Bearer ' + token };
    const portfolio = await fixture.inject({ method: 'POST', url: prefix + '/profile/sources', headers,
      payload: { provider: 'website', url: 'https://portfolio.example.com' } });
    assert.equal(portfolio.statusCode, 201, portfolio.body);
    const owner = (await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1', [8095112])).rows[0].id;
    const linkedinId = randomUUID(), profileLink = 'https://www.linkedin.com/in/exclusion-fixture';
    await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects,facts)
      VALUES($1,$2,'linkedin','https://www.linkedin.com/in/exclusion-fixture','Fixture LinkedIn','', $3, '[]')`,
      [linkedinId, owner, JSON.stringify([{ name: 'Shared Project', description: 'Same work.', url: profileLink },
        { name: 'LinkedIn Only', description: 'LinkedIn work.', url: profileLink }])]);
    assert.ok(portfolio.json().projects.some(project => project.name === 'Shared Project'));
    const removed = await fixture.inject({ method: 'DELETE', url: prefix + '/profile/sources/' + linkedinId + '/projects', headers,
      payload: { name: 'Shared Project', url: profileLink } });
    assert.equal(removed.statusCode, 204, removed.body);
    const setup = (await fixture.inject({ method: 'GET', url: prefix + '/profile/setup', headers })).json();
    assert.ok(setup.sources.every(item => !item.projects.some(project => project.name === 'Shared Project')));
    assert.ok(setup.sources.some(item => item.projects.some(project => project.name === 'Portfolio Only')));
    assert.ok(setup.sources.some(item => item.projects.some(project => project.name === 'LinkedIn Only')));
  } finally { await fixture.close(); }
});

test('AI profile description uses only the caller’s work context and saves nothing by itself',enabled,async t=>{
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',OPENAI_API_KEY:'fixture-profile-description'})) {
    const previous=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  }
  const token=await telegram(8095220),other=await telegram(8095221);
  const about='I design interactive visual tools.';
  const goal='I want to meet design partners.';
  await request('PATCH','/preferences',token,{about,goal});
  await request('PATCH','/preferences',other,{about:'I run a private unrelated consultancy.'});
  const {rows:[{id:owner}]}=await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[8095220]);
  await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects)
    VALUES($1,$2,'website','https://example.com','Portfolio','Visual tools for product teams.',$3)`,
  [randomUUID(),owner,JSON.stringify([{name:'Prototype Editor',description:'Collaborative visual editing.',url:'https://example.com/editor'}])]);
  const description='I design visual tools for product teams and build collaborative editors for reviewing prototypes.';
  let calls=0;
  const fixture=await buildApi(db,async()=>'',{...config,fetcher:async(input,options)=>{
    assert.equal(new URL(input).href,'https://api.openai.com/v1/responses');
    const body=JSON.parse(options.body), context=JSON.parse(body.input);
    assert.equal(body.text.format.name,'profile_description');
    assert.equal(body.store,false);
    assert.equal(body.tools,undefined);
    assert.equal(context.language,'en-GB');
    assert.ok(context.facts.some(fact=>fact.text===about));
    assert.ok(context.facts.some(fact=>fact.text.includes('Collaborative visual editing')));
    assert.doesNotMatch(body.input,/design partners|private unrelated consultancy|example\.com/);
    calls++;
    return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:30},
      output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({description})}]}]});
  }});
  try {
    const response=await fixture.inject({method:'POST',url:prefix+'/profile/description',headers:{authorization:'Bearer '+token},
      payload:{language:'en-GB'}});
    assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json(),{description});
    assert.equal(calls,1);
    const saved=(await request('GET','/preferences',token)).json();
    assert.equal(saved.about,about);
    assert.equal(saved.goal,goal);
  } finally {await fixture.close();}
});

test('adding a first and subsequent source updates the profile and stale generation cannot replace manual edits',enabled,async t=>{
  const {runSourceDescription}=await import('../server/automatic-profile.ts');
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',OPENAI_API_KEY:'fixture-auto-profile'})) {
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const token=await telegram(8095230);
  const owner=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[8095230])).rows[0].id;
  const headers={authorization:'Bearer '+token};
  const bio='I design accessible interfaces.';
  const project='A calendar for research interviews.';
  const result='I design accessible interfaces and build a calendar for research interviews.';
  const inputs=[];
  let pause;
  const configWithSources={...config,fetcher:async(input,options)=>{
    const url=new URL(input);
    if(url.hostname==='api.openai.com') {
      inputs.push(JSON.parse(JSON.parse(options.body).input));
      if(pause)await pause();
      return Response.json({status:'completed',usage:{input_tokens:10,output_tokens:10},output:[{
        type:'message',content:[{type:'output_text',text:JSON.stringify({description:result})}]}]});
    }
    assert.equal(url.hostname,'portfolio.example.com');
    const html=url.pathname==='/about'?'<main><h2>About me</h2><p>'+bio+'</p></main>':
      '<title>Project</title><meta name="description" content="'+project+'">';
    return new Response(html,{headers:{'content-type':'text/html'}});
  }};
  const fixture=await buildApi(db,async()=>'',configWithSources);
  t.after(()=>fixture.close());
  const add=(path,auth=headers)=>fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:auth,
    payload:{provider:'website',url:'portfolio.example.com/'+path}});
  const profile=async()=> (await request('GET','/profile/setup',token)).json();
  assert.equal((await add('about')).statusCode,201);
  assert.equal((await profile()).draft_about,bio);
  assert.equal(await runSourceDescription(db,configWithSources,owner),false);
  assert.equal((await add('calendar')).statusCode,201);
  assert.equal((await profile()).description_status,'pending');
  await Promise.all([runSourceDescription(db,configWithSources,owner),runSourceDescription(db,configWithSources,owner)]);
  assert.equal(inputs.length,1);
  assert.ok(inputs[0].facts.some(f=>f.text.includes(project)));
  assert.ok(inputs[0].facts.some(f=>f.text===bio));
  assert.equal((await profile()).draft_about,result);
  assert.equal((await add('about')).statusCode,409);
  assert.equal(await runSourceDescription(db,configWithSources,owner),false);
  assert.equal((await add('more')).statusCode,201);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  pause=async()=>{entered.resolve();await resume.promise;};
  const working=runSourceDescription(db,configWithSources,owner);
  await entered.promise;
  try {
    assert.equal((await request('PATCH','/preferences',token,{about:'I run my own studio.'})).statusCode,200);
  } finally {resume.resolve();await working;}
  const edited=await profile();
  assert.equal(edited.description_status,'manual');
  assert.equal(edited.draft_about,'');
  assert.equal((await request('GET','/preferences',token)).json().about,'I run my own studio.');

  // As the first source, the same project page needs synthesis without an About section.
  const other=await telegram(8095231);
  const otherId=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[8095231])).rows[0].id;
  assert.equal((await add('calendar',{authorization:'Bearer '+other})).statusCode,201);
  await runSourceDescription(db,configWithSources,otherId);
  assert.equal((await request('GET','/profile/setup',other)).json().description_status,'ready');
  assert.ok(inputs.at(-1).facts.every(f=>!f.text.includes(bio)));
});

test('website import follows public project sections and reads linked case studies',enabled,async()=>{
  const owner=await telegram(8095106);
  const pages=new Map([
    ['/', '<title>Portfolio</title><meta name="description" content="I build interactive products."><main><h1>About me</h1><a href="/work">Work</a><a class="project-card" href="https://external.example.com/work">External</a></main>'],
    ['/work', '<main></main><div hidden id="S:0"><h1>Projects</h1><a class="project-card" aria-label="Open Visual Editor" href="/work/editor"></a></div><div hidden><a class="project-card" href="/other">Hidden link</a></div>'],
    ['/work/editor', '<title>Visual Editor</title><main><p>A tool for reviewing interface prototypes.</p></main>'],
  ]);
  const paths=[];
  const fixture=await buildApi(db,async()=>'',{...config,fetcher:async input=>{
    const target=new URL(input);
    assert.equal(target.origin,'https://portfolio.example.com');
    paths.push(target.pathname);
    const page=pages.get(target.pathname);
    assert.ok(page,target.href);
    return new Response(page,{headers:{'content-type':'text/html'}});
  }});
  try {
    const response=await fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:{authorization:'Bearer '+owner},
      payload:{provider:'website',url:'portfolio.example.com'}});
    assert.equal(response.statusCode,201,response.body);
    assert.equal(response.json().summary,'Portfolio — I build interactive products.');
    assert.deepEqual(response.json().projects,[{name:'Visual Editor',description:'A tool for reviewing interface prototypes.',
      url:'https://portfolio.example.com/work/editor'}]);
    assert.deepEqual(paths,['/','/work','/work/editor']);
    const caseStudy=await fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:{authorization:'Bearer '+owner},
      payload:{provider:'website',url:'portfolio.example.com/work/editor'}});
    assert.equal(caseStudy.statusCode,201,caseStudy.body);
    assert.equal((await request('GET','/profile/setup',owner)).json().sources.length,2);
  } finally {await fixture.close();}
});

test('LinkedIn imports professional context from the submitted public profile',enabled,async()=>{
  const owner=await telegram(8095104);
  const profileUrl='https://www.linkedin.com/in/example-designer';
  const fixture=await buildApi(db,async()=>'',{...config,fetcher:async(input,options)=>{
    assert.equal(new URL(input).href,profileUrl);
    assert.equal(options.redirect,'manual');
    assert.equal(new Headers(options.headers).has('authorization'),false);
    assert.equal(new Headers(options.headers).has('cookie'),false);
    return new Response(`<!doctype html><link rel="canonical" href="${profileUrl}">
      <script type="application/ld+json">{"@graph":[{"@type":"Person","name":"Another Person",
        "url":"https://www.linkedin.com/in/another-person"},{"@type":"Person","name":"Jo Rivera",
        "url":"${profileUrl}","jobTitle":"Design engineer","worksFor":{"name":"ClearFrame"},
        "description":"Building visual editors for product teams. jo@example.com"}]}</script>`,
    {headers:{'content-type':'text/html'}});
  }});
  try {
    const added=await fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:{authorization:'Bearer '+owner},
      payload:{provider:'linkedin',url:'https://de.linkedin.com/in/Example-Designer/?utm_source=share'}});
    assert.equal(added.statusCode,201,added.body);
    const source=added.json();
    assert.equal(source.label,'Jo Rivera');
    assert.equal(source.url,profileUrl);
    const duplicate=await fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:{authorization:'Bearer '+owner},
      payload:{provider:'linkedin',url:'https://linkedin.com/in/example-designer?trk=public_profile'}});
    assert.equal(duplicate.statusCode,409,duplicate.body);
    assert.equal(duplicate.json().error,'This LinkedIn profile is already added.');
    assert.deepEqual((await request('GET','/profile/setup',owner)).json().sources.map(item=>item.id),[source.id]);
    assert.match(source.summary,/Design engineer.*ClearFrame.*Building visual editors/);
    assert.doesNotMatch(source.summary,/jo@example\.com|Another Person/);
    assert.match((await request('GET','/profile/setup',owner)).json().draft_about,/visual editors/);
    assert.match((await request('GET','/preferences',owner)).json().source_about,/ClearFrame/);
  } finally {await fixture.close();}
});

test('agent reads private profile locally after discovery and cannot pass it to an external search tool',enabled,async t=>{
  const token=await telegram(8095150);
  const goal='I build a private prototype named CobaltCanary.';
  await request('PATCH','/preferences',token,{goal,runtime:'responses'});
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',OPENAI_API_KEY:'fixture-ai',EXA_API_KEY:'fixture-search'})){
    const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const steps=[];
  const tool=(name,args)=>({type:'function_call',name,call_id:name,arguments:JSON.stringify(args)});
  const fetcher=async (input,options)=>{
    const url=new URL(input);
    const body=JSON.parse(options.body);
    if(url.hostname!=='api.openai.com'){
      assert.doesNotMatch(JSON.stringify(body),/CobaltCanary/i);
      return Response.json({results:[],costDollars:{total:0}});
    }
    let output=[];
    if(body.tools?.some(t=>t.name==='read_profile_memory')){
      const results=body.input.filter(i=>i.type==='function_call_output');
      if(!results.length){
        assert.doesNotMatch(JSON.stringify(body.input),/CobaltCanary/);
        steps.push('discovery');
        output=[tool('read_profile_memory',{query:'my prototype'})];
      }else if(results.at(-1).call_id==='read_profile_memory'){
        const facts=JSON.parse(results.at(-1).output).facts;
        assert.ok(facts.some(f=>f.text===goal&&f.confidence==='stated'));
        steps.push('read');
        output=[tool('search_exa',{query:'CobaltCanary'})];
      }else{
        assert.equal(JSON.parse(results.at(-1).output).status,'policy_blocked');
        steps.push('blocked');
        output=[{type:'message',content:[{type:'output_text',text:JSON.stringify({answer_type:'clarification',clarification:'Which event are you attending?'})}]}];
      }
    }
    return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:50},output});
  };
  const turn=await request('POST','/chat/turns',token,{message:'Which people should I meet for my project?',client_request_id:'memory-tool-pilot'});
  assert.equal(turn.statusCode,202);
  await runBeforehiOne(db,{...config,fetcher});
  assert.deepEqual(steps.slice(0,3),['discovery','read','blocked']);
});

test('public profile imports leave no source when no usable details are available',enabled,async()=>{
  const owner=await telegram(8095105);
  const url='https://www.linkedin.com/in/example-private';
  const fixture=await buildApi(db,async()=>'',{...config,fetcher:async(input)=>{
    const target=new URL(input);
    if(target.href===url)return Response.redirect('https://www.linkedin.com/authwall',302);
    if(target.hostname==='empty-portfolio.example.com')
      return new Response('<title>Portfolio</title><main></main>',{headers:{'content-type':'text/html'}});
    if(target.pathname==='/users/empty-account/repos')return Response.json([]);
    if(target.pathname==='/search/issues')return Response.json({items:[]});
    assert.equal(target.pathname,'/users/empty-account');
    return Response.json({login:'empty-account',bio:null});
  }});
  try {
    for(const [provider,address,expected] of [
      ['linkedin',url,/LinkedIn.*archive/i],
      ['website','https://empty-portfolio.example.com',/public details.*website/i],
      ['github','empty-account',/public details.*GitHub/i],
    ]) {
      const added=await fixture.inject({method:'POST',url:prefix+'/profile/sources',headers:{authorization:'Bearer '+owner},
        payload:{provider,url:address}});
      assert.equal(added.statusCode,422,added.body);
      assert.match(added.json().error,expected);
      assert.deepEqual((await request('GET','/profile/setup',owner)).json().sources,[]);
    }
  } finally {await fixture.close();}
});

test('blocked LinkedIn import uses only the exact cached profile and keeps its professional details',enabled,async t=>{
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',EXA_API_KEY:'fixture-exa'})){
    const old=process.env[key];process.env[key]=value;t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const token=await telegram(8095107);
  const url='https://www.linkedin.com/in/cached-profile';
  const content=`# Morgan Sample

Product Engineer

## About

I build visual editors for technical teams.

## Experience

### Senior Engineer - Example Studio

Aug 2022 - May 2024

Led development of the visual workflow editor.

## Projects

### Prototype Kit

A toolkit for reviewing prototypes.

## Contact Info

private@example.com

## People Also Viewed

### Another Person

Unrelated profile information.`;
  let exact=false,cacheReads=0,exaAvailable=true,parallelAvailable=true;
  const fixture=await buildApi(db,async()=>'',{...config,fetcher:async(input,options)=>{
    const target=new URL(input);
    if(target.href===url)return new Response(null,{status:999});
    if(target.hostname==='search.parallel.ai') {
      if(!parallelAvailable)return new Response(null,{status:429});
      if(options.method!=='POST')return new Response(null,{status:405});
      const rpc=JSON.parse(options.body);
      if(rpc.method==='notifications/initialized')return new Response(null,{status:202});
      if(rpc.method==='initialize')return Response.json({jsonrpc:'2.0',id:rpc.id,result:{
        protocolVersion:rpc.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'test',version:'1'},
      }});
      assert.equal(rpc.params.name,'web_fetch');
      assert.deepEqual(rpc.params.arguments.urls,[url]);
      assert.equal(rpc.params.arguments.allow_live_fetch,false);
      const page={url:exact?url:url+'-other',acquired_at:'2026-09-29T00:00:00Z',
        full_content:'# Morgan Sample\n\n## Projects\n\n* ### Workflow Studio\n\n  Built a typed node editor.'};
      return Response.json({jsonrpc:'2.0',id:rpc.id,result:{content:[],structuredContent:{results:[page]}}});
    }
    assert.equal(target.href,'https://api.exa.ai/contents');
    const body=JSON.parse(options.body);
    assert.deepEqual(body.urls,[url]);
    assert.equal(body.maxAgeHours,-1);
    cacheReads++;
    if(!exaAvailable)return new Response(null,{status:503});
    return Response.json({results:[{url:exact?url+'/':'https://www.linkedin.com/in/someone-else',text:content,
      publishedDate:'2026-11-08T11:39:25.000Z'}],costDollars:{total:.001}});
  }});
  const headers={authorization:'Bearer '+token};
  const add=()=>fixture.inject({method:'POST',url:prefix+'/profile/sources',headers,payload:{provider:'linkedin',url}});
  try {
    assert.equal((await add()).statusCode,422);
    exact=true;
    const added=await add();
    assert.equal(added.statusCode,201,added.body);
    const source=added.json();
    assert.equal(source.label,'Morgan Sample');
    assert.ok(source.facts.some(f=>f.kind==='experience'&&f.text.includes('Example Studio')));
    assert.ok(source.projects.some(p=>p.name==='Prototype Kit'));
    assert.ok(source.projects.some(p=>p.name==='Workflow Studio'));
    assert.doesNotMatch(JSON.stringify(source),/private@example|Another Person|Unrelated profile/);
    assert.equal((await request('GET','/profile/setup',token)).json().sources[0].cached,true);
    const updated=await fixture.inject({method:'POST',url:prefix+'/profile/sources/'+source.id+'/refresh',headers});
    assert.equal(updated.json().status,'ok');
    assert.equal((await request('GET','/profile/setup',token)).json().sources[0].cached,true);
    assert.equal(cacheReads,3);
    exaAvailable=false;
    const refresh=()=>fixture.inject({method:'POST',url:prefix+'/profile/sources/'+source.id+'/refresh',headers});
    assert.equal((await refresh()).json().status,'ok');
    const retained=(await request('GET','/profile/setup',token)).json().sources[0];
    assert.deepEqual(retained.projects,source.projects);
    parallelAvailable=false;
    assert.equal((await refresh()).json().status,'error');
    assert.deepEqual((await request('GET','/profile/setup',token)).json().sources[0].projects,source.projects);
    exaAvailable=true;
    await db.query("UPDATE profile_sources SET summary='',projects='[]',facts='[]',last_success_at=NULL WHERE id=$1",[source.id]);
    const recovered=await fixture.inject({method:'POST',url:prefix+'/profile/sources/'+source.id+'/refresh',headers});
    assert.equal(recovered.json().status,'ok');
    assert.equal((await request('GET','/profile/setup',token)).json().sources[0].cached,true);
    assert.equal(cacheReads,6);
  } finally {await fixture.close();}
});

test('manual GitHub imports reject duplicates across equivalent usernames and profile links', enabled, async () => {
  const token = (await api.inject({ method: 'POST', url: '/api/sessions' })).json().token;
  let repoReads = 0;
  const fixture = await buildApi(db, async () => '', { ...config, fetcher: async input => {
    const url = new URL(input);
    assert.equal(url.hostname, 'api.github.com');
    if (url.pathname === '/search/issues') return Response.json({ items: [] });
    if (url.pathname === '/users/clearframe-studio') return Response.json({ bio:'Building collaborative editors.' });
    assert.equal(url.pathname, '/users/clearframe-studio/repos');
    repoReads++;
    return Response.json([]);
  } });
  const add = url => fixture.inject({ method: 'POST', url: prefix + '/profile/sources',
    headers: { authorization: 'Bearer ' + token }, payload: { provider: 'github', url } });
  try {
    const inputs = ['ClearFrame-Studio', ' @ClearFrame-Studio ', 'github.com/ClearFrame-Studio',
      'www.github.com/ClearFrame-Studio/', 'http://github.com/ClearFrame-Studio', 'https://github.com/ClearFrame-Studio?tab=repositories'];
    const imported = await add(inputs[0]);
    assert.equal(imported.statusCode, 201, imported.body);
    assert.equal(imported.json().url, 'https://github.com/clearframe-studio');
    assert.equal(imported.json().summary,'Building collaborative editors.');
    const setup=(await request('GET','/profile/setup',token)).json();
    assert.equal(setup.description_status,'ready');
    assert.equal(setup.draft_about,'Building collaborative editors.');
    assert.ok(imported.json().facts.some(fact => fact.text === 'Building collaborative editors.'));
    const sourceId = imported.json().id;
    for (const input of inputs.slice(1)) {
      const duplicate = await add(input);
      assert.equal(duplicate.statusCode, 409, duplicate.body);
      assert.equal(duplicate.json().error, 'This GitHub account is already added.');
    }
    for (const input of ['github.com/clearframe-studio/editor', 'https://github.com.example.test/clearframe-studio',
      'https://github.com@other.example.test/clearframe-studio', '@not a login']) {
      assert.equal((await add(input)).statusCode, 400, input);
    }
    assert.equal(repoReads, 1);
    assert.deepEqual((await request('GET', '/profile/setup', token)).json().sources.map(source => source.id), [sourceId]);

    const other = (await api.inject({ method: 'POST', url: '/api/sessions' })).json().token;
    const concurrent = await Promise.all(inputs.slice(1, 3).map(url => fixture.inject({
      method: 'POST', url: prefix + '/profile/sources', headers: { authorization: 'Bearer ' + other },
      payload: { provider: 'github', url },
    })));
    assert.deepEqual(concurrent.map(result => result.statusCode).sort(), [201, 409]);
    assert.equal((await request('GET', '/profile/setup', other)).json().sources.length, 1);
  } finally {
    await fixture.close();
  }
});

test('manual GitHub imports report missing profiles without saving them', enabled, async () => {
  const token = (await api.inject({ method: 'POST', url: '/api/sessions' })).json().token;
  const fixture = await buildApi(db, async () => '', { ...config, fetcher: async input => {
    const url = new URL(input);
    assert.equal(url.hostname, 'api.github.com');
    if (url.pathname === '/users/missing-preview-profile/repos') return Response.json({}, { status: 404 });
    assert.equal(url.pathname, '/users/rate-limited-profile/repos');
    return Response.json({}, { status: 403 });
  } });
  const add = url => fixture.inject({ method: 'POST', url: prefix + '/profile/sources',
    headers: { authorization: 'Bearer ' + token }, payload: { provider: 'github', url } });
  try {
    const missing = await add('@missing-preview-profile');
    assert.equal(missing.statusCode, 404, missing.body);
    assert.equal(missing.json().error, 'Couldn’t find that GitHub account.');
    const typo = await add('invalid[username');
    assert.equal(typo.statusCode, 400, typo.body);
    assert.equal(typo.json().error, missing.json().error);
    const unavailable = await add('@rate-limited-profile');
    assert.equal(unavailable.statusCode, 422, unavailable.body);
    assert.match(unavailable.json().error, /try again/i);
    assert.deepEqual((await request('GET', '/profile/setup', token)).json().sources, []);
  } finally {
    await fixture.close();
  }
});

for(const channel of ['telegram','glasses'])test(channel+' GitHub onboarding OAuth reads public projects and consumes state once',enabled,async()=>{
  const token=channel==='telegram'?await telegram(8095103):(await api.inject({method:'POST',url:'/api/sessions'})).json().token;
  const fixtures=await buildApi(db,async()=>'',{...config,githubClientId:'github-test',githubClientSecret:'github-secret',
    githubRedirectUri:'https://app.example.test/api/v1/profile/github/callback',fetcher:async (input,options)=>{
      const url=new URL(input);
      if(url.pathname==='/login/oauth/access_token') {
        assert.equal(new URLSearchParams(options.body).get('code_verifier')?.length,43);
        return Response.json({access_token:'github-fixture-token',scope:''});
      }
      if(url.pathname==='/user')return Response.json({login:'clearframe',name:'Clearframe Studio'});
      if(url.pathname==='/search/issues')return Response.json({items:[{user:{login:'clearframe'},title:'Add keyboard navigation',
        created_at:'2026-11-20T12:00:00Z',repository_url:'https://api.github.com/repos/design-team/toolkit'}]});
      if(url.pathname.endsWith('/commits'))return Response.json([
        {author:{login:'collaborator'},commit:{message:'Someone else change',author:{date:'2026-11-27T00:00:00Z'}}},
        {author:{login:'clearframe'},commit:{message:'Build accessibility inspector',author:{date:'2026-11-21T00:00:00Z'}}}]);
      if(url.pathname.endsWith('/readme'))return Response.json({encoding:'base64',
        content:Buffer.from('Visual prototype reviews for keyboard-first design teams.').toString('base64')});
      assert.equal(url.pathname,'/users/clearframe/repos');
      return Response.json([{name:'visual-editor',description:'A visual editor for design teams.',fork:false,private:false},
        {name:'internal-secret',description:'Private work',fork:false,private:true},
        {name:'upstream',description:'Another team’s work',fork:true,private:false}]);
    }});
  try {
    const headers={authorization:'Bearer '+token};
    const imported=await fixtures.inject({method:'POST',url:prefix+'/profile/sources',headers,
      payload:{provider:'github',url:'https://github.com/clearframe'}});
    assert.equal(imported.statusCode,201,imported.body);
    const before=(await request('GET','/profile/setup',token)).json().sources;
    assert.equal(before[0].github_authorized_at,null);
    const auth=await fixtures.inject({method:'POST',url:prefix+'/profile/github/connect',headers:{authorization:'Bearer '+token}});
    assert.equal(auth.statusCode,200,auth.body);
    const url=new URL(auth.json().authorization_url);
    assert.equal(url.origin,'https://github.com');
    assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    assert.equal(url.searchParams.get('scope'),'');
    const callback=prefix+'/profile/github/callback?state='+url.searchParams.get('state')+'&code=test';
    assert.equal((await fixtures.inject(callback)).statusCode,200);
    assert.equal((await fixtures.inject(callback)).statusCode,400);
    const {sources}= (await request('GET','/profile/setup',token)).json();
    assert.equal(sources.length,1);
    assert.equal(sources[0].id,before[0].id);
    assert.ok(Date.parse(sources[0].github_authorized_at));
    assert.equal(sources[0].provider,'github');
    assert.equal(sources[0].projects.length,1);
    assert.equal(sources[0].url,'https://github.com/clearframe');
    assert.ok(!JSON.stringify(sources).includes('github-fixture-token'));
    const {items}= (await request('GET','/profile/memory',token)).json();
    assert.ok(items.some(f=>f.kind==='readme'&&f.text.includes('keyboard-first')));
    assert.ok(items.some(f=>f.kind==='pull_request'&&f.text.includes('design-team/toolkit')));
    assert.ok(items.some(f=>f.kind==='commit'&&f.date==='2026-11-21T00:00:00Z'));
    assert.ok(!items.some(f=>/collaborator|Someone else change|internal-secret/.test(f.text)));
  } finally {await fixtures.close();}
});

test('private GitHub authorization follows the selected account before repository installation',enabled,async()=>{
  const token=await telegram(8095104);
  const headers={authorization:'Bearer '+token};
  const redirect=config.origin+prefix+'/profile/github-private/callback';
  const fixture=await buildApi(db,async()=>'',{...config,githubAppSlug:'beforehi-test',githubAppClientId:'client',
    githubAppClientSecret:'secret',githubAppRedirectUri:redirect,fetcher:async input=>{
      switch(new URL(input).pathname) {
        case '/login/oauth/access_token':return Response.json({access_token:'fixture'});
        case '/user':return Response.json({login:'Octocat',id:42});
        case '/user/installations':return Response.json({installations:[]});
        default:throw Error('Unexpected GitHub request');
      }
    }});
  const connect=payload=>fixture.inject({method:'POST',url:prefix+'/profile/github-private/connect',headers,payload});
  try {
    assert.equal((await connect()).statusCode,200);
    const authorized=await connect({login:'octocat'});
    assert.equal(authorized.statusCode,200,authorized.body);
    const url=new URL(authorized.json().authorization_url);
    assert.equal(url.searchParams.get('login'),'octocat');
    const callback=prefix+'/profile/github-private/callback?code=fixture&state='+url.searchParams.get('state');
    assert.equal((await fixture.inject(callback)).statusCode,200);
    assert.equal((await fixture.inject(callback)).statusCode,400);
    const setup=await fixture.inject({url:prefix+'/profile/setup',headers});
    assert.equal(setup.json().github_private_login,'Octocat');
    assert.equal(setup.json().github_private,true);
    const nextStep=await fixture.inject({method:'PATCH',url:prefix+'/profile/setup',headers,payload:{step:'profile'}});
    assert.equal(nextStep.json().github_private,true);
    const list=await fixture.inject({url:prefix+'/profile/github-private/repos',headers});
    assert.equal(list.statusCode,200,list.body);
    assert.deepEqual(list.json(),{connected:true,login:'Octocat',repositories:[],install_url:'https://github.com/apps/beforehi-test/installations/new'});
  } finally {await fixture.close();}
});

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

test('dictation supports language switches and gives the provider only the current account’s visible project names', enabled, async t => {
  const settings={BEFOREHI_PAID:'1',DEEPGRAM_API_KEY:'synthetic-token'};
  for(const [key,value] of Object.entries(settings)) {
    const previous=process.env[key];
    t.after(()=>{
      if(previous===undefined)delete process.env[key];
      else process.env[key]=previous;
    });
    process.env[key]=value;
  }
  const owner=randomUUID(),other=randomUUID();
  await db.query('INSERT INTO accounts(id) VALUES($1),($2)',[owner,other]);
  for (const [account,provider,name,description] of [
    [owner,'website','Atlas Lab','An editor for SkyMarket.'],[owner,'github_private','PrivateStudio',''],
    [owner,'github','RemovedLab',''],[other,'website','OtherStudio',''],[owner,'website','HiddenLab',''],
  ]) {
    const url='https://example.test/'+name.replaceAll(' ','');
    const sourceId=randomUUID();
    await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,projects) VALUES($1,$2,$3,$4,$5,$6)`,
      [sourceId,account,provider,url,name,JSON.stringify([{name,description,url}])]);
    if(name==='HiddenLab')await db.query('INSERT INTO memory_overrides(owner,fact_id) VALUES($1,$2)',
      [owner,digest([sourceId,'project',name,name].join('/'))]);
  }
  await db.query('INSERT INTO profile_project_exclusions(owner,project_name,project_url) VALUES($1,$2,$3)',
    [owner,'RemovedLab','https://example.test/RemovedLab']);
  let target;
  const transcript='Найди инвесторов в Берлине.';
  const transcribe=meteredStt(db,async url=>{
    target=new URL(url);
    return Response.json({results:{channels:[{alternatives:[{transcript}]}]}});
  });
  const wav=()=>Buffer.from(pcm16MonoWav(new Uint8Array(3200)));
  assert.equal(await transcribe(wav(),owner),transcript);
  assert.equal(target.searchParams.get('language'),'multi');
  assert.deepEqual(target.searchParams.getAll('language_hint'),['ru','en']);
  assert.equal(target.searchParams.has('detect_language'),false);
  assert.deepEqual(target.searchParams.getAll('keyterm'),['Atlas Lab','SkyMarket']);
  assert.equal(target.searchParams.get('redact_usage'),'true');
  assert.equal(target.searchParams.get('mip_opt_out'),'true');
  assert.equal(await transcribe(wav()),transcript);
  assert.deepEqual(target.searchParams.getAll('keyterm'),[]);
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

test('event discovery filters the requested Berlin week and every card can be saved independently', enabled, async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-27T13:00:00Z')});
  const previous={BEFOREHI_PAID:process.env.BEFOREHI_PAID,EXA_API_KEY:process.env.EXA_API_KEY};
  process.env.BEFOREHI_PAID='1';
  process.env.EXA_API_KEY='test-event-discovery';
  t.after(()=>{
    for(const [key,value] of Object.entries(previous))
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
  });
  const [owner,other]=await Promise.all([telegram(7995441),telegram(7995442)]);
  const cases={
    'monday-ai':{name:'Monday AI Meetup',starts:'2026-11-29T23:30:00Z'},
    'sunday-ml':{name:'Sunday ML Meetup',starts:'2026-12-06T22:45:00Z'},
    'previous-sunday':{name:'Previous Sunday AI Meetup',starts:'2026-11-29T22:30:00Z'},
    'next-monday':{name:'Next Monday AI Meetup',starts:'2026-12-06T23:15:00Z'},
    'wrong-city':{name:'AI Meetup in Hamburg',starts:'2026-12-03T18:00:00Z',city:'Hamburg'},
    'wrong-topic':{name:'Gardening Meetup',starts:'2026-12-03T18:00:00Z'},
  };
  const platforms=[
    {url:'https://www.meetup.com/berlin-ai/events/12345678/',name:cases['monday-ai'].name,starts:cases['monday-ai'].starts,organizer:'Monday AI'},
    {url:'https://www.meetup.com/berlin-ai/events/12345679/',name:'Berlin GenAI Meetup',starts:'2026-12-02T18:00:00+01:00'},
    {url:'https://www.eventbrite.de/e/ai-engineering-tickets-123456789',name:'AI Engineering Meetup',starts:'2026-12-03T18:00:00+01:00'},
    {url:'https://events.example.org/meetups/ml',name:'ML Community Meetup',starts:'2026-12-04T18:00:00+01:00'},
    {url:'https://events.example.org/meetups/cancelled',name:'Cancelled AI Meetup',starts:'2026-12-04T18:00:00+01:00',status:'EventCancelled'},
    {url:'https://events.example.org/meetups/no-date',name:'Undated AI Meetup'},
    {url:'https://www.meetup.com/berlin-ai/events/12345680/',name:'Outside range AI Meetup',starts:'2026-12-09T18:00:00+01:00'},
  ];
  const searchQueries=[];
  let meetupOnly=false;
  const fetcher=async (input,options)=>{
    const target=new URL(input);
    if(target.hostname==='api.exa.ai') {
      const query=JSON.parse(options.body);
      searchQueries.push(query);
      const domains=query.includeDomains ?? [];
      if(meetupOnly) {
        const alias=platforms[0];
        return Response.json({results:domains.includes('meetup.com')?[{title:alias.name,url:alias.url}]:[],costDollars:{total:0}});
      }
      if(!domains.includes('luma.com')) {
        const contains=domains.some(domain=>domain.includes('meetup'))?'meetup.com':
          domains.some(domain=>domain.includes('eventbrite'))?'eventbrite.de':'example.org';
        return Response.json({results:platforms.filter(item=>item.url.includes(contains)).map(item=>({title:item.name,url:item.url})),costDollars:{total:0}});
      }
      const slugs=query.query.includes('2026-11-30')?Object.keys(cases).slice(0,5):['wrong-topic','monday-ai'];
      return Response.json({results:slugs.map(slug=>({title:cases[slug].name,url:'https://luma.com/'+slug})),costDollars:{total:0}});
    }
    const platform=platforms.find(item=>item.url===target.href);
    if(platform) {
      const event={'@type':'Event',name:platform.name,startDate:platform.starts,eventStatus:platform.status?
        'https://schema.org/'+platform.status:undefined,description:'Meetup on AI and machine learning',
        location:{'@type':'Place',name:'Community Hub',address:{'@type':'PostalAddress',addressLocality:'Berlin'}},
        organizer:platform.organizer&&{name:platform.organizer}};
      return new Response('<script type="application/ld+json">'+JSON.stringify({'@context':'https://schema.org','@graph':[event]})+'</script>');
    }
    const slug=target.pathname.slice(1), item=cases[slug];
    assert.equal(target.hostname,'luma.com');
    assert.ok(item,slug);
    const data={event:{api_id:'evt-discovery-'+slug,name:item.name,start_at:item.starts,timezone:slug==='monday-ai'?'UTC':'Europe/Berlin',
      geo_address_visibility:'public',geo_address_info:{city:item.city??'Berlin',place_name:'Community Hub'}}};
    return new Response('<script id="__NEXT_DATA__" type="application/json">'+
      JSON.stringify({props:{pageProps:{initialData:{data}}}})+'</script>');
  };
  const asked=await request('POST','/chat/turns',owner,{
    message:'найди AI-митапы в Берлине на следующей неделе',client_request_id:'discover-ai-meetups'});
  assert.equal(asked.statusCode,202,asked.body);
  assert.equal(asked.json().thread_title,'AI-митапы в Берлине');
  await runBeforehiOne(db,{...config,fetcher});
  const result=(await request('GET','/jobs/'+asked.json().job_id,owner)).json().result;
  const events=result.brief.answer.events;
  assert.ok(Array.isArray(events),JSON.stringify(result.brief.answer));
  assert.deepEqual(events.map(event=>event.name),['Monday AI Meetup','Berlin GenAI Meetup','AI Engineering Meetup','ML Community Meetup','Sunday ML Meetup']);
  assert.deepEqual(events.map(event=>event.source),['luma','meetup','eventbrite','organizer','luma']);
  assert.equal(result.brief.answer.event_links?.[0]?.label,'Undated AI Meetup');
  assert.ok(events.every(event=>event.venue==='Community Hub'));
  assert.ok(events.every(event=>event.timezone==='Europe/Berlin'));
  assert.match(result.brief.answer.detail,/30 ноября.*6 декабря/);
  assert.ok(searchQueries.every(query=>/berlin/i.test(query.query)));
  const roundTrip=await request('GET','/chat/threads/'+asked.json().thread_id,owner);
  assert.equal(roundTrip.json().thread_title,'AI-митапы в Берлине');
  assert.deepEqual(roundTrip.json().items[0].brief.answer.events,events);
  assert.deepEqual((await request('GET','/home-events',owner)).json().items,[]);
  for(const event of events) {
    assert.equal((await request('GET','/briefs/'+event.brief_id,other)).statusCode,404);
    const opened=await request('POST','/chat/topics/open',owner,{ref:{kind:'brief',brief_id:event.brief_id},prepare:false});
    assert.equal(opened.statusCode,200,opened.body);
    assert.equal(opened.json().topic.title,event.name);
    const saved=await request('POST','/bookmarks',owner,{brief_id:event.brief_id,client_action_id:'discover-save-'+event.id});
    assert.equal(saved.statusCode,201,saved.body);
  }
  const saved=(await request('GET','/bookmarks',owner)).json().items;
  assert.deepEqual(new Set(saved.map(item=>item.event.name)),new Set(events.map(item=>item.name)));
  assert.deepEqual((await request('GET','/home-events',owner)).json().items,[]);
  for(const item of saved) {
    const updated=await request('PATCH','/bookmarks/'+item.id,owner,{upcoming:true},{'if-match':'"'+item.version+'"'});
    assert.equal(updated.statusCode,200,updated.body);
  }
  const upcoming=(await request('GET','/home-events',owner)).json().items;
  assert.deepEqual(new Set(upcoming.map(item=>item.title)),new Set(events.map(item=>item.name)));
  const external=upcoming.find(item=>item.source==='eventbrite');
  const opened=await request('POST','/chat/topics/open',owner,
    {ref:{kind:'event',event_id:external.event_id,url:external.url},prepare:false});
  assert.equal(opened.statusCode,200,opened.body);
  assert.equal(opened.json().topic.source,'Eventbrite');
  const nextQuestion=await request('POST','/chat/turns',owner,{thread_id:opened.json().thread_id,
    message:'What should I know about this event?',client_request_id:'discover-external-followup'});
  assert.equal(nextQuestion.statusCode,202,nextQuestion.body);
  await runBeforehiOne(db,{...config,fetcher});
  const nextReply=(await request('GET','/jobs/'+nextQuestion.json().job_id,owner)).json().result.brief.answer;
  assert.equal(nextReply.outcome,'supported',JSON.stringify(nextReply));
  assert.ok(nextReply.evidence.some(item=>item.url===external.url));

  meetupOnly=true;
  const repeated=await request('POST','/chat/turns',owner,{
    message:'найди AI-митапы в Берлине на следующей неделе',client_request_id:'discover-meetup-alias'});
  assert.equal(repeated.statusCode,202,repeated.body);
  await runBeforehiOne(db,{...config,fetcher});
  const rediscovered=(await request('GET','/jobs/'+repeated.json().job_id,owner)).json().result.brief.answer.events;
  assert.deepEqual(rediscovered.map(event=>event.id),[events[0].id]);
  const savedAgain=await request('POST','/bookmarks',owner,{brief_id:rediscovered[0].brief_id,client_action_id:'discover-save-alias'});
  assert.equal(savedAgain.statusCode,201,savedAgain.body);
  assert.equal(savedAgain.json().bookmark_id,saved.find(item=>item.event.id===events[0].id).id);
});

test('Berlin discovery ranks verified results using profile, other chats and active event sources', enabled, async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-27T13:00:00Z')});
  const publicQueries=[];
  const listings=[
    {name:'Berlin Health AI Meetup',start:'2026-11-30T18:00:00+01:00',city:'Berlin',description:'AI in healthcare and medical imaging'},
    {name:'Berlin LLM Meetup',start:'2026-12-02T18:00:00+01:00',city:'Berlin',description:'Build RAG and LLM agent workflows with automated software testing'},
    {name:'Berlin AI Robotics Meetup',start:'2026-12-04T18:00:00+01:00',city:'Berlin',description:'Robotics, humanoids and autonomous vehicles'},
    {name:'Berlin AI Climate Meetup',start:'2026-12-05T18:00:00+01:00',city:'Berlin',description:'Climate and energy efficiency'},
    {name:'Hamburg LLM Meetup',start:'2026-12-03T18:00:00+01:00',city:'Hamburg',description:'LLM agents, RAG and robotics'},
    {name:'Berlin RAG Meetup on Monday',start:'2026-12-07T18:00:00+01:00',city:'Berlin',description:'LLM agents and AI robotics'},
  ];
  const pages=new Map(listings.map((event,index)=>['https://www.meetup.com/berlin-ai/events/'+(100001+index)+'/',event]));
  const fetcher=async (input,options)=>{
    const url=new URL(input);
    if(url.hostname==='api.exa.ai') {
      const query=JSON.parse(options.body);
      publicQueries.push(query.query);
      const batch=query.includeDomains?.includes('meetup.com')?[...pages].slice(0,5):query.excludeDomains?
        [['https://events.example.org/rag',listings[5]]]:[];
      return Response.json({results:batch.map(([url,event])=>({url,title:event.name})),costDollars:{total:0}});
    }
    const event=pages.get(url.href) ?? listings[5];
    return new Response('<script type="application/ld+json">'+JSON.stringify({'@type':'Event',name:event.name,
      startDate:event.start,description:event.description,location:{address:{addressLocality:event.city}}})+'</script>');
  };
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',EXA_API_KEY:'test-personalized-discovery',OPENAI_API_KEY:''})) {
    const previous=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  }
  const [owner,other]=await Promise.all([telegram(7995446),telegram(7995447)]);
  const query='найди AI-митапы в Берлине на следующей неделе';
  let sequence=0;
  const ask=async (token,message=query)=>{
    const accepted=await request('POST','/chat/turns',token,{message,client_request_id:'personal-events-'+ ++sequence});
    assert.equal(accepted.statusCode,202,accepted.body);
    await runBeforehiOne(db,{...config,fetcher});
    const job=(await request('GET','/jobs/'+accepted.json().job_id,token)).json();
    assert.ok(job.result?.brief,JSON.stringify(job));
    return {thread:accepted.json().thread_id,events:job.result.brief.answer.events};
  };
  const order=async token=>(await ask(token)).events.map(event=>event.name);
  const baseline=listings.slice(0,4).map(event=>event.name);
  assert.deepEqual(await order(owner),baseline);

  const chat=await ask(owner,'Я интересуюсь большими языковыми моделями, RAG и AI-агентами.');
  assert.deepEqual(await order(owner),[baseline[1],baseline[0],baseline[2],baseline[3]]);
  assert.deepEqual(await order(other),baseline);
  assert.equal((await request('DELETE','/threads/'+chat.thread,owner)).statusCode,204);
  assert.deepEqual(await order(owner),baseline);

  const testingChat=await ask(owner,'Меня интересуют автоматизация тестирования ПО и качество кода, который генерирует AI.');
  assert.equal((await order(owner))[0],baseline[1]);
  assert.equal((await request('DELETE','/threads/'+testingChat.thread,owner)).statusCode,204);

  assert.equal((await request('PATCH','/preferences',owner,{about:'Разрабатываю робототехнику и автономные системы'})).statusCode,200);
  assert.deepEqual(await order(owner),[baseline[2],baseline[0],baseline[1],baseline[3]]);
  assert.equal((await request('PATCH','/preferences',owner,{about:''})).statusCode,200);

  const result=await ask(owner);
  const saved=await request('POST','/bookmarks',owner,{brief_id:result.events[2].brief_id,client_action_id:'save-robotics-interest'});
  assert.equal(saved.statusCode,201,saved.body);
  assert.deepEqual(await order(owner),[baseline[2],baseline[0],baseline[1],baseline[3]]);
  assert.equal((await request('DELETE','/bookmarks/'+saved.json().bookmark_id,owner)).statusCode,204);

  const account=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[7995446])).rows[0].id;
  const eventId=result.events[1].id;
  await db.query(`INSERT INTO work_jobs(id,owner,kind,input_key,input,state,result)
    VALUES($1,$2,'event','rank-import',$3,'done',$4)`,[randomUUID(),account,
    {eventUrl:result.events[1].url},{event_id:eventId,brief_id:result.events[1].brief_id}]);
  assert.deepEqual(await order(owner),[baseline[1],baseline[0],baseline[2],baseline[3]]);
  assert.equal((await request('PATCH','/preferences',owner,{goal:'Хочу заниматься робототехникой'})).statusCode,200);
  assert.equal((await order(owner))[0],baseline[2]);
  assert.equal((await request('PATCH','/preferences',owner,{goal:''})).statusCode,200);
  await db.query("DELETE FROM work_jobs WHERE owner=$1 AND input_key='rank-import'",[account]);
  const connection=randomUUID();
  await db.query("INSERT INTO connections(id,owner,provider) VALUES($1,$2,'google_calendar')",[connection,account]);
  await db.query(`INSERT INTO meetings(id,owner,connection_id,external_id,title,starts_at,ends_at)
    VALUES($1,$2,$3,'climate-meeting','Climate and energy efficiency', '2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z')`,
  [randomUUID(),account,connection]);
  assert.deepEqual(await order(owner),[baseline[3],baseline[0],baseline[1],baseline[2]]);
  await db.query('UPDATE connections SET active=false WHERE id=$1',[connection]);
  assert.deepEqual(await order(owner),baseline);
  assert.ok(publicQueries.length>0);
  assert.deepEqual(new Set(publicQueries),new Set([
    'AI meetup berlin 2026-11-30 to 2026-12-06','AI meetup berlin November 30 December 6 2026 Luma',
  ]));
});

test('the agent routes informal requests to verified event cards with Save', enabled, async t => {
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-28T12:00:00+01:00')});
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',EXA_API_KEY:'event-tool-exa',OPENAI_API_KEY:'event-tool-model'})) {
    const previous=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  }
  const crypto='Crypto Pitch Night with Seed Investors', ai='Berlin AI Builders Meetup', founders='Founder Coffee with Investors';
  const requests=[
    {question:'найди евенты в берлине мне, хочу инвесторов найти для крипто-стартапа своего',
      args:{city:'Berlin',format:'event',goal:'crypto Web3 investor startup pitch'},first:crypto},
    {question:'куда в берлине зарулить на след неделе, хочется затусить с теми кто пилит ai',
      args:{city:'Berlin',format:'meetup',topic:'AI',period:'nextWeek'},first:ai,only:true},
    {question:'берлин, во вторник вечером бы повидаться с фаундерами и инвесторами, чё есть?',
      args:{city:'Berlin',format:'event',from:'2026-12-01',after:'17:00',goal:'founders investors'},first:founders,only:true},
    {question:'anywhere in Berlin next week to hang with people shipping AI stuff?',
      args:{city:'Berlin',format:'meetup',topic:'AI',period:'nextWeek'},first:ai,only:true},
  ];
  const rows=[
    {name:founders,start:'2026-12-01T18:00:00+01:00',city:'Berlin',description:'Meet startup founders and investors.'},
    {name:'Founder Breakfast with Investors',start:'2026-12-01T09:00:00+01:00',city:'Berlin',description:'Breakfast with founders and investors.'},
    {name:crypto,start:'2026-12-02T18:00:00+01:00',city:'Berlin',description:'Web3 startup pitches and networking with venture capital investors.',
      venue:'Crypto Hub',organizer:'Berlin Web3 Community'},
    {name:ai,start:'2026-12-03T18:00:00+01:00',city:'Berlin',description:'Build AI tools with engineers at this meetup.'},
    {name:'Hamburg AI Meetup',start:'2026-12-03T18:00:00+01:00',city:'Hamburg',description:'AI builders and crypto startup investors.'},
    {name:'Berlin AI Meetup Last Month',start:'2026-10-31T18:00:00+01:00',city:'Berlin',description:'AI meetup.'},
  ];
  const pages=new Map(rows.map((event,index)=>['https://www.meetup.com/berlin-tech/events/'+(211000+index)+'/',event]));
  const duplicate='https://www.eventbrite.de/e/crypto-pitch-night-tickets-987654321';
  pages.set(duplicate,{...rows[2],venue:'Crypto Hub, Main Hall',organizer:'Berlin Tech Incubator'});
  const verifiedComment='Я бы начал с Crypto Pitch Night with Seed Investors. В программе заявлены питчи Web3-стартапов и знакомство с венчурными инвесторами.';
  const unsupportedComment='Инвесторы гарантированно профинансируют твой стартап.';
  const token=await telegram(7995448);
  await request('PATCH','/preferences',token,{runtime:'responses',goal:'Private profile signal quantum hardware'});
  for(const [index,scenario] of requests.entries()) {
    let modelCalls=0;
    const publicQueries=[];
    const fetcher=async (input,options)=>{
      const url=new URL(input);
      if(url.hostname==='api.openai.com') {
        const body=JSON.parse(options.body);
        if(body.text.format.name==='event_search_comment') {
          assert.equal(modelCalls,2);
          assert.ok(!body.tools);
          const input=JSON.parse(body.input);
          assert.equal(input.events[0].name,scenario.first);
          assert.ok(input.events.every(event=>!event.name.includes('Hamburg')));
          assert.ok(!body.input.includes('Private profile signal'));
          const result=index===0?{comment:verifiedComment,evidence:[{event:1,quote:rows[2].description}],
            reasons:[{event:1,quote:rows[2].description,reason:'На питчах Web3 можно обсудить твой стартап с венчурными инвесторами.'}]}:
            {comment:unsupportedComment,evidence:[{event:1,quote:'Any founder is promised funding overnight.'}],
              reasons:[{event:1,quote:'Money is guaranteed.',reason:unsupportedComment}]};
          return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output:[{type:'message',content:[{
            type:'output_text',text:JSON.stringify(result),
          }]}]});
        }
        modelCalls++;
        const searchResult=body.input.find(item=>item.type==='function_call_output'&&item.call_id==='event-call');
        if(searchResult) {
          const {status,items}=JSON.parse(searchResult.output);
          assert.equal(status,'ok');
          assert.equal(items[0].title,scenario.first);
          assert.match(items[0].source,/^S\d+$/);
          assert.ok(items.every(item=>item.city==='Berlin'&&item.start&&item.url));
          return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output:[{type:'message',content:[{
            type:'output_text',text:JSON.stringify({answer_type:'event_cards'}),
          }]}]});
        }
        if(!body.tools?.some(tool=>tool.name==='search_events'))return Response.json({status:'completed',output:[]});
        assert.equal(JSON.parse(body.input[0].content).question,scenario.question);
        return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output:[{
          type:'function_call',name:'search_events',call_id:'event-call',arguments:JSON.stringify(scenario.args),
        }]});
      }
      if(url.hostname==='api.exa.ai') {
        assert.equal(modelCalls,1);
        const {query,includeDomains}=JSON.parse(options.body);
        publicQueries.push(query);
        const candidates=includeDomains?.includes('meetup.com')?[...pages].slice(0,5):
          includeDomains?.includes('eventbrite.de')?[[duplicate,pages.get(duplicate)]]:[];
        return Response.json({results:candidates.map(([url,event])=>({url,title:event.name})),costDollars:{total:0}});
      }
      const event=pages.get(url.href);
      assert.ok(event,url.href);
      return new Response('<script type="application/ld+json">'+JSON.stringify({'@type':'Event',name:event.name,
        startDate:event.start,description:event.description,location:{name:event.venue,address:{addressLocality:event.city}},
        organizer:event.organizer&&{name:event.organizer}})+'</script>');
    };
    const turn=await request('POST','/chat/turns',token,{message:scenario.question,client_request_id:'agent-event-'+index});
    assert.equal(turn.statusCode,202,turn.body);
    await runBeforehiOne(db,{...config,fetcher});
    const job=(await request('GET','/jobs/'+turn.json().job_id,token)).json();
    const cards=job.result?.brief?.answer?.events ?? [];
    assert.equal(cards[0]?.name,scenario.first,JSON.stringify(job.result?.brief?.answer));
    if(index===0) {
      assert.equal(cards.filter(card=>card.name===crypto).length,1);
      assert.ok(!cards.some(card=>card.name===ai));
      assert.equal(cards[0].why,'На питчах Web3 можно обсудить твой стартап с венчурными инвесторами.');
      assert.ok(job.result.brief.answer.detail.includes(verifiedComment));
      const thread=(await request('GET','/chat/threads/'+turn.json().thread_id,token)).json();
      assert.ok(thread.items[0].brief.answer.detail.includes(verifiedComment));
    }
    assert.ok(!job.result.brief.answer.detail.includes(unsupportedComment));
    assert.ok(cards.every(card=>card.why&&card.why!==unsupportedComment));
    if(scenario.only)assert.equal(cards.length,1);
    assert.ok(cards.every(card=>card.city==='Berlin'&&Date.parse(card.start)>=Date.parse('2026-11-28T00:00:00+01:00')));
    assert.ok(job.result.tools.includes('search_events'));
    assert.equal(modelCalls,2);
    assert.ok(publicQueries.length>0&&publicQueries.every(query=>!/quantum hardware/i.test(query)));
    const saved=await request('POST','/bookmarks',token,{brief_id:cards[0].brief_id,client_action_id:'agent-event-save-'+index});
    assert.equal(saved.statusCode,201,saved.body);
    const {items}=(await request('GET','/bookmarks',token)).json();
    assert.equal(items.find(item=>item.id===saved.json().bookmark_id)?.event.name,scenario.first);
  }

  const personQuestion='а кто вообще такая Рина Уэстбрук из Fixture Robotics?';
  const personTurn=await request('POST','/chat/turns',token,{message:personQuestion,client_request_id:'agent-chooses-person-search'});
  assert.equal(personTurn.statusCode,202,personTurn.body);
  const personQuote='Rina Westbrook leads engineering at Fixture Robotics, where she builds tools for warehouse robots.';
  const personSource='https://fixture-robotics.example.com/team/rina';
  let personCalls=0;
  await runBeforehiOne(db,{...config,fetcher:async(input,options)=>{
    const url=new URL(input),body=JSON.parse(options.body);
    if(url.hostname==='api.exa.ai') {
      assert.equal(personCalls,1);
      assert.equal(body.query,'Rina Westbrook Fixture Robotics');
      assert.equal(body.includeDomains,undefined);
      return Response.json({results:[{url:personSource,title:'Rina Westbrook · Fixture Robotics',text:personQuote}],costDollars:{total:0}});
    }
    assert.equal(url.hostname,'api.openai.com');
    if(++personCalls===1)return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output:[{
      type:'function_call',name:'search_exa',call_id:'person-call',arguments:JSON.stringify({query:'Rina Westbrook Fixture Robotics'}),
    }]});
    const used=body.input.find(item=>item.type==='function_call_output');
    const source=JSON.parse(used.output).items[0].id;
    return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output:[{type:'message',content:[{
      type:'output_text',text:JSON.stringify({title:'Рина Уэстбрук',person:'Rina Westbrook',organization:'Fixture Robotics',
        facts:[{kind:'role',source,quote:personQuote}]}),
    }]}]});
  }});
  const person=(await request('GET','/jobs/'+personTurn.json().job_id,token)).json().result;
  assert.equal(person.brief.answer.outcome,'supported');
  assert.equal(person.brief.answer.evidence[0].url,personSource);
  assert.equal(person.brief.answer.events,undefined);
  assert.deepEqual(person.tools,['search_exa']);
});

test('the agent can resolve a pitch night and recommend people after either event search',enabled,async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-28T12:00:00+01:00')});
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',EXA_API_KEY:'pitch-test-exa',OPENAI_API_KEY:'pitch-test-model'})) {
    const previous=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
  }
  const question='иду на питчнайт в берлине на днях,  есть там с кем мне поболтать стоит?';
  const url='https://www.eventbrite.de/e/berlin-pitch-night-tickets-994527';
  const redirect='https://www.eventbrite.de/e/pitch-night-redirect-tickets-994527';
  const title='Berlin Startup Pitch Night';
  const description='Startup pitches and networking with founders at Berlin Startup Pitch Night.';
  const people=[
    {quote:'Hana Cole, a founder and pitch coach, will judge the startup pitches at Berlin Startup Pitch Night.',
      explanation:'Поговори с Hana Cole: она судит питчи. Спроси, что помогает объяснить идею инвестору за одну минуту.'},
    {quote:'Niko Reed, who runs a founder community, will host the networking session after the pitches.',
      explanation:'Niko Reed ведёт нетворкинг после питчей. Спроси, где в Берлине общаются фаундеры твоей отрасли.'},
  ];
  const programme=people.map(person=>person.quote).join(' ');
  const token=await telegram(7995449);
  await request('PATCH','/preferences',token,{runtime:'responses'});
  const complete=output=>Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output});
  const tool=(name,call_id,args)=>complete([{type:'function_call',name,call_id,arguments:JSON.stringify(args)}]);
  for(const initialTool of ['search_programmes','search_events']) {
    const lead=initialTool==='search_events'?redirect:url;
    const calls=[];
    const turn=await request('POST','/chat/turns',token,{message:question,client_request_id:'pitch-people-'+initialTool});
    assert.equal(turn.statusCode,202,turn.body);
    await runBeforehiOne(db,{...config,fetcher:async(input,options)=>{
      const endpoint=new URL(input);
      if(endpoint.hostname==='api.openai.com') {
        const body=JSON.parse(options.body);
        calls.push(body.text.format.name);
        if(body.text.format.name==='event_search_comment')return complete([]);
        const prompt=JSON.parse(body.input[0].content);
        assert.equal(prompt.question,question);
        assert.equal(prompt.publicAnchor,undefined);
        const outputs=body.input.filter(item=>item.type==='function_call_output');
        if(!outputs.length)return tool(initialTool,'find-event',initialTool==='search_events'?
          {city:'Berlin',format:'event',goal:'pitch night startup networking'}:{query:'Pitch Night Berlin December 2026'});
        const found=JSON.parse(outputs[0].output).items[0];
        assert.equal(found.url,url);
        if(outputs.length===1)return tool('read_source','read-people',{source:found.source ?? found.id});
        const source=JSON.parse(outputs[1].output).items[0];
        assert.equal(source.text,programme);
        return complete([{type:'message',content:[{type:'output_text',text:JSON.stringify({answer_type:'research',
          event_sources:[found.source ?? found.id],title,
          facts:people.map(({quote})=>({kind:'attendance',source:source.id,quote})),
          people:[{name:'Hana Cole',role:'pitch coach',organization:'',source:source.id},
            {name:'Niko Reed',role:'host',organization:'',source:source.id},
            {name:'Missing Investor',role:'founder',organization:'',source:source.id}],
          reply:people.map(({explanation})=>({text:explanation,kind:'fact',sources:[source.id]})),covered:['people'],
        })}]}]);
      }
      if(endpoint.hostname==='api.exa.ai') {
        const body=JSON.parse(options.body);
        if(endpoint.pathname==='/contents')assert.deepEqual(body.urls,[lead]);
        const reading=endpoint.pathname==='/contents';
        const available=reading||(!body.includeDomains&&!body.excludeDomains)||body.includeDomains?.includes('eventbrite.de');
        return Response.json({costDollars:{total:0},results:available?[{url:lead,title,text:reading?programme:description}]:[]});
      }
      if(endpoint.href===redirect)return Response.redirect(url,301);
      assert.equal(endpoint.href,url);
      return new Response('<script type="application/ld+json">'+JSON.stringify({'@type':'Event',name:title,
        startDate:'2026-12-03T18:00:00+01:00',description,location:{address:{addressLocality:'Berlin'}}})+'</script>');
    }});
    const job=(await request('GET','/jobs/'+turn.json().job_id,token)).json();
    const answer=job.result?.brief?.answer;
    assert.equal(answer?.outcome,'supported',JSON.stringify(answer));
    assert.equal(answer.event?.name,title);
    assert.equal(answer.events,undefined);
    assert.deepEqual(answer.reply.map(block=>block.text),people.map(person=>person.explanation));
    assert.deepEqual(answer.people.map(person=>person.name),['Hana Cole','Niko Reed']);
    for(const [index,person] of people.entries()) {
      const evidence=answer.evidence.find(item=>item.url===lead&&item.excerpt===person.quote);
      assert.ok(evidence?.id&&answer.reply[index].evidence_ids.includes(evidence.id));
      const opened=await request('POST','/chat/topics/open',token,{ref:{kind:'brief',brief_id:answer.people[index].brief_id},prepare:false});
      assert.equal(opened.statusCode,200,opened.body);
      assert.equal(opened.json().topic.kind,'person');
      assert.equal(opened.json().brief.answer.detail,person.quote);
      assert.deepEqual(opened.json().brief.answer.evidence.map(item=>item.id),[evidence.id]);
    }
    assert.deepEqual(calls,Array(3).fill('networking_brief'));
    if(initialTool==='search_events') {
      const ref={kind:'brief',brief_id:answer.people[0].brief_id};
      const open=async()=> (await request('POST','/chat/topics/open',token,{ref})).json();
      const first=await open();
      assert.ok(first.overview?.job_id);
      assert.equal((await open()).overview.job_id,first.overview.job_id);
      const quote='Hana Cole founded a payments studio and mentors early-stage founders on product design.';
      await runBeforehiOne(db,{...config,fetcher:async(input,options)=>{
        const body=JSON.parse(options.body);
        if(new URL(input).hostname==='api.exa.ai')return Response.json({results:[{title:'Hana Cole',url:'https://studio.com/about',text:quote}],costDollars:{total:0}});
        const read=body.input.find(entry=>entry.type==='function_call_output');
        if(!read)return tool('search_exa','bio',{query:'Hana Cole founder payments studio'});
        const id=JSON.parse(read.output).items[0].id;
        return complete([{type:'message',content:[{type:'output_text',text:JSON.stringify({person:'Hana Cole',
          facts:[{source:id,quote,kind:'role'}],reply:[{text:'Hana Cole founded a payments studio.',kind:'fact',sources:[id]}]})}]}]);
      }});
      const biography=await open();
      assert.equal(biography.overview.job_id,first.overview.job_id);
      assert.ok(biography.brief.answer.evidence.some(e=>e.excerpt===quote));
    }
  }
});

test('follow-ups preserve card order, event focus, historical people and research uncertainty',enabled,async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-28T00:30:00+01:00')});
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',OPENAI_API_KEY:'context-test-model',EXA_API_KEY:'context-test-search'})) {
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const {putBrief}=await import('../server/briefs.ts');
  const {ingestObservation}=await import('../server/evidence.ts');
  const {transaction}=await import('../server/db.ts');
  const token=await telegram(7995450);
  const owner=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[7995450])).rows[0].id;
  await request('PATCH','/preferences',token,{runtime:'responses'});
  const investor='Ferdinand Mühlhäuser';
  const other='Daria Investor';
  const first={id:'fixture-pitchathon',name:'Berlin Pitchathon',url:'https://www.pitchlounge.net/berlin-pitchathon',
    city:'Berlin',timezone:'Europe/Berlin',detail:'Berlin',venue:'KERB Berlin, Potsdamer Straße 2',
    start:'2026-12-02T17:00:00Z',end:'2026-12-02T20:00:00Z',brief_id:randomUUID()};
  const second={...first,id:'fixture-other-pitch',name:'Deep Tech Nexus',url:'https://motionlab.berlin/events/fixture',
    venue:'Bouchéstraße 12',brief_id:randomUUID()};
  const personUrl='https://fi.co/mentors/fixture-berlin';
  const roster=investor+' is an organizer listed for Berlin Pitchathon.';
  const makeThread=async(client,subject,title,answer,question,when)=>{
    const id=randomUUID();
    await putBrief(client,owner,null,subject,title,answer);
    await client.query('INSERT INTO threads(id,owner,subject,title) VALUES($1,$2,$3,$4)',[id,owner,subject,title]);
    await client.query('INSERT INTO turns(id,thread_id,brief_id,question,channel,created_at) VALUES($1,$2,$3,$4,$5,$6)',
      [randomUUID(),id,answer.answer_id,question,'telegram',when]);
    return id;
  };
  const seedList=(detail,firstCard=first)=>transaction(db,c=>makeThread(c,'','Поиск событий',
    {answer_id:randomUUID(),outcome:'supported',hud:detail,detail,missing:[],evidence:[],events:[firstCard,second]},
    'Найди события в Берлине','2026-11-27T23:20:00Z'));
  const seedPerson=(person,when)=>transaction(db,async c=>{
    const quote='Business angel and startup mentor at Founder Institute.';
    const {evidence}=await ingestObservation({owner},{url:personUrl,issuer:'Founder Institute',excerpt:quote,observedAt:when},
      [{subject:person,predicate:'public_statement',value:quote}],c);
    return makeThread(c,person,person,{answer_id:randomUUID(),outcome:'supported',hud:person,detail:quote,missing:[],evidence},
      'Кто такой '+person+'?',when);
  });
  await seedPerson(investor,'2026-11-26T23:12:00Z'); // Friday morning in Berlin, still Thursday in UTC.
  await seedPerson(other,'2026-11-27T23:10:00Z'); // Saturday in Berlin.
  const reply=fields=>Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output:[{type:'message',content:[{
    type:'output_text',text:JSON.stringify(fields),
  }]}]});
  async function ask(id,thread_id,message,respond) {
    const turn=await request('POST','/chat/turns',token,{message,thread_id,timezone:'Europe/Berlin',client_request_id:id});
    assert.equal(turn.statusCode,202,turn.body);
    await runBeforehiOne(db,{...config,fetcher:async(input,options)=>{
      assert.equal(new URL(input).hostname,'api.openai.com');
      const prompt=JSON.parse(JSON.parse(options.body).input[0].content);
      return reply(respond(prompt));
    }});
    return (await request('GET','/jobs/'+turn.json().job_id,token)).json().result.brief.answer;
  }
  const expectFirst=prompt=>{
    assert.deepEqual(prompt.eventContext.list.map(item=>item.title),[first.name,second.name]);
    const source=prompt.eventContext.focus;
    assert.equal(source.title,first.name);
    return source.source;
  };
  for(const [i,detail] of ['Нашёл события.','Начните с Deep Tech Nexus.'].entries()) {
    const thread=await seedList(detail,{...first,timezone:''});
    const answer=await ask('fixed-ordinal-'+i,thread,'а во сколько первый евент будет проходить?',prompt=>{
      const source=expectFirst(prompt);
      const evidence=prompt.availableSources.find(item=>item.id===source);
      return {answer_type:'research',event_sources:[source],facts:[{kind:'other',source,quote:evidence.text}],
        reply:[{kind:'fact',text:'Berlin Pitchathon начнётся в 18:00.',sources:[source]}]};
    });
    assert.match(answer.detail,/18:00/);
    assert.equal(answer.focus.event.id,first.id);
  }
  const thread=await seedList('Начните с Deep Tech Nexus.');
  const street=await ask('ordinal-street',thread,'а на какой улице будет первый евент проходить?',prompt=>{
    const source=expectFirst(prompt);
    return {answer_type:'research',event_sources:[source],facts:[{kind:'other',source,quote:first.venue}],
      reply:[{kind:'fact',text:'Он пройдёт на Potsdamer Straße 2.',sources:[source]}]};
  });
  assert.match(street.detail,/Potsdamer Straße 2/);
  const networking=await ask('published-networking-time',thread,'Первый ивент. What time does networking start? Can I make it if I arrive at 20:00?',prompt=>{
    const source=expectFirst(prompt);
    const evidence=prompt.availableSources.find(item=>item.id===source);
    assert.match(evidence.text,/18:00/);
    return {answer_type:'research',event_sources:[source],facts:[{kind:'other',source,quote:evidence.text}],
      reply:[{kind:'fact',text:'The event ends at 21:00. If you arrive at 20:00, you should make it.',sources:[source]}]};
  });
  assert.match(networking.detail,/20:00/);
  const people=await ask('ordinal-people',thread,'ну вот этот первый заебись, а че с кем там познакомиться можно?',prompt=>{
    const source=expectFirst(prompt);
    return {answer_type:'research',event_sources:[source],reply:[{kind:'unconfirmed',text:'Список гостей пока не подтверждён.',sources:[]}]};
  });
  assert.equal(people.focus.event.id,first.id);
  const mark=await ask('same-event-mark',thread,'а на этом евенте будет Марк Гусев?',prompt=>{
    assert.equal(prompt.eventContext.focus.title,first.name);
    return {answer_type:'research',reply:[{kind:'unconfirmed',text:'Участие Марка Гусева пока не подтверждено.',sources:[]}]};
  });
  assert.equal(mark.detail,'Участие Марка Гусева пока не подтверждено.');
  const past=await ask('yesterday-person',thread,'а на этом евенте будет инвестор крутой которого мы вчера обсуждали весь день?',prompt=>{
    assert.equal(prompt.publicAnchor,investor);
    assert.equal(prompt.eventContext.focus.title,first.name);
    return {answer_type:'research',person:investor,reply:[{kind:'unconfirmed',text:'Участие инвестора пока не подтверждено.',sources:[]}]};
  });
  assert.equal(past.focus.person.name,investor);
  const crypto=await ask('same-investor-crypto',thread,'а какой у этого инвестора опыт в инвестировании в криптопроекты?',prompt=>{
    assert.equal(prompt.publicAnchor,investor);
    return {answer_type:'research',person:investor,reply:[{kind:'unconfirmed',text:'Инвестиции в криптопроекты публично не подтвердились.',sources:[]}]};
  });
  assert.match(crypto.detail,/криптопроекты/);
  const ambiguous=await ask('ambiguous-investor',await seedList('События.'),'а какой опыт у этого инвестора?',prompt=>{
    assert.equal(prompt.publicAnchor,undefined);
    assert.ok(prompt.historyPeople.some(candidate=>candidate.name===investor));
    assert.ok(prompt.historyPeople.some(candidate=>candidate.name===other));
    return {answer_type:'clarification',clarification:'Ты имеешь в виду Ferdinand Mühlhäuser или Daria Investor?'};
  });
  assert.match(ambiguous.detail,/Ferdinand Mühlhäuser или Daria Investor/);
  const comparison=await ask('compare-not-ambiguous',await seedList('Два события.'),'Сравни Berlin Pitchathon и Deep Tech Nexus.',prompt=>{
    const sources=prompt.eventContext.list.map(item=>item.source);
    return {answer_type:'comparison',event_sources:sources,facts:sources.map(source=>({kind:'other',source,
      quote:prompt.availableSources.find(item=>item.id===source).text})),
      reply:[{kind:'fact',text:'Berlin Pitchathon и Deep Tech Nexus проходят на разных площадках.',sources}]};
  });
  assert.equal(comparison.outcome,'supported');
  assert.equal(comparison.event_choices,undefined);
  assert.match(comparison.detail,/Berlin Pitchathon и Deep Tech Nexus/);
  const unknown=await ask('unavailable-history',undefined,'а какой опыт у инвестора, которого мы обсуждали 2026-10-01?',prompt=>{
    assert.equal(prompt.historyPeople,undefined);
    assert.equal(prompt.publicAnchor,undefined);
    return {answer_type:'clarification',clarification:'Можешь назвать инвестора?'};
  });
  assert.equal(unknown.detail,'Можешь назвать инвестора?');
});

test('two-city discovery enforces provider, price and mode, and can keep research with cards',enabled,async t=>{
  t.mock.timers.enable({apis:['Date'],now:new Date('2026-11-28T12:00:00+01:00')});
  for(const [key,value] of Object.entries({BEFOREHI_PAID:'1',OPENAI_API_KEY:'strict-test-model',EXA_API_KEY:'strict-test-search'})) {
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const token=await telegram(7995451);
  await request('PATCH','/preferences',token,{runtime:'responses'});
  const cards=[
    ['Berlin AI Meetup','Berlin','OfflineEventAttendanceMode',0,'https://www.meetup.com/fixture-ai/events/319901/'],
    ['Hamburg AI Meetup','Hamburg','OfflineEventAttendanceMode',0,'https://www.meetup.com/fixture-ai/events/319902/'],
    ['Berlin Paid AI Meetup','Berlin','OfflineEventAttendanceMode',8,'https://www.meetup.com/fixture-ai/events/319903/'],
    ['Berlin Hybrid AI Meetup','Berlin','MixedEventAttendanceMode',0,'https://www.meetup.com/fixture-ai/events/319904/'],
    ['Berlin Unknown AI Meetup','Berlin','OfflineEventAttendanceMode',null,'https://www.meetup.com/fixture-ai/events/319905/'],
    ['Berlin AI Demo Meetup','Berlin','OfflineEventAttendanceMode',0,'https://www.eventbrite.com/e/fixture-tickets-319906'],
  ];
  const quote='Mira Reed runs a hands-on session on evaluating AI assistants.';
  const probes=[];
  const wire=output=>Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},output});
  const final=body=>wire([{type:'message',content:[{type:'output_text',text:JSON.stringify(body)}]}]);
  const call=(name,call_id,args)=>wire([{type:'function_call',name,call_id,arguments:JSON.stringify(args)}]);
  const started=await request('POST','/chat/turns',token,{message:'Найди в Берлине или Гамбурге бесплатные очные AI-митапы, только Meetup, и назови спикера.',client_request_id:'strict-cities'});
  assert.equal(started.statusCode,202);
  await runBeforehiOne(db,{...config,fetcher:async(input,options)=>{
    const url=new URL(input);
    if(url.hostname==='api.exa.ai') {
      const body=JSON.parse(options.body);
      probes.push(body.query);
      assert.ok(body.includeDomains?.includes('meetup.com'));
      const city=/hamburg/i.test(body.query)?'Hamburg':'Berlin';
      return Response.json({costDollars:{total:0},results:cards.filter(item=>item[1]===city).map(item=>({url:item[4],title:item[0]}))});
    }
    if(url.hostname==='api.openai.com') {
      const body=JSON.parse(options.body);
      if(body.text.format.name==='event_search_comment')return final({comment:'',evidence:[]});
      const outputs=body.input.filter(item=>item.type==='function_call_output').map(item=>JSON.parse(item.output));
      if(!outputs.length)return call('search_events','search',{cities:['Berlin','Hamburg'],format:'meetup',topic:'AI',provider:'meetup',free:true,
        attendance_mode:'in_person',period:'nextWeek',limit:2});
      assert.deepEqual(outputs[0].coverage.map(item=>[item.city,item.status]),[['Berlin','found'],['Hamburg','found']]);
      assert.deepEqual(outputs[0].items.map(item=>item.title),[cards[0][0],cards[1][0]]);
      if(outputs.length===1)return call('read_source','read',{source:outputs[0].items[0].source,sections:['speakers']});
      const source=outputs[1].items.find(item=>item.text.includes(quote)).id;
      return final({answer_type:'combined',event_sources:[outputs[0].items[0].source],facts:[{source,quote,kind:'other'}],
        reply:[{kind:'fact',text:'В Берлине выступит Mira Reed. Спроси её, как выбирать метрики для AI-ассистентов.',sources:[source]}]});
    }
    const item=cards.find(item=>item[4]===url.href);
    assert.ok(item,url.href);
    const [name,city,mode,price]=item;
    return new Response('<script type="application/ld+json">'+JSON.stringify({'@type':'Event',name,
      startDate:'2026-12-02T18:30:00+01:00',description:'AI meetup for local software developers.',eventAttendanceMode:'https://schema.org/'+mode,
      offers:price===null?undefined:{'@type':'Offer',price},location:{'@type':'Place',address:{addressLocality:city}}})+
      '</script><main><h2>Speakers</h2><p>'+quote+'</p></main>',{headers:{'content-type':'text/html'}});
  }});
  const result=(await request('GET','/jobs/'+started.json().job_id,token)).json().result.brief.answer;
  assert.deepEqual(result.events.map(event=>event.name),[cards[0][0],cards[1][0]]);
  assert.match(result.detail,/Mira Reed/);
  assert.ok(result.event_links.some(link=>link.label===cards[4][0]));
  assert.ok(probes.some(query=>/berlin/i.test(query))&&probes.some(query=>/hamburg/i.test(query)));
  for(const event of result.events) {
    const saved=await request('POST','/bookmarks',token,{brief_id:event.brief_id,client_action_id:'strict-save-'+event.id});
    assert.equal(saved.statusCode,201,saved.body);
  }
  const [organizer,meetup]=['https://www.berlin.de/en/events/fixture-ai-meetup/','https://www.meetup.com/fixture-ai/events/319908/'];
  const sourceOnly=await request('POST','/chat/turns',token,{message:'Find the event directly from the organizer in Berlin.',
    client_request_id:'organizer-only'});
  await runBeforehiOne(db,{...config,fetcher:async(input,options)=>{
    const url=new URL(input);
    if(url.hostname==='api.exa.ai') {
      assert.ok(JSON.parse(options.body).excludeDomains.includes('meetup.com'));
      return Response.json({costDollars:{total:0},results:[organizer,meetup].map(url=>({url,title:'AI builders meetup'}))});
    }
    if(url.hostname==='api.openai.com') {
      const body=JSON.parse(options.body);
      if(body.text.format.name==='event_search_comment')return final({comment:'',evidence:[]});
      if(body.input.some(item=>item.type==='function_call_output'))return final({answer_type:'event_cards'});
      return call('search_events','organizer',{city:'Berlin',format:'meetup',provider:'organizer',period:'nextWeek'});
    }
    assert.equal(url.href,organizer);
    return new Response('<script type="application/ld+json">'+JSON.stringify({'@type':'Event',name:'AI builders meetup',
      startDate:'2026-12-02T18:30:00+01:00',description:'AI meetup for local developers.',
      location:{'@type':'Place',address:{addressLocality:'Berlin'}}})+'</script>');
  }});
  const organizerAnswer=(await request('GET','/jobs/'+sourceOnly.json().job_id,token)).json().result.brief.answer;
  assert.deepEqual(organizerAnswer.events.map(event=>event.url),[organizer]);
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
  assert.deepEqual((await request('POST','/chat/turns',owner,payload)).json(),initial.json());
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

test('the first question names the chat and only its reply can refine the title',enabled,async t=>{
  const previous={BEFOREHI_PAID:process.env.BEFOREHI_PAID,OPENAI_API_KEY:process.env.OPENAI_API_KEY,
    BEFOREHI_RESEARCH_RUNTIME:process.env.BEFOREHI_RESEARCH_RUNTIME};
  process.env.BEFOREHI_PAID='1';
  process.env.OPENAI_API_KEY='synthetic-title-key';
  process.env.BEFOREHI_RESEARCH_RUNTIME='responses';
  t.after(()=>{
    for(const [name,value] of Object.entries(previous))
      if(value===undefined)delete process.env[name];
      else process.env[name]=value;
  });
  const owner=await telegram(7995443);
  const message='Help me prepare a few questions for an intro call with a hardware supplier';
  const first=await request('POST','/chat/turns',owner,{message,client_request_id:'name-first'});
  assert.equal(first.statusCode,202,first.body);
  const {thread_id,thread_title}=first.json();
  assert.ok(thread_title?.length>0&&thread_title.length<=64);
  const threadPath='/chat/threads/'+thread_id;
  assert.equal((await request('GET',threadPath,owner)).json().thread_title,thread_title);
  let calls=0;
  const fetcher=async (url,options)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const {input,text}=JSON.parse(options.body);
    assert.equal(JSON.parse(input[0].content).nameChat,calls===0);
    assert.equal(text.format.schema.properties.chat_title.type,'string');
    const chat_title=calls++===0?'Hardware supplier intro':'A different title';
    return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},
      output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({chat_title,facts:[]})}]}]});
  };
  await runBeforehiOne(db,{...config,fetcher});
  const job=(await request('GET','/jobs/'+first.json().job_id,owner)).json();
  assert.equal(job.result.thread_title,'Hardware supplier intro');
  assert.equal((await request('GET',threadPath,owner)).json().thread_title,'Hardware supplier intro');
  const accepted=await request('POST','/chat/turns',owner,
    {message:'Make them shorter',client_request_id:'name-second',thread_id});
  assert.equal(accepted.statusCode,202,accepted.body);
  assert.equal(accepted.json().thread_title,'Hardware supplier intro');
  await runBeforehiOne(db,{...config,fetcher});
  assert.equal(calls,2);
  assert.equal((await request('GET',threadPath,owner)).json().thread_title,'Hardware supplier intro');
  await db.query('UPDATE threads SET title=NULL WHERE id=$1',[thread_id]);
  assert.equal((await request('GET',threadPath,owner)).json().thread_title,thread_title);
});

async function telegram(id) {
  const response = await request('POST', '/auth/telegram', null, { initData: signedInit(id) });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().token;
}

test('a quoted passage in Chat is sent as context and survives reopening the thread',enabled,async t=>{
  const settings={BEFOREHI_PAID:'1',OPENAI_API_KEY:'synthetic-quote-key',BEFOREHI_RESEARCH_RUNTIME:'responses'};
  const previous=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
  Object.assign(process.env,settings);
  t.after(()=>{
    for(const [key,value] of Object.entries(previous)) {
      if(value===undefined)delete process.env[key];
      else process.env[key]=value;
    }
  });
  const token=await telegram(8095251);
  const text='What is one learning goal for the meeting?';
  const question='Can you explain this part?';
  const explanation='Pick one thing you want to find out during the meeting and prepare a question about it.';
  const longerQuote='Background on how the team reviews prototypes. '.repeat(19)+'End of the passage.';
  const attachments=[{kind:'quote',text},{kind:'quote',text:longerQuote}];
  const reply=(kind,text)=>Response.json({status:'completed',usage:{input_tokens:100,output_tokens:100},
    output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({reply:[{kind,text,sources:[]}]})}]}]});
  const first=await request('POST','/chat/turns',token,{message:'How should I prepare?',client_request_id:'quote-first'});
  assert.equal(first.statusCode,202,first.body);
  await runBeforehiOne(db,{...config,fetcher:async()=>reply('clarification',text)});
  const {thread_id}=first.json();
  const submitted=await request('POST','/chat/turns',token,{message:question,thread_id,
    client_request_id:'quote-followup',attachments});
  assert.equal(submitted.statusCode,202,submitted.body);
  await runBeforehiOne(db,{...config,fetcher:async(url,options)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const {input}=JSON.parse(options.body);
    assert.deepEqual(JSON.parse(input[0].content).quotedPassages,[text,longerQuote]);
    assert.equal(JSON.parse(input[0].content).question,question);
    return reply('discussion',explanation);
  }});
  const reopened=(await request('GET','/chat/threads/'+thread_id,token)).json();
  assert.equal(reopened.items[0].brief.answer.detail,text);
  const followup=reopened.items.at(-1);
  assert.equal(followup.question,question);
  assert.deepEqual(followup.attachments,attachments);
  assert.equal(followup.brief.answer.detail,explanation);
});

test('Ask keeps a removable Brief snapshot per turn and only applies personal edits when authorized',enabled,async()=>{
  const user=8095201;
  const token=await telegram(user);
  const owner=(await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1',[user])).rows[0].id;
  const id=randomUUID();
  const opener='What makes prototype reviews slow for your team?';
  await db.query('INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,$3,$4,$5)',[id,owner,
    'Mira Lee | FrameLab','Mira Lee',{answer_id:id,outcome:'supported',hud:'Head of Design at FrameLab',
      detail:'Head of Design at FrameLab',missing:[],evidence:[],conversation:opener}]);
  const open=async()=> (await request('POST','/chat/topics/open',token,{ref:{kind:'brief',brief_id:id}})).json();
  const topic=await open();
  const attachment={kind:'conversation',text:opener};
  const attach=await request('POST','/chat/turns',token,{message:'Why open with this?',thread_id:topic.thread_id,
    client_request_id:'topic-attachment',attachments:[attachment]});
  assert.equal(attach.statusCode,202,attach.body);
  const thread=()=>request('GET','/chat/threads/'+topic.thread_id,token).then(result=>result.json());
  assert.deepEqual((await thread()).items.at(-1).attachments,[attachment]);
  await runBeforehiOne(db,config);
  assert.match((await thread()).items.at(-1).brief.answer.detail,/prototype reviews/i);
  assert.equal((await open()).personal.version,0);

  const send=async (message,key)=>{
    const response=await request('POST','/chat/turns',token,{message,thread_id:topic.thread_id,client_request_id:key});
    assert.equal(response.statusCode,202,response.body);
    await runBeforehiOne(db,config);
    return (await thread()).items.at(-1);
  };
  const observed=await send('Мира попросила демо','topic-suggest-note');
  assert.equal(observed.topic_proposal.edit.action,'add_note');
  assert.equal(observed.brief.answer.detail,'Add this to your Brief notes?');
  assert.equal(observed.topic_change,undefined);
  assert.deepEqual((await open()).personal.notes,[]);
  const confirm=await request('POST','/chat/topics/'+topic.thread_id+'/brief',token,{action:'confirm',job_id:observed.id,
    version:observed.topic_proposal.version,client_request_id:'topic-confirm-note',approved:true});
  assert.equal(confirm.statusCode,200,confirm.body);
  assert.deepEqual(confirm.json().topic_change,{action:'add_note',text:'Мира попросила демо'});
  assert.equal((await open()).personal.notes[0].text,'Мира попросила демо');
  const approved=(await thread()).items.at(-1);
  assert.equal(approved.topic_proposal.resolved,true);
  assert.deepEqual(approved.topic_change,confirm.json().topic_change);

  const declined=await send('Мира попросила ссылку','topic-suggest-link-note');
  const reject=await request('POST','/chat/topics/'+topic.thread_id+'/brief',token,{action:'confirm',job_id:declined.id,
    version:declined.topic_proposal.version,client_request_id:'topic-reject-note',approved:false});
  assert.equal(reject.statusCode,200,reject.body);
  assert.equal(reject.json().topic_change,undefined);
  assert.equal((await thread()).items.at(-1).topic_change,undefined);

  const marked=await send('Отметь, что мы поговорили','topic-mark-met');
  assert.deepEqual(marked.topic_change,{action:'mark',marked:true});
  assert.equal(marked.brief.answer.detail,'Marked.');
  assert.equal((await open()).personal.marked,true);
  const update=await send('Замени вопрос для знакомства на «Как команда собирает правки к прототипам?»','topic-update-opener');
  const change={action:'set_conversation',text:'Как команда собирает правки к прототипам?'};
  const polled=(await request('GET','/jobs/'+update.id,token)).json();
  assert.deepEqual(polled.result.topic_change,change);
  assert.equal(polled.result.personal.conversation,change.text);
  assert.equal((await open()).personal.conversation,change.text);

  await send('Замени вопрос для знакомства на «Что команда меняет после тестов?»','topic-update-opener-again');
  assert.equal((await open()).personal.conversation,'Что команда меняет после тестов?');
  assert.deepEqual((await thread()).items.find(item=>item.id===update.id).topic_change,change);

  const separate=await request('POST','/chat/turns',token,{
    message:'Help me prepare some questions',context:{brief_id:id},client_request_id:'topic-separate-chat'});
  assert.equal(separate.statusCode,202,separate.body);
  await runBeforehiOne(db,config);
  const history=async path=>{
    const result=await request('GET',path,token);
    assert.equal(result.statusCode,200,result.body);
    return result.json();
  };
  const firstPage=await history('/chat/history?limit=1');
  assert.deepEqual(firstPage.items.map(item=>item.thread_id),[separate.json().thread_id]);
  assert.equal(firstPage.items[0].title,separate.json().thread_title);
  const secondPage=await history('/chat/history?limit=1&cursor='+encodeURIComponent(firstPage.next_cursor));
  assert.deepEqual(secondPage.items.map(item=>item.thread_id),[topic.thread_id]);
  assert.equal(secondPage.items[0].title,'Mira Lee');
  assert.equal(secondPage.items[0].brief.id,id);
  assert.equal(secondPage.next_cursor,null);
  for(const item of [...firstPage.items,...secondPage.items]) {
    const reopened=await request('POST','/chat/topics/open',token,
      {ref:{kind:'thread',brief_id:item.brief.id,thread_id:item.thread_id},prepare:false});
    assert.equal(reopened.statusCode,200,reopened.body);
    assert.equal(reopened.json().thread_id,item.thread_id);
  }
  assert.ok((await thread()).items.length>3);
  assert.ok((await history('/history')).items.filter(item=>item.thread_id===topic.thread_id).length>3);
});

test('Telegram rejects expiry, tampering and replay, and does not cache an authenticated response', enabled, async () => {
  const valid = signedInit(101);
  assert.equal((await request('POST', '/auth/telegram', null, { initData: valid.replace('Synthetic', 'Tampered') })).statusCode, 401);
  assert.equal((await request('POST', '/auth/telegram', null, { initData: signedInit(101, 901) })).statusCode, 401);
  const accepted = await request('POST', '/auth/telegram', null, { initData: valid });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal(accepted.headers['cache-control'], 'private, no-store');
  assert.equal((await request('POST', '/auth/telegram', null, { initData: valid })).statusCode, 401);
});

test('pairing returns a link token, is atomically claimed, and protects tenant data', enabled, async () => {
  const [a, b, installed] = await Promise.all([telegram(201), telegram(202), api.inject({ method: 'POST', url: '/api/sessions' })]);
  const g2 = installed.json().token;
  const started = await request('POST', '/pairings', g2);
  assert.equal(started.statusCode, 201, started.body);
  const { code, link_token, pairing_id } = started.json();
  assert.match(link_token, /^[A-Za-z0-9_-]{20,}$/);
  assert.match(code, /^\d{8}$/);
  const results = await Promise.all([request('POST','/pairings/confirm',a,{link_token}),request('POST','/pairings/confirm',b,{code})]);
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
  const [, owner, other] = results[0].statusCode === 200 ? [0, a, b] : [1, b, a];
  assert.equal((await request('POST', '/pairings/confirm', owner, { link_token })).statusCode, 200);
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

test('pairing rejects invalid, expired, and superseded link tokens', enabled, async () => {
  const owner = await telegram(203);
  const installed = (await api.inject({ method: 'POST', url: '/api/sessions' })).json();
  const first = await request('POST', '/pairings', installed.token);
  assert.equal(first.statusCode, 201, first.body);
  const firstPair = first.json();
  const resumed=await request('POST','/pairings',installed.token,{resume:true});
  assert.equal(resumed.json().link_token,firstPair.link_token);
  assert.equal(resumed.json().code,firstPair.code);
  assert.equal((await request('POST', '/pairings/confirm', owner, { link_token: 'not-a-real-token' })).statusCode, 400);
  const forged=firstPair.link_token.slice(0,33)+'_'.repeat(22);
  assert.equal((await request('POST', '/pairings/confirm', owner, {link_token:forged})).statusCode,400);

  const second = await request('POST', '/pairings', installed.token);
  assert.equal(second.statusCode, 201, second.body);
  assert.equal((await request('POST', '/pairings/confirm', owner, { link_token: firstPair.link_token })).statusCode, 404);
  await db.query('UPDATE pairings SET expires_at=now()-interval \'1 second\' WHERE id=$1', [second.json().pairing_id]);
  const expired = await request('POST', '/pairings/confirm', owner, { link_token: second.json().link_token });
  assert.equal(expired.statusCode, 410, expired.body);
});

test('pairing requires legacy selection when the installation already has work', enabled, async () => {
  const owner = await telegram(204);
  const installed = (await api.inject({ method: 'POST', url: '/api/sessions' })).json();
  await request('GET','/session',installed.token);
  const existing=(await db.query('SELECT account_id FROM account_installations ai JOIN installations i ON i.id=ai.installation_id WHERE i.token_hash=$1',[digest(installed.token)])).rows[0].account_id;
  const brief = randomUUID();
  await db.query("INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,'legacy','Legacy',$3)", [brief, existing,
    { answer_id: brief, outcome: 'partial', hud: 'Legacy', detail: 'Existing work', evidence: [], missing: [] }]);

  const started = await request('POST', '/pairings', installed.token);
  assert.equal(started.statusCode, 201, started.body);
  const confirmed = await request('POST', '/pairings/confirm', owner, { link_token: started.json().link_token });
  assert.equal(confirmed.statusCode, 409, confirmed.body);
  assert.equal(confirmed.json().status, 'legacy_selection_required');
  assert.ok(confirmed.json().snapshot.briefs >= 1);
  const resumed=await request('POST','/pairings',installed.token,{resume:true});
  assert.equal(resumed.json().status,'legacy_selection_required');
  assert.equal(resumed.json().snapshot.revision,confirmed.json().snapshot.revision);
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

test('authenticated installations can complete calendar and private GitHub OAuth callbacks', enabled, async t => {
  const installed = await api.inject({method:'POST',url:'/api/sessions'});
  assert.equal(installed.statusCode, 201, installed.body);
  const token = installed.json().token;
  const calendar = await request('GET', '/calendar/connect', token);
  assert.equal(calendar.statusCode, 200, calendar.body);
  const calendarUrl = new URL(calendar.json().authorization_url);
  const calendarCallback = await request('GET', '/calendar/callback?' + new URLSearchParams({
    state: calendarUrl.searchParams.get('state'), code: 'installation-calendar-code',
  }), undefined);
  assert.equal(calendarCallback.statusCode, 200, calendarCallback.body);
  assert.equal((await request('GET', '/connections', token)).json().items[0].provider, 'google_calendar');

  const privateRedirect = config.origin + prefix + '/profile/github-private/callback';
  const privateConfig = {...config, githubAppSlug:'beforehi-install-test', githubAppClientId:'client',
    githubAppClientSecret:'secret', githubAppRedirectUri:privateRedirect,
    fetcher: async input => {
      const url = new URL(input);
      if (url.hostname === 'github.com') return Response.json({access_token:'private-install-token'});
      if (url.hostname === 'api.github.com' && url.pathname === '/user') return Response.json({id:99101,login:'InstallUser'});
      if (url.hostname === 'api.github.com' && url.pathname === '/user/installations') return Response.json({installations:[]});
      throw new Error('unexpected fixture request '+url.href);
    }};
  const privateApi = await buildApi(db, async () => '', privateConfig);
  t.after(() => privateApi.close());
  const connect = await privateApi.inject({method:'POST',url:prefix+'/profile/github-private/connect',headers:{authorization:'Bearer '+token},payload:{}});
  assert.equal(connect.statusCode, 200, connect.body);
  const privateUrl = new URL(connect.json().authorization_url);
  const callback = await privateApi.inject({method:'GET',url:prefix+'/profile/github-private/callback?'+new URLSearchParams({state:privateUrl.searchParams.get('state'),code:'private-code'})});
  assert.equal(callback.statusCode, 200, callback.body);
  assert.equal((await privateApi.inject({method:'GET',url:prefix+'/profile/setup',headers:{authorization:'Bearer '+token}})).json().github_private_login,'InstallUser');
  const second = await privateApi.inject({method:'POST',url:prefix+'/profile/github-private/connect',headers:{authorization:'Bearer '+token},payload:{}});
  const pendingState=new URL(second.json().authorization_url).searchParams.get('state');
  const account=(await request('GET','/connections',token)).json().items[0];
  assert.equal((await request('DELETE','/connections/'+account.id,token)).statusCode,204);
  const reassigned=randomUUID();
  await db.query('INSERT INTO accounts(id) VALUES($1)',[reassigned]);
  await db.query('UPDATE account_installations SET account_id=$2 WHERE installation_id=(SELECT id FROM installations WHERE token_hash=$1)',[digest(token),reassigned]);
  const refused = await privateApi.inject({method:'GET',url:prefix+'/profile/github-private/callback?'+new URLSearchParams({state:pendingState,code:'private-code'})});
  assert.equal(refused.statusCode, 400);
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
  const {committed}=(await db.query('SELECT COALESCE(sum(coalesce(actual,reserved_max)),0)::int AS committed FROM spend_entries')).rows[0];
  const limits={total:committed+300000,development:committed+300000,judging:0};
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
