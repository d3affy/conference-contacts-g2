import { createInterface } from 'node:readline';
import { toolSpecifications } from '../providers.ts';

const origin=process.argv[2];
if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin ?? '')) process.exit(1);
const capability=process.env.BEFOREHI_CAPABILITY;
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  if(line.length>20_000) continue;
  let msg;
  try {msg=JSON.parse(line);} catch {continue;}
  if(msg.id===undefined)continue;
  let result;
  if(msg.method==='initialize') result={protocolVersion:'2025-03-26',serverInfo:{name:'g2_evidence',version:'1'},capabilities:{tools:{}}};
  else if(msg.method==='tools/list') result={tools:toolSpecifications};
  else if(msg.method==='ping') result={};
  else if(msg.method==='tools/call'&&toolSpecifications.some(tool=>tool.name===msg.params?.name)) {
    try {
      const r=await fetch(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+capability},
        signal:AbortSignal.timeout(6000),body:JSON.stringify({name:msg.params.name,args:msg.params.arguments})});
      result={isError:!r.ok,content:[{type:'text',text:JSON.stringify(await r.json())}]};
    } catch {result={isError:true,content:[{type:'text',text:'Evidence unavailable.'}]};}
  }
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,...(result?{result}:{error:{code:-32601,message:'Method unavailable'}})})+'\n');
}
