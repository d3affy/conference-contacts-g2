import { setTimeout } from 'node:timers/promises';
import { database,migrate } from './db.ts';
import { runOne } from './jobs.ts';
import { runBeforehiOne } from './beforehi-work.ts';
import { structuredLog } from './logs.ts';
import { refreshProfileSources } from './profile-sources.ts';
import { runPrivateRefresh } from './github-private.ts';
import { runSourceDescription } from './automatic-profile.ts';
import { beforehiConfig } from './config.ts';
const db=database();
if (process.env.BEFOREHI_SKIP_MIGRATE !== '1') await migrate(db);
structuredLog('info','worker.started');
let stopping=false;
for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{stopping=true;});
async function workLoop() {
  while (!stopping) {
    try {
      const beforehi = await runBeforehiOne(db);
      const legacy = stopping ? false : await runOne(db);
      if (!beforehi && !legacy) await setTimeout(400);
    } catch { structuredLog('warn','worker.queue_unavailable'); await setTimeout(2000); }
  }
}
const refreshConfig=beforehiConfig();
const shutdown=new AbortController();
for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>shutdown.abort());
async function refreshLoop(){
  while(!stopping){
    try {
      await refreshProfileSources(db,refreshConfig);
      await runPrivateRefresh(db,refreshConfig);
      await runSourceDescription(db,refreshConfig);
    } catch {structuredLog('warn','profile.refresh_unavailable');}
    if(!stopping)await setTimeout(30_000,undefined,{signal:shutdown.signal}).catch(()=>{});
  }
}
await Promise.all([workLoop(),workLoop(),refreshLoop()]);
await db.end();
