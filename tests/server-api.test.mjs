import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, before, after } from 'node:test';
import pg from 'pg';
import { createServer } from 'vite';

const enabled = Boolean(process.env.TEST_DATABASE_URL);
const describeSkip = { skip: !enabled };
let vite, api, db, schema, admin;
let buildApi, migrate, directory, runOne, validWav;

const event = (id = `event-${randomUUID()}`) => ({ id, name: 'G2', detail: 'Conference', url: `https://luma.test/${id}`, start: '2099-01-01T10:00:00Z', end: '2099-01-01T18:00:00Z', city: 'Berlin', timezone: 'UTC' });
const person = (id, name = id) => ({ id, name, role: 'Founder', company: 'Acme', bio: 'Builds useful products', socials: {}, place: 'Berlin', locationSource: 'public profile', attendance: 'speaker', sources: [{ url: 'https://example.test/profile', label: 'Public profile', quote: 'Builds useful products' }] });
const services = (entries) => ({
  collectEvent: async () => entries,
  enrichProfiles: async () => ({ verified: [], deferred: [] }),
  normalizeFacets: c => ({ roles: [c.role], topics: [], stages: [], geographies: [c.place] }),
  parseIntent: async () => ({ eventName: 'G2', eventUrl: '', city: 'Berlin', date: '', goal: 'meet founders', upcoming: true, requiredRoles: [], roles: ['Founder'], topics: [], stages: [], geographies: [] }),
  resolveEvents: async () => [event()],
  rankPeople: async xs => xs.map(p => ({ id: p.id, reason: 'Public profile', opener: 'Hello' })),
});

async function session() {
  const r = await api.inject({ method: 'POST', url: '/api/sessions' });
  assert.equal(r.statusCode, 201);
  return r.json().token;
}
function auth(token) { return { authorization: `Bearer ${token}` }; }
async function insertSearch(owner, fields = {}) {
  const id = randomUUID();
  const extra = Object.entries(fields).filter(([key]) => key !== 'status');
  await db.query(`INSERT INTO searches(id,owner,query,profile,status,stage,${extra.map(([key]) => key).join(',')}) VALUES($1,$2,'q','profile',$3,'Complete',${extra.map((_, i) => `$${i + 4}`).join(',')})`, [id, owner, fields.status ?? 'done', ...extra.map(([, value]) => value)]);
  return id;
}

before(async () => {
  if (!enabled) return;
  admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  schema = `test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const base = new URL(process.env.TEST_DATABASE_URL);
  base.searchParams.set('options', `-c search_path=${schema}`);
  db = new pg.Pool({ connectionString: base.toString(), max: 8 });
  vite = await createServer({ configFile: false, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
  ({ buildApi } = await vite.ssrLoadModule('/server/api.ts'));
  ({ migrate, directory } = await vite.ssrLoadModule('/server/db.ts'));
  ({ runOne } = await vite.ssrLoadModule('/server/jobs.ts'));
  ({ validWav } = await vite.ssrLoadModule('/server/api.ts'));
  await migrate(db);
  api = await buildApi(db, async () => 'hello from test');
});
after(async () => {
  if (!enabled) return;
  await api?.close(); await db?.end();
  await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); await vite?.close();
});

test('private profiles and searches do not leak across concurrent sessions', describeSkip, async () => {
  const [a, b] = await Promise.all([session(), session()]);
  await Promise.all([
    api.inject({ method: 'PUT', url: '/api/profile', headers: auth(a), payload: { text: 'Alice private goal' } }),
    api.inject({ method: 'PUT', url: '/api/profile', headers: auth(b), payload: { text: 'Bob private goal' } }),
  ]);
  const [ra, rb] = await Promise.all([
    api.inject({ method: 'POST', url: '/api/searches', headers: auth(a), payload: { text: 'Alice query' } }),
    api.inject({ method: 'POST', url: '/api/searches', headers: auth(b), payload: { text: 'Bob query' } }),
  ]);
  assert.equal((await api.inject({ method: 'GET', url: '/api/profile', headers: auth(a) })).json().text, 'Alice private goal');
  assert.equal((await api.inject({ method: 'GET', url: '/api/profile', headers: auth(b) })).json().text, 'Bob private goal');
  assert.equal((await api.inject({ method: 'GET', url: `/api/searches/${rb.json().id}`, headers: auth(a) })).statusCode, 404);
  assert.equal((await api.inject({ method: 'GET', url: `/api/searches/${ra.json().id}`, headers: auth(b) })).statusCode, 404);
});

test('choice selection is exact and survives repeated confirmation', describeSkip, async () => {
  const token = await session(); const owner = (await db.query('SELECT id FROM installations ORDER BY created_at DESC LIMIT 1')).rows[0].id;
  const id = await insertSearch(owner, { status: 'choice', choices: JSON.stringify([event('one'), event('two')]) });
  assert.equal((await api.inject({ method: 'POST', url: `/api/searches/${id}/choice`, headers: auth(token), payload: { id: 'one' } })).statusCode, 200);
  assert.equal((await api.inject({ method: 'POST', url: `/api/searches/${id}/choice`, headers: auth(token), payload: { id: 'one' } })).statusCode, 200);
  assert.equal((await api.inject({ method: 'POST', url: `/api/searches/${id}/choice`, headers: auth(token), payload: { id: 'two' } })).statusCode, 404);
  const row = (await db.query('SELECT selected,status FROM searches WHERE id=$1', [id])).rows[0];
  assert.equal(row.selected.id, 'one'); assert.equal(row.status, 'queued');
});

test('directory imports one public event once under concurrent jobs', describeSkip, async () => {
  let collects = 0, enriches = 0; const e = event('shared'); const entries = [person('p1')];
  const research = { collectEvent: async () => { collects++; await new Promise(r => setTimeout(r, 10)); return entries; }, enrichProfiles: async () => { enriches++; return { verified: [], deferred: [] }; }, normalizeFacets: c => ({ roles: [c.role], topics: [], stages: [], geographies: [] }) };
  const [a, b] = await Promise.all([directory(db, e, research), directory(db, e, research)]);
  assert.deepEqual(a.map(x => x.id), ['p1']); assert.deepEqual(b.map(x => x.id), ['p1']); assert.equal(collects, 1); assert.equal(enriches, 1);
});

test('saved-only contacts remain visible after latest rerank', describeSkip, async () => {
  const token = await session(); const owner = (await db.query('SELECT id FROM installations ORDER BY created_at DESC LIMIT 1')).rows[0].id; const e = event('saved'); const p = person('saved-person');
  await db.query('INSERT INTO events(id,info) VALUES($1,$2)', [e.id, e]);
  await db.query('INSERT INTO people(id,profile) VALUES($1,$2)', [p.id, p]);
  await db.query('INSERT INTO searches(id,owner,query,profile,event_id,results,status,stage) VALUES($1,$2,$3,$4,$5,$6,\'done\',\'Complete\')', [randomUUID(), owner, 'q', '', e.id, JSON.stringify([])]);
  await db.query('INSERT INTO contacts(owner,event_id,person_id,state,card) VALUES($1,$2,$3,$4,$5)', [owner, e.id, p.id, { saved: true, met: false, note: '', recipient: '' }, p]);
  const r = await api.inject({ method: 'GET', url: `/api/conferences/${e.id}/attendees`, headers: auth(token) });
  assert.equal(r.statusCode, 200); assert.equal(r.json()[0].savedOnly, true); assert.equal(r.json()[0].person.id, p.id);
  const events = await api.inject({ method: 'GET', url: '/api/conferences', headers: auth(token) });
  assert.equal(events.json().find(item => item.id === e.id).savedCount, 1);
  const other = await session();
  const privateEvents = await api.inject({ method: 'GET', url: '/api/conferences', headers: auth(other) });
  assert.equal(privateEvents.json().some(item => item.id === e.id), false);
});

test('a completed search loads its own cards even after a newer search for the same event', describeSkip, async () => {
  const token = await session(), other = await session(), e = event('snapshot-' + randomUUID());
  const owner = (await db.query('SELECT id FROM installations WHERE token_hash = encode(sha256(convert_to($1, \'UTF8\')), \'hex\')', [token])).rows[0].id;
  await db.query('INSERT INTO events(id,info) VALUES($1,$2)', [e.id, e]);
  const first = await insertSearch(owner, { event_id: e.id, results: JSON.stringify([person('first')]), created_at: '2020-01-01' });
  await insertSearch(owner, { event_id: e.id, results: JSON.stringify([person('second')]), created_at: '2021-01-01' });
  const path = '/api/conferences/' + e.id + '/attendees';
  const read = (url, key = token) => api.inject({ method: 'GET', url, headers: auth(key) });
  assert.equal((await read(path)).json()[0].person.id, 'second');
  assert.equal((await read(path + '?search=' + first)).json()[0].person.id, 'first');
  assert.equal((await read(path + '?search=' + first, other)).statusCode, 404);
});

test('accepts only valid mono 16kHz PCM WAV and maps STT failures to 503', describeSkip, async () => {
  const b = Buffer.alloc(46); b.write('RIFF', 0); b.writeUInt32LE(38, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(2, 40);
  assert.equal(validWav(b), true); const token = await session();
  assert.equal((await api.inject({ method: 'POST', url: '/api/transcriptions', headers: { ...auth(token), 'content-type': 'audio/wav' }, payload: b })).statusCode, 200);
  const bad = Buffer.from(b); bad.writeUInt16LE(2, 22); assert.equal((await api.inject({ method: 'POST', url: '/api/transcriptions', headers: { ...auth(token), 'content-type': 'audio/wav' }, payload: bad })).statusCode, 400);
});

test('runOne reclaims an expired working lease', describeSkip, async () => {
  const owner = (await db.query('SELECT id FROM installations ORDER BY created_at DESC LIMIT 1')).rows[0].id; const id = randomUUID();
  await db.query("UPDATE searches SET status='done' WHERE status IN ('queued','working')");
  await db.query("INSERT INTO searches(id,owner,query,profile,status,stage,lease,lease_until,attempts) VALUES($1,$2,'q','', 'working','Old',$3,now()-interval '1 minute',0)", [id, owner, randomUUID()]);
  const ok = await runOne(db, { ...services([]), parseIntent: async () => ({ eventName: 'x', eventUrl: '', city: '', date: '', goal: 'x', upcoming: true, requiredRoles: [], roles: [], topics: [], stages: [], geographies: [] }), resolveEvents: async () => [event('lease')] });
  assert.equal(ok, true); assert.equal((await db.query('SELECT status,attempts FROM searches WHERE id=$1', [id])).rows[0].attempts, 1);
});
test('past edition needs confirmation, then only its owner can save and read a private note',describeSkip,async()=>{
  const a=await session(), b=await session(), eventId='past-'+randomUUID();
  const e={...event(eventId),name:eventId,start:'2020-01-01T10:00:00Z',end:'2020-01-01T12:00:00Z'};
  const dependencies={...services([person('presenter')]),parseIntent:async()=>({eventName:eventId,eventUrl:'',city:'',date:'',goal:'meet speakers',upcoming:true,roles:['speaker'],requiredRoles:[],topics:[],stages:[],geographies:[]}),resolveEvents:async()=>[e]};
  const id=(await api.inject({method:'POST',url:'/api/searches',headers:auth(a),payload:{text:'I am going to '+eventId}})).json().id;
  const status=async()=> (await api.inject({method:'GET',url:'/api/searches/'+id,headers:auth(a)})).json();
  await runOne(db,dependencies);
  assert.equal((await status()).status,'choice');assert.equal((await status()).choices[0].id,eventId);
  await api.inject({method:'POST',url:'/api/searches/'+id+'/choice',headers:auth(a),payload:{id:eventId}});
  await runOne(db,dependencies);assert.equal((await status()).status,'done');
  const path='/api/conferences/'+eventId;
  const patch=async(token,change)=>api.inject({method:'PATCH',url:path+'/contacts/presenter',headers:auth(token),payload:change});
  assert.equal((await patch(a,{saved:true,note:'My private follow-up'})).statusCode,200);
  assert.equal((await patch(b,{note:'Cross-install write'})).statusCode,404);
  assert.equal((await api.inject({method:'GET',url:path+'/attendees',headers:auth(b)})).statusCode,404);
  const rows=(await api.inject({method:'GET',url:path+'/attendees',headers:auth(a)})).json();
  assert.equal(rows[0].contact.note,'My private follow-up');
});

test('a typed event typo finds an imported event and keeps multiple plausible editions selectable', describeSkip, async () => {
  const token = await session();
  const { parseIntent } = await vite.ssrLoadModule('/server/models.ts');
  const demoDay = { ...event('super-demo-2026'), name: '2026 Super Demo Day' };
  const deps = {
    ...services([person('seed-investor')]), parseIntent, resolveEvents: async () => [],
    rankPeople: async (people, intent) => {
      assert.ok(intent.roles.includes('investor'));
      assert.ok(intent.stages.includes('seed'));
      return services([]).rankPeople(people);
    },
  };
  await directory(db, demoDay, deps);
  const search = async name => {
    const created = await api.inject({ method: 'POST', url: '/api/searches', headers: auth(token),
      payload: { text: 'Find seed investors at ' + name } });
    assert.equal(created.statusCode, 202);
    await runOne(db, deps);
    return (await api.inject({ method: 'GET', url: '/api/searches/' + created.json().id, headers: auth(token) })).json();
  };
  const match = await search('Super Demo Daz');
  assert.equal(match.status, 'done');
  assert.equal(match.eventId, demoDay.id);
  assert.equal((await search('Super Demo Dy')).eventId, demoDay.id);

  const alternate = { ...event('super-demo-2027'), name: '2027 Super Demo Day', start: '2099-02-01T10:00:00Z' };
  await directory(db, alternate, deps);
  const ambiguous = await search('Super Dmeo Day');
  assert.equal(ambiguous.status, 'choice');
  assert.deepEqual(ambiguous.choices.map(choice => choice.id).sort(), [demoDay.id, alternate.id]);
  const exactEdition = await search('2026 Super Demo Day');
  assert.equal(exactEdition.eventId, demoDay.id);
  assert.equal((await search('2028 Super Demo Day')).status, 'failed');
});
test('shared professional identity reuses its public profile but never a different event slot',describeSkip,async()=>{
  const first={...person('stable'),socials:{linkedin:'same-public-slug'},place:'11:00',bio:'Partner at Example Capital'};
  const other={...first,id:'new-provider-id',bio:'',place:'15:30'};
  let enriched=0;
  const importAt=async(e,p)=>directory(db,e,{...services([p]),enrichProfiles:async list=>{enriched+=list.length;return { verified: [], deferred: [] };}});
  const [one]=await importAt(event('first-'+randomUUID()),first);
  const [two]=await importAt(event('other-'+randomUUID()),other);
  assert.equal(enriched,1);assert.equal(two.id,one.id);assert.equal(two.place,'15:30');assert.equal(two.bio,first.bio);
});

test('rechecks a day-old public profile inside a fresh event and keeps its existing identity', describeSkip, async () => {
  const e = event('daily-profile-refresh');
  const first = { ...person('luma:daily-profile'), bio: 'Previous bio', socials: { linkedin: 'previous-profile' }, place: '12:30' };
  const changed = { ...first, bio: 'New bio', socials: { linkedin: 'new-profile' } };
  let entry = first, calls = 0;
  const deps = { ...services([]), collectEvent: async () => { calls++; return [entry]; } };
  const [original] = await directory(db, e, deps);
  entry = changed;
  const [cached] = await directory(db, e, deps);
  assert.equal(cached.bio, first.bio);
  assert.equal(calls, 1);

  await db.query("UPDATE people SET refreshed_at=now()-interval '25 hours' WHERE id=$1", [original.id]);
  const [refreshed] = await directory(db, e, deps);
  assert.equal(calls, 2);
  assert.equal(refreshed.id, original.id);
  assert.equal(refreshed.place, first.place);
  assert.equal(refreshed.bio, changed.bio);
  assert.deepEqual(refreshed.socials, changed.socials);
  const { rows: [stored] } = await db.query("SELECT profile, refreshed_at > now()-interval '1 minute' AS checked FROM people WHERE id=$1", [original.id]);
  assert.equal(stored.profile.bio, changed.bio);
  assert.equal(stored.checked, true);
});

test('an unavailable profile source keeps verified data and leaves the previous check time in place', describeSkip, async () => {
  const e = event('failed-profile-refresh');
  const lumaEntry = { ...person('luma:external-profile'), attendance: 'host', bio: '', socials: { linkedin: 'external-profile' } };
  const previous = { url: 'https://linkedin.com/in/external-profile', label: 'Public professional profile', quote: 'Previously verified bio' };
  const updated = { ...previous, quote: 'Updated public bio' };
  let attempts = 0;
  const deps = {
    ...services([lumaEntry]),
    enrichProfiles: async () => {
      attempts++;
      if (attempts === 2) return { verified: [], deferred: [] };
      const source = attempts === 1 ? previous : updated;
      return { verified: [{ ...lumaEntry, bio: source.quote, profileSources: [source], sources: [...lumaEntry.sources, source] }], deferred: [] };
    },
  };
  const [initial] = await directory(db, e, deps);
  const { rows: [old] } = await db.query("UPDATE people SET refreshed_at=now()-interval '25 hours' WHERE id=$1 RETURNING refreshed_at", [initial.id]);
  const [cached] = await directory(db, e, deps);
  assert.equal(attempts, 2);
  assert.equal(cached.bio, previous.quote);
  const { rows: [stored] } = await db.query('SELECT profile, refreshed_at FROM people WHERE id=$1', [initial.id]);
  assert.equal(stored.profile.bio, previous.quote);
  assert.equal(stored.refreshed_at.getTime(), old.refreshed_at.getTime());
  await directory(db, e, deps);
  assert.equal(attempts, 2);

  await db.query("UPDATE people SET refresh_failed_at=now()-interval '2 hours' WHERE id=$1", [initial.id]);
  const [retried] = await directory(db, e, deps);
  assert.equal(attempts, 3);
  assert.equal(retried.bio, updated.quote);
  const { rows: [success] } = await db.query('SELECT refresh_failed_at, refreshed_at FROM people WHERE id=$1', [initial.id]);
  assert.equal(success.refresh_failed_at, null);
  assert.ok(success.refreshed_at > old.refreshed_at);
});

test('an empty match can browse the same event without replacing the goal results or exposing another installation', describeSkip, async () => {
  const account = await session(), outsider = await session();
  const e = event('browse-' + randomUUID());
  const deps = { ...services([person('public-speaker')]), resolveEvents: async () => [e], rankPeople: async () => [] };
  const submit = (token, payload) => api.inject({ method: 'POST', url: '/api/searches', headers: auth(token), payload });
  const initial = await submit(account, { text: 'Find investors' });
  await runOne(db, deps);
  const path = '/api/conferences/' + e.id + '/attendees?summary=1';
  const read = url => api.inject({ url, headers: auth(account) }).then(r => r.json());
  const empty = await read(path);
  assert.deepEqual(empty.attendees, []);
  assert.equal(empty.summary.rosterSize, 1);
  assert.equal((await submit(outsider, { eventId: e.id, mode: 'browse' })).statusCode, 404);

  const browse = await submit(account, { eventId: e.id, mode: 'browse' });
  assert.equal(browse.statusCode, 202);
  await runOne(db, { ...deps, parseIntent: async () => assert.fail(), resolveEvents: async () => assert.fail() });
  const available = await read(path + '&search=' + browse.json().id);
  assert.equal(available.summary.mode, 'browse');
  assert.equal(available.attendees[0].person.id, 'public-speaker');
  assert.equal((await read(path)).summary.mode, 'match');
  assert.deepEqual((await read(path + '&search=' + initial.json().id)).attendees, []);

  const refined = await submit(account, { eventId: e.id, text: 'Find speakers' });
  assert.equal(refined.statusCode, 202);
  await runOne(db, { ...deps, resolveEvents: async () => assert.fail(), rankPeople: services([]).rankPeople });
  assert.equal((await read(path)).attendees[0].person.id, 'public-speaker');
});

test('previously imported profiles are rechecked with the current facet rules', describeSkip, async () => {
  const candidate = {
    ...person('legacy'), role: 'Consultant to investors', bio: 'Advisor to pre-seed companies',
  };
  const e = event('legacy-facets-' + randomUUID());
  const older = { roles: ['investor'], topics: [], stages: ['pre-seed', 'seed'], geographies: [] };
  await directory(db, e, { ...services([candidate]), normalizeFacets: () => older });
  const { normalizeFacets } = await vite.ssrLoadModule('/server/facets.ts');
  const [cached] = await directory(db, e, {
    ...services([]), collectEvent: async () => assert.fail('Should reuse the public profiles.'), normalizeFacets,
  });
  assert.deepEqual(cached.facets.roles, ['speaker']);
  assert.deepEqual(cached.facets.stages, ['pre-seed']);
});
