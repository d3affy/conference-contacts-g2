import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BeforehiError } from '../src/beforehi-client.ts';
import { createBeforehiWorkflow } from '../src/beforehi-workflow.ts';

test('a lost chat response reuses the request key for the same question and thread', async () => {
  const requests = [];
  const workflow = createBeforehiWorkflow(async (path, method, data) => {
    assert.equal(path, '/chat/turns');
    assert.equal(method, 'POST');
    requests.push(data);
    if (requests.length === 1) throw new TypeError('Connection lost');
    return { thread_id: 'thread', job_id: 'job' };
  });
  const scope = { threadId: 'thread', context: { meeting_id: 'meeting' } };
  await assert.rejects(workflow.sendQuestion({ ...scope, message: ' Who is speaking? ' }), /Connection lost/);
  const result = await workflow.sendQuestion({ ...scope, message: 'Who is speaking?' });
  assert.equal(result.thread_id, 'thread');
  assert.deepEqual(requests[0], requests[1]);
  await workflow.sendQuestion({ ...scope, message: 'Who is speaking?' });
  assert.notEqual(requests[1].client_request_id, requests[2].client_request_id);
});

test('a lost save response is retried using the same action key until confirmed', async () => {
  const requests = [];
  const workflow = createBeforehiWorkflow(async (path, method, data) => {
    assert.equal(path, '/bookmarks');
    assert.equal(method, 'POST');
    requests.push(data);
    if (requests.length === 1) throw new TypeError('Connection lost');
    return { bookmark_id: 'saved-card', saved_at: '2026-11-26T12:00:00Z' };
  });
  await assert.rejects(workflow.saveCard('brief'), /Connection lost/);
  assert.equal((await workflow.saveCard('brief')).bookmark_id, 'saved-card');
  assert.deepEqual(requests[0], requests[1]);
});

test('switching away cancels the old job even when a response arrives later', async () => {
  const controller = new AbortController();
  let resolveOldJob;
  let oldUpdates = 0;
  const workflow = createBeforehiWorkflow(path => path.endsWith('/old')
    ? new Promise(resolve => { resolveOldJob = resolve; })
    : Promise.resolve({ id: 'new', state: 'done', stage: 'Ready' }));
  const old = workflow.waitForJob('old', { signal: controller.signal, onProgress: () => oldUpdates++ });
  controller.abort();
  await assert.rejects(old, { name: 'AbortError' });
  const current = await workflow.waitForJob('new');
  resolveOldJob({ id: 'old', state: 'running', stage: 'Searching' });
  await Promise.resolve();
  assert.equal(current.id, 'new');
  assert.equal(oldUpdates, 0);
});

test('job waiting retries temporary errors, exposes progress and preserves the full brief result', async () => {
  const brief = { id: 'brief' };
  const people = [{ name: 'Example Guest' }];
  const delays = [];
  const progress = [];
  const jobs = [new BeforehiError(503, {}), { state: 'queued', stage: 'Starting' },
    { state: 'done', result: { brief, people, synthetic: true } }];
  const workflow = createBeforehiWorkflow(async path => {
    assert.equal(path, '/jobs/id%2Fone');
    const next = jobs.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const result = await workflow.waitForBrief({ job_id: 'id/one', thread_id: 'thread' }, {
    intervalMs: 0,
    retryDelayMs: attempt => { delays.push(attempt); return 0; },
    onProgress: job => progress.push(job.stage),
  });
  assert.deepEqual(result, { brief, people, synthetic: true, thread_id: 'thread' });
  assert.deepEqual(delays, [1]);
  assert.deepEqual(progress, ['Starting']);
});

test('job waiting stops on auth errors, missing jobs and a stalled request deadline', async () => {
  for (const status of [401, 404]) {
    let requests = 0;
    const workflow = createBeforehiWorkflow(async () => { requests++; throw new BeforehiError(status, {}); });
    await assert.rejects(workflow.waitForJob('job', { retryDelayMs: () => 0 }), { status });
    assert.equal(requests, 1);
  }
  const stalled = createBeforehiWorkflow(() => new Promise(() => {}));
  await assert.rejects(stalled.waitForJob('job', { timeoutMs: 5 }), /Still preparing your brief/);
});

test('loads recent chats, chat pages, original brief context and paginated saved cards', async () => {
  const paths = [];
  const workflow = createBeforehiWorkflow(async path => {
    paths.push(path);
    return { thread_id: 'original' };
  });
  assert.equal((await workflow.loadRecentChat()).thread_id, 'original');
  await workflow.loadThread('chat/id', 'before+id');
  assert.equal((await workflow.loadBrief('brief/id', 'explicit')).thread_id, 'explicit');
  assert.equal((await workflow.loadBrief('brief/id')).thread_id, 'original');
  await workflow.loadCards({ limit: 8, cursor: 'a+b' });
  assert.deepEqual(paths, [
    '/chat/recent', '/chat/threads/chat%2Fid?before=before%2Bid',
    '/briefs/brief%2Fid', '/briefs/brief%2Fid', '/bookmarks?limit=8&cursor=a%2Bb',
  ]);
});

test('linked clients open the same topic without starting separate conversations', async () => {
  const requests=[];
  const shared={thread_id:'topic-thread',topic:{kind:'meeting',title:'Design review'}};
  const workflow=createBeforehiWorkflow(async (path,method,data)=>{
    requests.push({path,method,data});
    if(path==='/chat/topics/open')return shared;
    return {thread_id:data.thread_id,job_id:'question'};
  });
  const ref={kind:'meeting',meeting_id:'meeting-id'};
  assert.deepEqual(await workflow.openTopic(ref),shared);
  assert.deepEqual(await workflow.openTopic(ref,{prepare:false}),shared);
  assert.deepEqual(await workflow.openTopic(ref,{retry:true}),shared);
  await workflow.sendQuestion({message:'Who is speaking?',threadId:shared.thread_id});
  assert.deepEqual(requests.slice(0,3),[
    {path:'/chat/topics/open',method:'POST',data:{ref,prepare:true,retry:false}},
    {path:'/chat/topics/open',method:'POST',data:{ref,prepare:false,retry:false}},
    {path:'/chat/topics/open',method:'POST',data:{ref,prepare:true,retry:true}},
  ]);
  assert.equal(requests[3].data.thread_id,'topic-thread');
});
