import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
const vite = await createServer({ configFile: false, appType: 'custom', logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null } });
after(()=>vite.close());
const { HttpConferenceRepository } = await vite.ssrLoadModule('/src/http-repository.ts');

test('http repository installs once and sends bearer per origin', async () => {
  const calls=[];
  const storage = new Map();
  const fetcher = async (url, init={}) => { calls.push([url,init]); if (url.endsWith('/sessions')) return new Response(JSON.stringify({token:'t'}),{status:200}); return new Response(JSON.stringify([])); };
  const repo = new HttpConferenceRepository('http://x/api', fetcher, {getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)});
  await repo.listConferences(); await repo.listConferences();
  assert.equal(calls.filter(c=>c[0].endsWith('/sessions')).length,1);
  assert.equal(calls[1][1].headers.get('Authorization'),'Bearer t');
});
test('default fetch keeps the browser receiver and renews an expired installation once',async()=>{
  const native=globalThis.fetch, store=new Map([['even-session-token/https://local/api','expired']]);
  let installs=0;
  globalThis.fetch=async function(url,opts) {
    assert.equal(this,globalThis);
    if (url.endsWith('/sessions')) { installs++;return Response.json({token:'fresh'}); }
    return opts.headers.get('Authorization')==='Bearer fresh'?Response.json([]):new Response('',{status:401});
  };
  try {
    const repo=new HttpConferenceRepository('https://local/api',undefined,{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)});
    assert.deepEqual(await repo.listConferences(),[]);assert.equal(installs,1);
  } finally {globalThis.fetch=native;}
});

test('the shared BeforeHi screen uses the installation session and keeps bookmark preconditions',async()=>{
  const store=new Map([['even-session-token/https://local/api','expired']]);
  const calls=[];
  const fetcher=async (url,options)=>{
    calls.push([url,options]);
    if(url.endsWith('/sessions'))return Response.json({token:'fresh'});
    if(options.headers.get('Authorization')==='Bearer expired')return Response.json({error:'Expired'},{status:401});
    return Response.json({pinned:true});
  };
  const repo=new HttpConferenceRepository('https://local/api',fetcher,{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)});
  assert.deepEqual(await repo.beforehi('/bookmarks/card','PATCH',{pinned:true},{'if-match':'"2"'}),{pinned:true});
  assert.deepEqual(calls.map(([url])=>url),['https://local/api/v1/bookmarks/card','https://local/api/sessions','https://local/api/v1/bookmarks/card']);
  assert.equal(calls.at(-1)[1].headers.get('Authorization'),'Bearer fresh');
  assert.equal(calls.at(-1)[1].headers.get('If-Match'),'"2"');
});

test('an expired installation cannot replay account deletion on a new account',async()=>{
  const calls=[];
  const storage=new Map([['even-session-token/https://local/api','expired']]);
  const repo=new HttpConferenceRepository('https://local/api',async url=>{
    calls.push(url);return Response.json({error:'Session expired.'},{status:401});
  },{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)});
  await assert.rejects(repo.beforehi('/account','DELETE',{confirm:true}),/Session expired/);
  assert.deepEqual(calls,['https://local/api/v1/account']);
  assert.equal(storage.get('even-session-token/https://local/api'),'');
});
