import { setTimeout } from 'node:timers/promises';
import { database,migrate } from './db.ts';
import { runOne } from './jobs.ts';
import { runBeforehiOne } from './beforehi-work.ts';
import { structuredLog } from './logs.ts';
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
await Promise.all([workLoop(),workLoop()]);
await db.end();
