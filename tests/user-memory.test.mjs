import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { migrate } from '../server/db.ts';
import { selectUserContext, editMemoryFact, validatedTurnMemory } from '../server/user-memory.ts';

test('an attributed memory cannot be written using someone else’s quote',()=>{
  const quote='Мира ищет инвестора';
  assert.deepEqual(validatedTurnMemory(quote,[{kind:'goal',subject:'self',text:'I need investment',quote}]),[]);
});

test('context selects late projects, respects corrections, ownership and removal', {skip:!process.env.TEST_DATABASE_URL}, async()=>{
  const schema='test_memory_'+randomUUID().replaceAll('-','');
  const admin=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});
  await admin.query('CREATE SCHEMA '+schema);
  const url=new URL(process.env.TEST_DATABASE_URL);
  url.searchParams.set('options','-c search_path='+schema);
  const db=new pg.Pool({connectionString:url.href});
  try {
    await migrate(db);
    const owner=randomUUID(),other=randomUUID(),source=randomUUID();
    for(const id of [owner,other])await db.query('INSERT INTO accounts(id) VALUES($1)',[id]);
    await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects,facts)
      VALUES($1,$2,'github','https://github.com/example','Example','Previous projects','[]',$3)`,
      [source,owner,JSON.stringify(Array.from({length:18},(_,i)=>({kind:'project',text:i===17?'Haptic editor for visual prototypes':'Example project '+i})))]);
    const get=async(user=owner)=>selectUserContext(db,user,'Who can help with my haptic editor?',{limit:3});
    const hit=(await get()).facts.find(f=>f.text.includes('Haptic editor'));
    assert.ok(hit);
    assert.equal((await get(other)).facts.length,0);
    const principal={account:owner,channel:'telegram',sessionHash:'test'};
    await editMemoryFact(db,principal,hit.id,'Building a prototype review tool');
    assert.match((await get()).summary,/prototype review tool/);
    assert.doesNotMatch((await get()).summary,/Haptic editor/);
    await db.query('DELETE FROM profile_sources WHERE id=$1',[source]);
    assert.equal((await get()).facts.length,0);
    const thread=randomUUID(),brief=randomUUID();
    await db.query("INSERT INTO briefs(id,owner,subject,title,answer) VALUES($1,$2,'','', '{}')",[brief,owner]);
    await db.query('INSERT INTO threads(id,owner) VALUES($1,$2)',[thread,owner]);
    const turn=(text,when)=>db.query("INSERT INTO turns(id,thread_id,brief_id,question,created_at,channel) VALUES($1,$2,$3,$4,$5,'telegram')",
      [randomUUID(),thread,brief,text,when]);
    await turn('Я занимаюсь робототехникой.','2026-01-01');
    await turn('Я больше этим не занимаюсь.','2026-01-02');
    await turn('Я делаю визуальный редактор.','2026-01-03');
    await turn('Для друга найди инвесторов в Берлине.','2026-01-04');
    const memories=(await selectUserContext(db,owner,'Мои проекты',{limit:20})).facts;
    assert.equal(memories.find(f=>f.kind!=='correction'&&f.text.includes('робототехник'))?.historical,true);
    assert.equal(memories.find(f=>f.text.includes('визуальный редактор'))?.historical,false);
    assert.ok(!memories.some(f=>f.text.includes('инвесторов')));
    assert.deepEqual((await selectUserContext(db,owner,'найди митапы для друга')).facts,[]);
    const durable='I build haptic interfaces.';
    await db.query(`INSERT INTO turns(id,thread_id,brief_id,question,memory,created_at,channel)
      VALUES($1,$2,$3,$4,$5,'2025-11-01','telegram')`,[randomUUID(),thread,brief,durable,
      JSON.stringify([{subject:'self',kind:'project',text:durable,quote:durable}])]);
    await db.query(`INSERT INTO turns(id,thread_id,brief_id,question,created_at,channel)
      SELECT gen_random_uuid(),$1,$2,'When does it start?','2026-03-01','telegram' FROM generate_series(1,501)`,[thread,brief]);
    assert.ok((await selectUserContext(db,owner,'haptic interfaces')).facts.some(f=>f.text===durable));
    await db.query('DELETE FROM threads WHERE id=$1',[thread]);
    assert.ok(!(await selectUserContext(db,owner,'haptic interfaces')).facts.length);
  } finally {
    await db.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end();
  }
});

test('profile context balances multiple connected sources by source identity', {skip:!process.env.TEST_DATABASE_URL}, async()=>{
  const schema='test_memory_sources_'+randomUUID().replaceAll('-','');
  const admin=new pg.Pool({connectionString:process.env.TEST_DATABASE_URL});
  await admin.query('CREATE SCHEMA '+schema);
  const url=new URL(process.env.TEST_DATABASE_URL);url.searchParams.set('options','-c search_path='+schema);
  const db=new pg.Pool({connectionString:url.href});
  try {
    await migrate(db);
    const owner=randomUUID();await db.query('INSERT INTO accounts(id) VALUES($1)',[owner]);
    for(const [provider,count] of [['github',1],['linkedin_archive',50]])
      await db.query(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects,facts)
        VALUES($1,$2,$3,'https://example.test',$4,'','[]',$5)`,[randomUUID(),owner,provider,'Same label',JSON.stringify(Array.from({length:count},(_,i)=>({kind:'project',text:provider==='github'?'small-source':'large-source project '+i})))]);
    const result=await selectUserContext(db,owner,'current work projects experience',{allSources:true,dedicatedProfile:true,limit:36,kinds:['project']});
    assert.ok(result.facts.some(f=>f.text.includes('small-source')));
    assert.ok(result.facts.some(f=>f.text.includes('large-source')));
  } finally { await db.end();await admin.query('DROP SCHEMA '+schema+' CASCADE');await admin.end(); }
});
