import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { chmod,unlink } from 'node:fs/promises';
import { randomBytes,randomUUID,timingSafeEqual } from 'node:crypto';
import type { ResearchBudget } from '../budget.ts';
import { agentResponse,replySchema,researchRules } from './chat-protocol.ts';
import type { ResearchTool,ToolRunner } from './chat-protocol.ts';

const gatewayRoot='/run/beforehi-agent/gateways';
type CodexOutcome={answer?:unknown;started:boolean;modelCalls:number;diagnostic?:string;probe?:string};
const sendJson=(res:import('node:http').ServerResponse,code:number,value:unknown)=>{
  res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});
  res.end(JSON.stringify(value));
};

export function scopedCodexTools(value:unknown,tools:ResearchTool[]) {
  const rewrite=(item:Record<string,unknown>)=>{
    if(item.type!=='function'||typeof item.name!=='string')return;
    const definition=tools.find(tool=>item.name===tool.name||item.name==='mcp__g2_evidence__'+tool.name);
    if(definition)return {type:'function',name:item.name,description:definition.description,parameters:definition.inputSchema,strict:false};
  };
  if(!Array.isArray(value))return [];
  const selected:Record<string,unknown>[]=[];
  for(const entry of value) {
    if(!entry||typeof entry!=='object')continue;
    if(entry.type==='namespace'&&['mcp__g2_evidence','g2_evidence'].includes(entry.name)&&Array.isArray(entry.tools)) {
      const approved=entry.tools.flatMap((item:Record<string,unknown>)=>item&&typeof item==='object'?rewrite(item) ?? []:[]);
      if(approved.length)selected.push({type:'namespace',name:entry.name,description:'BeforeHi research tools',tools:approved});
    } else {
      const spec=rewrite(entry);
      if(spec)selected.push(spec);
    }
  }
  return selected;
}

export async function codexTurn(socketPath:string,budget:ResearchBudget,key:string,prompt:string,tools:ResearchTool[],invoke:ToolRunner,fetcher=fetch,
  diagnosticFixture=false):Promise<CodexOutcome> {
  if(!/^\/run\/beforehi-agent\/[A-Za-z0-9_.-]+\.sock$/.test(socketPath) || Date.now()+1800>=budget.deadline)
    return {started:false,modelCalls:0,diagnostic:'no_runner_or_time'};
  const id=randomUUID();
  const path=gatewayRoot+'/'+id+'.sock';
  const capability=randomBytes(32).toString('base64url');
  const credential=Buffer.from('Bearer '+capability);
  let started=false;
  let modelCalls=0;
  let diagnostic:string|undefined;
  let probe:string|undefined;
  let closed=false;
  const run=AbortSignal.timeout(Math.min(diagnosticFixture?45_000:26_000,Math.max(1,budget.deadline-Date.now())));
  const host=createServer(async(req,res)=>{
    const auth=Buffer.from(req.headers.authorization ?? '');
    if(closed||run.aborted||req.method!=='POST'||auth.length!==credential.length||!timingSafeEqual(auth,credential))
      return sendJson(res,404,{error:'Unavailable.'});
    try {
      const input:Buffer[]=[];
      let size=0;
      for await(const chunk of req) {
        size+=chunk.length;
        if(size>58_000) {sendJson(res,413,{error:'Request too large.'});return;}
        input.push(chunk);
      }
      const value=JSON.parse(Buffer.concat(input).toString('utf8')) as Record<string,unknown>;
      if(req.url==='/tools') {
        if(typeof value.name!=='string'||!tools.some(tool=>tool.name===value.name)) return sendJson(res,400,{status:'policy_blocked'});
        return sendJson(res,200,await invoke(value.name,value.args));
      }
      if(req.url!=='/v1/responses'||!Array.isArray(value.input)||value.previous_response_id||value.background) return sendJson(res,400,{error:'Unsupported request.'});
      const modelTools=scopedCodexTools(value.tools,tools);
      started=true;
      modelCalls++;
      const response=await agentResponse(budget,key,{instructions:researchRules,input:value.input,
        text:{format:{type:'json_schema',name:'networking_brief',strict:true,schema:replySchema}},
        reasoning:{effort:'low'},include:['reasoning.encrypted_content'],...(modelTools.length?{tools:modelTools,tool_choice:'auto',parallel_tool_calls:false}:{})},
      value.stream===true?'stream':'plain',fetcher);
      if(!response)return sendJson(res,503,{error:'Model unavailable.'});
      if(response.stream) {
        res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-store'});
        res.end(response.stream);
      } else sendJson(res,200,response.response);
    } catch { if(!res.headersSent) sendJson(res,503,{error:'Gateway unavailable.'}); }
  });
  host.requestTimeout=40_000;
  host.headersTimeout=5000;
  try {
    await new Promise<void>((resolve,reject)=>{
      host.once('error',reject);host.listen(path,resolve);
    });
    await chmod(path,0o660);
    const answer=await new Promise<unknown>(done=>{
      const socket=createConnection(socketPath);
      let finished=false;
      let output='';
      const stop=(reply?:unknown)=>{
        if(finished)return;
        finished=true;
        run.removeEventListener('abort',timeout);
        socket.destroy();
        done(reply);
      };
      const timeout=()=>{diagnostic ??= 'deadline';stop();};
      run.addEventListener('abort',timeout,{once:true});
      socket.on('error',()=>stop());
      socket.setEncoding('utf8');
      socket.once('connect',()=>socket.write(JSON.stringify({id,capability,prompt,tools,schema:replySchema,instructions:researchRules,
        diagnostic_fixture:diagnosticFixture})+'\n'));
      socket.on('data',chunk=>{
        output+=chunk;
        if(output.length>48_000){stop();return;}
        const newline=output.indexOf('\n');
        if(newline>=0) {
          try {
            const row=JSON.parse(output.slice(0,newline));
            if(typeof row.status==='string'&&/^[a-z_]{2,35}$/.test(row.status)) diagnostic=row.status;
            if(diagnosticFixture&&typeof row.probe==='string')probe=row.probe.slice(0,650);
            stop(row.status==='ok'?row.answer:undefined);
          } catch {stop();}
        }
      });
      socket.on('end',()=>stop());
      if(run.aborted) stop();
    });
    return {answer,started,modelCalls,diagnostic,probe};
  } catch {
    return {started,modelCalls,diagnostic:'gateway_failed'};
  } finally {
    closed=true;
    host.closeAllConnections();
    if(host.listening) await new Promise<void>(resolve=>host.close(()=>resolve()));
    await unlink(path).catch(()=>{});
  }
}
