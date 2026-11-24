import { database,migrate } from './db.ts';
import { buildApi } from './api.ts';
const db=database();
await migrate(db);
const app=await buildApi(db);
app.addHook('onClose',async()=>{await db.end();});
const address=await app.listen({port:Number(process.env.PORT||8787),host:process.env.HOST||'127.0.0.1'});
console.log('Conference search API listening on '+address);
for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>void app.close());
