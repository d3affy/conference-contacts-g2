import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes,randomUUID } from 'node:crypto';
import pg from 'pg';
import { migrate } from '../server/db.ts';
import { storeGithubAuthorization, choosePrivateRepos, refreshPrivateRepo, allowedPrivateSources } from '../server/github-private.ts';

test('private project selection binds to provider IDs, reads the README and drops access on deselection', {skip:!process.env.TEST_DATABASE_URL},async()=>{
  const admin=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});
  const schema='test_private_'+randomUUID().replaceAll('-','');
  await admin.query('CREATE SCHEMA '+schema);
  const url=new URL(process.env.TEST_DATABASE_URL);url.searchParams.set('options','-c search_path='+schema);
  const db=new pg.Pool({connectionString:url.href});
  const repo={id:99,full_name:'studio/editor',private:true,description:'Visual editor'};
  let visible=true,hasDetails=true;
  const config={githubAppSlug:'fixture',githubAppClientId:'client',githubAppClientSecret:'secret',githubAppRedirectUri:'https://example.org/api/v1/profile/github-private/callback',encryptionKey:randomBytes(32).toString('base64url'),
    fetcher:async(input,opts)=>{
      assert.equal(opts.headers.authorization,'Bearer fixture-token');
      const url=new URL(input);
      if(url.pathname==='/user')return Response.json({id:7,login:'builder'});
      if(url.pathname==='/user/installations')return Response.json({installations:[{id:42}]});
      if(url.pathname==='/user/installations/42/repositories')return Response.json({repositories:visible?
        [hasDetails?repo:{...repo,description:null}]:[]});
      if(url.pathname.endsWith('/readme'))return hasDetails?new Response('# Editor\n\nPrototype review for design teams.'):
        new Response(null,{status:404});
      if(url.pathname.endsWith('/commits'))return Response.json(hasDetails?[{author:{id:7},commit:{author:{date:'2026-11-26T12:00:00Z'}}}]:[]);
      throw Error('Unexpected GitHub endpoint '+url.pathname);
    }};
  try {
    await migrate(db);
    const owner=randomUUID();await db.query('INSERT INTO accounts(id) VALUES($1)',[owner]);
    const p={account:owner,channel:'telegram',sessionHash:'fixture'};
    await storeGithubAuthorization(db,owner,config,{access_token:'fixture-token'});
    const stored=(await db.query('SELECT credential FROM github_private_oauth')).rows[0];
    assert.ok(!stored.credential.includes('fixture-token'));
    await assert.rejects(choosePrivateRepos(db,p,config,[101]));
    await choosePrivateRepos(db,p,config,[99]);
    const {id}= (await db.query("SELECT id FROM profile_sources WHERE owner=$1",[owner])).rows[0];
    await refreshPrivateRepo(db,owner,id,config);
    const {facts}= (await db.query('SELECT facts FROM profile_sources WHERE id=$1',[id])).rows[0];
    assert.ok(facts.some(f=>f.private&&f.text.includes('Prototype review')));
    assert.ok(facts.some(f=>f.observedAt==='2026-11-26T12:00:00Z'));
    const scheduled=(await db.query('SELECT status,revision FROM source_descriptions WHERE owner=$1',[owner])).rows[0];
    assert.equal(scheduled.status,'pending');
    hasDetails=true;
    await db.query("UPDATE profile_sources SET next_refresh_at=now() WHERE id=$1",[id]);
    assert.equal((await refreshPrivateRepo(db,owner,id,config)).status,'ok');
    const repeated=(await db.query('SELECT status,revision FROM source_descriptions WHERE owner=$1',[owner])).rows[0];
    assert.equal(repeated.revision,scheduled.revision);
    hasDetails=false;
    await assert.rejects(refreshPrivateRepo(db,owner,id,config),/Couldn’t import any details/);
    assert.deepEqual((await db.query('SELECT facts FROM profile_sources WHERE id=$1',[id])).rows[0].facts,facts);
    assert.ok((await allowedPrivateSources(db,owner,config)).has(id));
    visible=false;
    assert.equal((await allowedPrivateSources(db,owner,config)).size,0);
    await choosePrivateRepos(db,p,config,[]);
    assert.equal((await db.query('SELECT id FROM profile_sources WHERE owner=$1',[owner])).rowCount,0);
  } finally {await db.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();}
});

test('scoped private authorization rejects a different GitHub identity without replacing grants', {skip:!process.env.TEST_DATABASE_URL},async()=>{
  const admin=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});
  const schema='test_private_scope_'+randomUUID().replaceAll('-','');
  await admin.query('CREATE SCHEMA '+schema);
  const url=new URL(process.env.TEST_DATABASE_URL);url.searchParams.set('options','-c search_path='+schema);
  const db=new pg.Pool({connectionString:url.href});
  const config={githubAppSlug:'fixture',githubAppClientId:'client',githubAppClientSecret:'secret',githubAppRedirectUri:'https://example.org/api/v1/profile/github-private/callback',encryptionKey:randomBytes(32).toString('base64url'),fetcher:async(input,opts)=>{
    const path=new URL(input).pathname;
    if(path==='/user')return Response.json({id:8,login:'other-user'});
    throw Error('Unexpected GitHub endpoint '+path);
  }};
  try {
    await migrate(db); const owner=randomUUID(); await db.query('INSERT INTO accounts(id) VALUES($1)',[owner]);
    await storeGithubAuthorization(db,owner,{...config,fetcher:async()=>Response.json({id:7,login:'profile-user'})},{access_token:'old-token'});
    await assert.rejects(storeGithubAuthorization(db,owner,config,{access_token:'new-token'},undefined,'profile-user'),/Connect the GitHub account/);
    const row=(await db.query('SELECT github_id,login FROM github_private_oauth WHERE owner=$1',[owner])).rows[0];
    assert.deepEqual(row,{github_id:'7',login:'profile-user'});
  } finally {await db.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();}
});
