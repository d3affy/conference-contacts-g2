import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { migrate } from '../server/db.ts';
import { refreshProfileSource } from '../server/profile-sources.ts';

const html = '<!doctype html><title>Portfolio</title><meta name="description" content="Updated work"><main><h2>New Project</h2><p>A public project</p></main>';
const cfg = (fetcher) => ({ fetcher });

test('public refresh succeeds and preserves prior facts on failure', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const schema = 'test_refresh_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.query('CREATE SCHEMA ' + schema);
  const url = new URL(process.env.TEST_DATABASE_URL); url.searchParams.set('options', '-c search_path=' + schema);
  const db = new pg.Pool({ connectionString: url.href });
  try {
    await migrate(db); const owner = randomUUID(), id = randomUUID(); await db.query('INSERT INTO accounts(id) VALUES($1)', [owner]);
    await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects,facts,last_success_at,next_refresh_at) VALUES($1,$2,'website','https://example.test','Old','Previous','[]','[{"kind":"project","text":"old"}]',now(),now())`, [id, owner]);
    const ok = await refreshProfileSource(db, cfg(async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })), owner, id);
    assert.equal(ok.status, 'ok'); assert.equal((await db.query('SELECT summary FROM profile_sources WHERE id=$1', [id])).rows[0].summary, 'Portfolio — Updated work');
    const before = (await db.query('SELECT facts,last_success_at FROM profile_sources WHERE id=$1', [id])).rows[0];
    const bad = await refreshProfileSource(db, cfg(async () => { throw new Error('offline'); }), owner, id);
    assert.equal(bad.status, 'error'); const after = (await db.query('SELECT facts,last_success_at FROM profile_sources WHERE id=$1', [id])).rows[0];
    assert.deepEqual(after.facts, before.facts); assert.equal(after.last_success_at.toISOString(), before.last_success_at.toISOString());
  } finally { await db.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});

test('detached refresh cannot resurrect a deleted source', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const schema = 'test_refresh_delete_' + randomUUID().replaceAll('-', ''); const admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL }); await admin.query('CREATE SCHEMA ' + schema);
  const url = new URL(process.env.TEST_DATABASE_URL); url.searchParams.set('options', '-c search_path=' + schema); const db = new pg.Pool({ connectionString: url.href });
  try { await migrate(db); const owner = randomUUID(), id = randomUUID(); await db.query('INSERT INTO accounts(id) VALUES($1)', [owner]); await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects,facts) VALUES($1,$2,'website','https://example.test','Old','Old','[]','[]')`, [id, owner]);
    let release,start;
    const waiting=new Promise(resolve=>{release=resolve;});
    const started=new Promise(resolve=>{start=resolve;});
    const pending=refreshProfileSource(db,cfg(async()=>{
      start();await waiting;
      return new Response(html,{headers:{'content-type':'text/html'}});
    }),owner,id);
    await started;
    try {
      const second=await refreshProfileSource(db,cfg(()=>{throw Error('unexpected duplicate fetch');}),owner,id);
      assert.equal(second.status,'skipped');
      await db.query('DELETE FROM profile_sources WHERE id=$1',[id]);
    } finally {release();}
    assert.equal((await pending).status,'skipped');
    assert.equal((await db.query('SELECT id FROM profile_sources WHERE id=$1',[id])).rowCount,0);
  } finally { await db.end(); await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); await admin.end(); }
});
