import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { buildApi } from '../server/api.ts';
import { migrate, digest } from '../server/db.ts';

const databaseUrl = process.env.TEST_DATABASE_URL;
const enabled = { skip: !databaseUrl };
const botToken = '123456:synthetic-test-secret';
let admin, db, api, schema;

before(async () => {
  if (!databaseUrl) return;
  schema = 'test_' + randomUUID().replaceAll('-', '');
  admin = new pg.Pool({ connectionString: databaseUrl });
  await admin.query('CREATE SCHEMA ' + schema);
  const url = new URL(databaseUrl); url.searchParams.set('options', '-c search_path=' + schema);
  db = new pg.Pool({ connectionString: url.toString() });
  await migrate(db);
  api = await buildApi(db, async () => 'synthetic', { botToken, origin: 'https://app.example.test' });
});
after(async () => {
  await api?.close(); await db?.end();
  if (admin) { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); await admin.end(); }
});

function signedInit(user) {
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: randomUUID(),
    user: JSON.stringify({ id: user, first_name: 'Synthetic' }) });
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const check = [...params].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => k + '=' + v).join('\n');
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}
const req = (method, path, token, payload) => api.inject({ method, url: '/api/v1' + path,
  headers: token ? { authorization: 'Bearer ' + token } : {}, payload });
async function telegram(user, initData = signedInit(user)) {
  const r = await req('POST', '/auth/telegram', null, { initData });
  assert.equal(r.statusCode, 200, r.body); return r.json().token;
}

test('Telegram account deletion purges only its data and requires a one-shot restart', enabled, async () => {
  const ownerInitData = signedInit(990001);
  const ownerToken = await telegram(990001, ownerInitData), otherToken = await telegram(990002);
  const owner = (await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1', [990001])).rows[0].id;
  const other = (await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1', [990002])).rows[0].id;
  const secondSession = await telegram(990001);
  await db.query("UPDATE accounts SET onboarding_step='goal' WHERE id=$1", [owner]);
  await db.query('INSERT INTO profile_sources(id,owner,provider,url,label) VALUES($1,$2,\'website\',\'https://owner.test\',\'Owner\')', [randomUUID(), owner]);
  const brief = randomUUID();
  await db.query('INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,\'owner\',\'Owner\',$3)', [brief, owner, { answer_id: brief }]);
  await db.query('INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,\'other\',\'Other\',$3)', [randomUUID(), other, { answer_id: 'other' }]);
  await db.query('INSERT INTO claims(id,scope_key,subject,predicate,value,stable_key) VALUES($1,$2,\'owner\',\'role\',\'private\',\'owner-role\')', [randomUUID(), 'owner:' + owner + ':source:calendar']);
  assert.equal((await req('DELETE', '/account', ownerToken, { confirm: false })).statusCode, 400);
  const glassesToken = randomBytes(32).toString('base64url');
  const installation = randomUUID();
  await db.query('INSERT INTO installations(id,token_hash) VALUES($1,$2)', [installation, digest(glassesToken)]);
  await db.query('INSERT INTO account_installations(installation_id,account_id) VALUES($1,$2)', [installation, owner]);
  const thread = randomUUID(), connection = randomUUID(), job = randomUUID();
  await db.query("INSERT INTO connections(id,owner,provider,credential) VALUES($1,$2,'google_calendar','test-credential')", [connection, owner]);
  await db.query("INSERT INTO meetings(id,owner,connection_id,external_id,title,starts_at,ends_at) VALUES($1,$2,$3,'m1','Private meeting',now(),now())", [randomUUID(), owner, connection]);
  await db.query("INSERT INTO threads(id,owner,brief_id) VALUES($1,$2,$3)", [thread, owner, brief]);
  await db.query("INSERT INTO turns(id,thread_id,brief_id,question,channel) VALUES($1,$2,$3,'Private conversation','telegram')", [randomUUID(), thread, brief]);
  await db.query("INSERT INTO bookmarks(id,owner,brief_id) VALUES($1,$2,$3)", [randomUUID(), owner, brief]);
  await db.query("INSERT INTO topic_personal(owner,topic_kind,topic_key) VALUES($1,'brief',$2)", [owner, brief]);
  await db.query("INSERT INTO topic_notes(id,owner,topic_kind,topic_key,text) VALUES($1,$2,'brief',$3,'Personal note')", [randomUUID(), owner, brief]);
  await db.query("INSERT INTO memory_overrides(owner,fact_id,replacement) VALUES($1,'project','Private project')", [owner]);
  await db.query("INSERT INTO github_private_oauth VALUES($1,42,'test-user','test-credential')", [owner]);
  await db.query("INSERT INTO work_jobs(id,owner,kind,input_key,input) VALUES($1,$2,'brief','first','{}')", [job, owner]);
  await db.query("INSERT INTO telegram_chats(user_id,chat_id) VALUES(990001,990001),(990002,990002)");
  const usage = ['voice:account:'+owner, 'pairing:attempt:'+owner+':1', 'search:'+installation];
  await db.query("INSERT INTO usage_buckets SELECT unnest($1::text[]),1,now()+interval '1 hour'", [usage]);
  assert.equal((await req('DELETE', '/account', glassesToken, { confirm: false })).statusCode, 400);
  const deleted = await req('DELETE', '/account', ownerToken, { confirm: true });
  assert.equal(deleted.statusCode, 200, deleted.body);
  const { restart_token: restart } = deleted.json();
  assert.equal(typeof restart, 'string');
  const deletion = await req('DELETE', '/account', ownerToken, { confirm: true });
  assert.equal(deletion.statusCode, 401, deletion.body);
  const accounts = await db.query('SELECT id,telegram_user_id FROM accounts ORDER BY telegram_user_id');
  assert.deepEqual(accounts.rows, [{ id: other, telegram_user_id: '990002' }]);
  for (const table of ['briefs','threads','topic_notes','memory_overrides','bookmarks','connections','meetings','profile_sources','github_private_oauth','work_jobs']) {
    assert.equal((await db.query('SELECT 1 FROM '+table+' WHERE owner=$1', [owner])).rowCount, 0, table);
  }
  assert.equal((await db.query("SELECT 1 FROM claims WHERE scope_key=$1", ['owner:'+owner+':source:calendar'])).rowCount,0);
  assert.deepEqual((await db.query('SELECT user_id FROM telegram_chats')).rows, [{ user_id: '990002' }]);
  assert.equal((await db.query("SELECT 1 FROM usage_buckets WHERE key=ANY($1::text[])",[usage])).rowCount,0);
  assert.equal((await db.query('SELECT 1 FROM briefs WHERE owner=$1', [other])).rowCount,1);
  assert.equal((await req('GET', '/session', secondSession)).statusCode, 401);
  assert.equal((await req('GET', '/session', glassesToken)).statusCode, 401);
  assert.equal((await req('GET', '/session', otherToken)).statusCode, 200);
  assert.equal((await req('GET', '/session', ownerToken)).statusCode, 401);
  assert.equal((await req('POST', '/auth/telegram', null, {initData:ownerInitData})).statusCode, 401);
  const restarted = await req('POST', '/auth/telegram/restart', null, { restart_token: restart });
  assert.equal(restarted.statusCode, 200, restarted.body);
  const freshToken = restarted.json().token;
  const freshOwner = (await db.query('SELECT id FROM accounts WHERE telegram_user_id=$1', [990001])).rows[0];
  assert.notEqual(freshOwner.id,owner);
  assert.equal((await req('GET', '/profile/setup', freshToken)).json().step, 'calendar');
  assert.equal((await req('POST', '/auth/telegram/restart', null, { restart_token: restart })).statusCode, 401);
});

test('a restart ticket cannot open an account created by a later Telegram launch', enabled, async () => {
  const token = await telegram(990003);
  const deletion = await req('DELETE','/account',token,{confirm:true});
  const ticket = deletion.json().restart_token;
  assert.equal(typeof ticket,'string');
  const fresh = await telegram(990003);
  assert.equal((await req('POST','/auth/telegram/restart',null,{restart_token:ticket})).statusCode,401);
  assert.equal((await req('GET','/session',fresh)).statusCode,200);
});

test('a standalone installation can erase its account and start fresh without Telegram', enabled, async () => {
  const install = async () => (await api.inject({ method: 'POST', url: '/api/sessions' })).json().token;
  const token = await install(), other = await install();
  assert.equal((await req('GET', '/session', token)).statusCode, 200);
  const owner = (await db.query(`SELECT account_id FROM account_installations ai
    JOIN installations i ON i.id=ai.installation_id WHERE i.token_hash=$1`, [digest(token)])).rows[0].account_id;
  await db.query("UPDATE accounts SET onboarding_step='done' WHERE id=$1", [owner]);
  const deleted = await req('DELETE', '/account', token, { confirm: true });
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.deepEqual(deleted.json(), { deleted: true });
  assert.equal((await db.query('SELECT id FROM accounts WHERE id=$1', [owner])).rowCount, 0);
  assert.equal((await req('GET', '/session', token)).statusCode, 401);
  assert.equal((await req('GET', '/session', other)).statusCode, 200);
  const restarted = await install();
  assert.equal((await req('GET', '/profile/setup', restarted)).json().step, 'calendar');
});
