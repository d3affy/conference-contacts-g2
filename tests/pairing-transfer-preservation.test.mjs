import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import pg from 'pg';
import {buildApi} from '../server/api.ts';
import {digest, migrate} from '../server/db.ts';
import {authenticate} from '../server/accounts.ts';
import {startPairing, confirmPairing, chooseTransfer} from '../server/pairing.ts';
import {seal,unseal} from '../server/secret-box.ts';

const enabled={skip:!process.env.TEST_DATABASE_URL};
let admin,db,api,schema;
const encryptionKey=randomBytes(32).toString('base64url');
before(async()=>{
  if(enabled.skip)return;
  const url=new URL(process.env.TEST_DATABASE_URL);
  admin=new pg.Pool({connectionString:url.href});
  schema='test_pairing_'+randomUUID().replaceAll('-','');
  await admin.query('CREATE SCHEMA '+schema);
  url.searchParams.set('options','-c search_path='+schema);
  db=new pg.Pool({connectionString:url.href});
  await migrate(db);
  api=await buildApi(db,async()=> '',{encryptionKey});
});
after(async()=>{
  await api?.close();
  await db?.end();
  if(admin){
    await admin.query('DROP SCHEMA '+schema+' CASCADE');
    await admin.end();
  }
});

test('linking preserves standalone OAuth credentials, sources, hidden profile facts, notes and evidence',enabled,async()=>{
  const glass=(await api.inject({method:'POST',url:'/api/sessions'})).json();
  const g=await authenticate(db,'Bearer '+glass.token);
  const phoneAccount=randomUUID(), phoneToken=randomBytes(32).toString('base64url');
  await db.query('INSERT INTO accounts(id,telegram_user_id) VALUES($1,$2)',[phoneAccount,9110001]);
  await db.query('INSERT INTO telegram_sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval \'1 day\')',[digest(phoneToken),phoneAccount]);
  const p=await authenticate(db,'Bearer '+phoneToken);
  const source=randomUUID(), connection=randomUUID(), topic=randomUUID(), observation=randomUUID(), claim=randomUUID();
  await db.query("INSERT INTO connections(id,owner,provider,credential) VALUES($1,$2,'google_calendar',$3)",[connection,g.account,seal('google-refresh-token',g.account+':'+connection,encryptionKey)]);
  await db.query("INSERT INTO github_private_oauth(owner,github_id,login,credential) VALUES($1,42,'standalone-user',$2)",[g.account,seal('github-refresh-token','github-app:'+g.account,encryptionKey)]);
  const canonical=randomUUID();
  await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,summary) VALUES
    ($1,$2,'website','https://standalone.example','Standalone','Designer'),
    ($3,$4,'website','https://standalone.example','Standalone','Designer')`,[source,g.account,canonical,phoneAccount]);
  await db.query('INSERT INTO memory_overrides(owner,fact_id,replacement) VALUES($1,$2,NULL)',[g.account,digest(source+'/profile//Designer')]);
  await db.query("INSERT INTO topic_personal(owner,topic_kind,topic_key,marked) VALUES($1,'event',$2,true)",[g.account,topic]);
  await db.query("INSERT INTO topic_notes(id,owner,topic_kind,topic_key,text) VALUES($1,$2,'event',$3,'Keep this note')",[randomUUID(),g.account,topic]);
  await db.query("INSERT INTO source_observations(id,scope_key,owner,source_key,url,issuer,observed_at,excerpt) VALUES($1,$2,$3,'standalone','https://standalone.example','test',now(),'evidence')",[observation,'owner:'+g.account,g.account]);
  await db.query("INSERT INTO claims(id,scope_key,subject,predicate,value,stable_key) VALUES($1,$2,'standalone','role','builder','role')",[claim,'owner:'+g.account]);
  const pair=await startPairing(db,g,'regression-secret'); const pending=await confirmPairing(db,p,pair.code,'regression-secret');
  assert.equal(pending.status,'legacy_selection_required');
  await chooseTransfer(db,g,pair.pairing_id,'transfer_all',pending.snapshot.revision,{encryptionKey});
  assert.equal((await chooseTransfer(db,p,pair.pairing_id,'transfer_all',pending.snapshot.revision,{encryptionKey})).status,'linked');
  const calendar=(await db.query('SELECT credential FROM connections WHERE owner=$1 AND id=$2',[phoneAccount,connection])).rows[0].credential;
  assert.equal(unseal(calendar,phoneAccount+':'+connection,encryptionKey),'google-refresh-token');
  const github=(await db.query('SELECT credential FROM github_private_oauth WHERE owner=$1',[phoneAccount])).rows[0].credential;
  assert.equal(unseal(github,'github-app:'+phoneAccount,encryptionKey),'github-refresh-token');
  assert.equal((await db.query("SELECT 1 FROM profile_sources WHERE owner=$1 AND provider='website' AND url='https://standalone.example'",[phoneAccount])).rowCount,1);
  assert.deepEqual((await db.query('SELECT fact_id,replacement FROM memory_overrides WHERE owner=$1',[phoneAccount])).rows,
    [{fact_id:digest(canonical+'/profile//Designer'),replacement:null}]);
  assert.equal((await db.query("SELECT text FROM topic_notes WHERE owner=$1 AND topic_key=$2",[phoneAccount,topic])).rows[0].text,'Keep this note');
  const importedScope='owner:'+phoneAccount+':import:'+g.account;
  assert.equal((await db.query('SELECT scope_key FROM claims WHERE id=$1',[claim])).rows[0].scope_key,importedScope);
  assert.equal((await db.query('SELECT scope_key FROM source_observations WHERE id=$1',[observation])).rows[0].scope_key,importedScope);
});
