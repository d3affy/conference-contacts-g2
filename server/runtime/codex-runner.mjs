import { createServer,request as httpRequest } from 'node:http';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { writeFile,mkdtemp,rm,access } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// This process is started per connection by the isolated Linux socket unit.
const install='/opt/beforehi-agent';
const gate='/run/beforehi-agent/gateways';
const model='gpt-6.1-terra';
const maxLine=48_000;
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
process.stdout.on('error',error=>{if(error.code==='EPIPE')process.exit(0);else process.exitCode=1;});

async function selfTest() {
  const isolated=!(await access('/home/beforehi/beforehi/config/secrets.env').then(()=>true,()=>false));
  const egressBlocked=await new Promise(resolve=>{
    const socket=connect({host:'1.1.1.1',port:443,timeout:800});
    const done=value=>{socket.destroy();resolve(value);};
    socket.once('connect',()=>done(false));
    socket.once('timeout',()=>done(true));
    socket.once('error',()=>done(true));
  });
  return {status:'ready',isolated,egressBlocked,unprivileged:process.getuid()!==0,secretAbsent:!process.env.OPENAI_API_KEY};
}

function callGateway(path,capability,name,args) {
  return new Promise(resolve=>{
    const failing={success:false,contentItems:[{type:'inputText',text:'Source temporarily unavailable.'}]};
    const body=JSON.stringify({name,args});
    if(body.length>3000){resolve(failing);return;}
    const request=httpRequest({socketPath:path,path:'/tools',method:'POST',timeout:11_000,
      headers:{authorization:'Bearer '+capability,'content-type':'application/json','content-length':Buffer.byteLength(body)}},response=>{
      let content='';
      response.setEncoding('utf8');
      response.on('data',value=>{
        content+=value;
        if(content.length>15000)response.destroy(Error('Response too large'));
      });
      response.on('end',()=>resolve({success:response.statusCode===200,contentItems:[{type:'inputText',text:content}]}));
      response.on('error',()=>resolve(failing));
    });
    request.on('timeout',()=>request.destroy());
    request.on('error',()=>resolve(failing));
    request.end(body);
  });
}

async function runAppServer(job,work,origin,socketPath) {
  const instructions=join(work,'instructions.txt');
  await writeFile(instructions,job.instructions,{mode:0o600});
  const option=[
    'approval_policy="never"','web_search="disabled"','allow_login_shell=false','features.shell_tool=false',
    'features.unified_exec=false','features.plugins=false','features.code_mode=false',
    'features.code_mode_only=false','features.code_mode_host=false','check_for_update_on_startup=false',
    'features.incremental_tools=false','features.incremental_tools_legacy=false','features.deferred_tool_world_state=false',
    'model_instructions_file='+JSON.stringify(instructions),'model_reasoning_effort="low"',
    'model_catalog_json='+JSON.stringify(install+'/models.json'),
    'model_provider="beforehi"','model_providers.beforehi.name="BeforeHi"',
    'model_providers.beforehi.wire_api="responses"','model_providers.beforehi.supports_websockets=false',
    'model_providers.beforehi.base_url='+JSON.stringify(origin+'/v1'),'model_providers.beforehi.env_key="BEFOREHI_CAPABILITY"',
    'model_providers.beforehi.request_max_retries=0','model_providers.beforehi.stream_max_retries=0',
  ].flatMap(value=>['-c',value]);
  const diagnostic=job.diagnostic_fixture===true&&job.prompt.startsWith('Call read_source for S1 before answering. Who leads the fictional company');
  const child=spawn(install+'/codex',[...option,'app-server'],{cwd:work,stdio:['pipe','pipe','pipe'],
    env:{PATH:install+':/usr/bin:/bin',HOME:work,CODEX_HOME:work,TMPDIR:'/tmp',BEFOREHI_CAPABILITY:job.capability,LANG:'C.UTF-8'}});
  child.stdin.on('error',()=>{});
  return new Promise(resolve=>{
    let output='',stderr='',lastError='',message='',toolCalls=0,finished=false;
    const respond=value=>{if(!finished&&!child.stdin.destroyed)child.stdin.write(JSON.stringify(value)+'\n');};
    const finish=(status,answer)=>{
      if(finished)return;
      finished=true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill('SIGKILL');
      const probe=diagnostic?JSON.stringify({toolCalls})+' '+(lastError||stderr).replaceAll(job.capability,'[capability]')
        .replace(/\bsk-[a-z\d_-]{10,}\b/gi,'[key]').replace(/https?:\/\/\S+/gi,'[URL]').replace(/\s+/g,' ').slice(-600):undefined;
      resolve({status,answer,probe});
    };
    const timer=setTimeout(()=>finish('timeout'),40_000);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',value=>{stderr=(stderr+value).slice(-9000);});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',part=>{
      output+=part;
      if(output.length>180_000){finish('output_limit');return;}
      for(let newline=output.indexOf('\n');newline>=0;newline=output.indexOf('\n')) {
        const row=output.slice(0,newline);
        output=output.slice(newline+1);
        let event;
        try{event=JSON.parse(row);}catch{continue;}
        if(event.error&&!event.method) {
          lastError=String(event.error.message ?? '');
          finish('rpc_error');return;
        }
        if(event.id===1&&event.result) {
          respond({method:'initialized'});
          respond({id:2,method:'thread/start',params:{model,cwd:work,approvalPolicy:'never',sandbox:'read-only',
            ephemeral:true,developerInstructions:job.instructions,serviceName:'beforehi',
            dynamicTools:job.tools.map(tool=>({...tool,deferLoading:false}))}});
        }
        if(event.id===2&&typeof event.result?.thread?.id==='string') {
          respond({id:3,method:'turn/start',params:{threadId:event.result.thread.id,input:[{type:'text',text:job.prompt}],
            model,effort:'low',approvalPolicy:'never',sandboxPolicy:{type:'readOnly'},outputSchema:job.schema}});
        }
        if(event.method==='item/tool/call'&&event.id!==undefined) {
          const {tool,arguments:args}=event.params ?? {};
          if(!job.tools.some(item=>item.name===tool)||++toolCalls>8) {
            respond({id:event.id,result:{success:false,contentItems:[{type:'inputText',text:'Tool unavailable.'}]}});
          } else void callGateway(socketPath,job.capability,tool,args ?? {}).then(result=>respond({id:event.id,result}));
        } else if(event.id!==undefined&&event.method) {
          respond({id:event.id,error:{code:-32601,message:'Operation is unavailable.'}});
        }
        const item=event.params?.item;
        if(['commandExecution','fileChange','collabToolCall'].includes(item?.type)) {
          finish('unexpected_execution');return;
        }
        if(event.method==='item/completed'&&item?.type==='agentMessage') message=String(item.text ?? '');
        if(event.method==='turn/completed') {
          if(event.params?.turn?.status==='completed'&&message) {
            try{finish('ok',JSON.parse(message));}catch{finish('invalid_reply');}
          } else {
            lastError=String(event.params?.turn?.error?.message ?? '');
            finish('turn_failed');
          }
          return;
        }
      }
    });
    child.once('exit',()=>finish('cli_exited'));
    child.once('error',()=>finish('spawn_failed'));
    respond({id:1,method:'initialize',params:{clientInfo:{name:'beforehi',title:'BeforeHi',version:'1.0'},
      capabilities:{experimentalApi:true}}});
  });
}

async function serveJob(job) {
  if(job.self_test===true){send(await selfTest());return;}
  if(!/^[0-9a-f-]{36}$/.test(job.id)||!/^[A-Za-z0-9_-]{43}$/.test(job.capability)||typeof job.prompt!=='string'||
    job.prompt.length>31_000||!Array.isArray(job.tools)||job.tools.length>12||
    job.tools.some(tool=>!/^[a-z_]{2,60}$/.test(tool.name))||typeof job.instructions!=='string'||job.instructions.length>8500) {
    send({status:'bad_job'});return;
  }
  const work=await mkdtemp(join(process.env.STATE_DIRECTORY ?? tmpdir(),'beforehi-agent-'));
  const socketPath=gate+'/'+job.id+'.sock';
  const relay=createServer((req,res)=>{
    if(req.method!=='POST'||req.url!=='/v1/responses'||req.headers.authorization!=='Bearer '+job.capability) {
      res.writeHead(404);res.end();return;
    }
    const target=httpRequest({socketPath,path:req.url,method:'POST',headers:req.headers,timeout:38_000},upstream=>{
      res.writeHead(upstream.statusCode ?? 503,upstream.headers);upstream.pipe(res);
    });
    target.on('error',()=>{if(!res.headersSent)res.writeHead(503);res.end();});
    target.on('timeout',()=>target.destroy());
    res.on('close',()=>target.destroy());
    req.pipe(target);
  });
  relay.requestTimeout=39_000;
  try {
    await new Promise((resolve,reject)=>{relay.once('error',reject);relay.listen(0,'127.0.0.1',resolve);});
    const origin='http://127.0.0.1:'+relay.address().port;
    send(await runAppServer(job,work,origin,socketPath));
  } finally {
    relay.closeAllConnections();relay.close();
    await rm(work,{recursive:true,force:true,maxRetries:1}).catch(()=>{});
  }
}

try {
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    if(line.length>maxLine)send({status:'request_too_large'});
    else await serveJob(JSON.parse(line));
    break;
  }
} catch {send({status:'runner_error'});}
