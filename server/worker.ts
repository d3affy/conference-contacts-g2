import { setTimeout } from 'node:timers/promises';
import { database,migrate } from './db.ts';
import { runOne } from './jobs.ts';
const db=database();
await migrate(db);
let stopping=false;
for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>{stopping=true;});
while (!stopping) {
  try { if (!await runOne(db)) await setTimeout(500); }
  catch { console.error('Job queue unavailable, retrying.'); await setTimeout(2000); }
}
await db.end();
