import {lockOAuthOwner, type OAuthAuthorization} from './oauth-state.ts';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { type BeforehiConfig } from './config.ts';
import { lockPrincipal, type Principal } from './accounts.ts';
import { transaction } from './db.ts';
import { boundedBody } from './providers.ts';
import { seal, unseal } from './secret-box.ts';
import { permittedChatText } from './chat-title.ts';
import { readmeExcerpts } from './professional-profile.ts';
import { problem } from './input.ts';
import { invalidateSourceDescription, scheduleSourceDescription } from './automatic-profile.ts';
import { restoreImportedProjects } from './project-exclusions.ts';

type Tokens={access_token:string;refresh_token?:string;expires_in?:number;expiresAt?:number};
type Access={token:string;login:string;userId:string};
type Repo={id:number;full_name:string;description?:string;private:boolean;installation:number};
const slug=/^[\w.-]{1,100}$/u;
export function githubPrivateEnabled(c:BeforehiConfig){
  if(!c.githubAppClientId||!c.githubAppClientSecret||!c.githubAppRedirectUri||!c.encryptionKey||!slug.test(c.githubAppSlug??''))return false;
  try{
    const url=new URL(c.githubAppRedirectUri);
    return url.pathname==='/api/v1/profile/github-private/callback'&&!url.search&&!url.hash&&!url.username&&!url.password&&
      (url.protocol==='https:'||url.protocol==='http:'&&url.hostname==='127.0.0.1')&&(!c.origin||new URL(c.origin).origin===url.origin);
  }catch{return false;}
}
async function github(c:BeforehiConfig,token:string,path:string,accept='application/vnd.github+json'){
  return (c.fetcher??fetch)(new URL(path,'https://api.github.com'),{redirect:'error',signal:AbortSignal.timeout(4500),
    headers:{authorization:'Bearer '+token,accept,'user-agent':'beforeHi'}});
}
async function json<T>(response:Response):Promise<T>{
  if(!response.ok){await response.body?.cancel();throw problem(502,'GitHub could not verify access. Try again.');}
  return JSON.parse(await boundedBody(response,1_500_000)) as T;
}
export async function exchangeGithubToken(c:BeforehiConfig,fields:Record<string,string>){
  const data=await json<Tokens>(await (c.fetcher??fetch)('https://github.com/login/oauth/access_token',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{accept:'application/json'},
    body:new URLSearchParams({client_id:c.githubAppClientId!,client_secret:c.githubAppClientSecret!,...fields})}));
  if(!data.access_token)throw problem(403,'Reconnect your GitHub account.');
  return data;
}
function encrypted(c:BeforehiConfig,owner:string,tokens:Tokens){
  return seal(JSON.stringify({access_token:tokens.access_token,refresh_token:tokens.refresh_token,
    expiresAt:tokens.expires_in?Date.now()+tokens.expires_in*1000:undefined}),'github-app:'+owner,c.encryptionKey);
}
export async function storeGithubAuthorization(db:Pool,owner:string,c:BeforehiConfig,tokens:Tokens,session?:OAuthAuthorization,expectedLogin?:string){
  const user=await json<{id:number;login:string}>(await github(c,tokens.access_token,'/user'));
  if(!Number.isSafeInteger(user.id)||!slug.test(user.login))throw problem(502,'Could not verify your GitHub account.');
  if(expectedLogin&&user.login.toLowerCase()!==expectedLogin.toLowerCase())throw problem(409,'Connect the GitHub account for this profile.');
  await transaction(db,async tx=>{
    if(session)await lockOAuthOwner(tx,session);
    else await tx.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[owner]);
    const old=await tx.query('SELECT github_id FROM github_private_oauth WHERE owner=$1',[owner]);
    if(expectedLogin&&old.rowCount&&String(old.rows[0].github_id)!==String(user.id))throw problem(409,'A different private GitHub account is already connected.');
    if(old.rowCount&&String(old.rows[0].github_id)!==String(user.id))await tx.query("DELETE FROM profile_sources WHERE owner=$1 AND provider='github_private'",[owner]);
    await tx.query(`INSERT INTO github_private_oauth(owner,github_id,login,credential) VALUES($1,$2,$3,$4)
      ON CONFLICT(owner) DO UPDATE SET github_id=excluded.github_id,login=excluded.login,credential=excluded.credential`,
      [owner,user.id,user.login,encrypted(c,owner,tokens)]);
  });
}
async function authorization(db:Pool,owner:string,c:BeforehiConfig):Promise<Access|undefined>{
  return transaction(db,async tx=>{
    const {rows:[row]}=await tx.query('SELECT * FROM github_private_oauth WHERE owner=$1 FOR UPDATE',[owner]);
    if(!row)return;
    let creds:Tokens=JSON.parse(unseal(row.credential,'github-app:'+owner,c.encryptionKey,c.previousEncryptionKey));
    if(creds.expiresAt&&creds.expiresAt<=Date.now()+60_000){
      if(!creds.refresh_token)throw problem(403,'Reconnect your GitHub account.');
      creds=await exchangeGithubToken(c,{grant_type:'refresh_token',refresh_token:creds.refresh_token});
      await tx.query('UPDATE github_private_oauth SET credential=$2 WHERE owner=$1',[owner,encrypted(c,owner,creds)]);
    }
    return {token:creds.access_token,login:row.login,userId:String(row.github_id)};
  });
}
async function pages<T>(c:BeforehiConfig,token:string,path:string,key:string){
  const rows:T[]=[];
  for(let page=1;page<=20;page++){
    const body=await json<Record<string,T[]>>(await github(c,token,path+'?per_page=100&page='+page));
    if(!Array.isArray(body[key]))throw problem(502,'GitHub returned an incomplete repository list.');
    rows.push(...body[key]);if(body[key].length<100)return rows;
  }
  throw problem(422,'Choose fewer repositories in the GitHub App installation.');
}
async function accessibleRepos(c:BeforehiConfig,access:Access):Promise<Repo[]>{
  const installs=await pages<{id:number;app_slug?:string}>(c,access.token,'/user/installations','installations');
  const groups=await Promise.all(installs.filter(i=>!i.app_slug||i.app_slug===c.githubAppSlug).map(async i=>{
    const rows=await pages<Omit<Repo,'installation'>>(c,access.token,'/user/installations/'+i.id+'/repositories','repositories');
    return rows.filter(r=>r.private&&r.full_name?.split('/').length===2&&r.full_name.split('/').every(x=>slug.test(x)))
      .map(r=>({...r,installation:i.id}));
  }));
  return groups.flat();
}
function bindings(db:Pool,owner:string){
  return db.query<{id:string;repo_id:string;installation_id:string;last_success_at:Date|null;refresh_status:string}>(`SELECT s.id,r.repo_id,r.installation_id,s.last_success_at,s.refresh_status
    FROM github_private_repos r JOIN profile_sources s ON s.id=r.source_id WHERE s.owner=$1 AND s.provider='github_private'`,[owner]);
}
export async function listPrivateRepos(db:Pool,owner:string,c:BeforehiConfig){
  const install_url='https://github.com/apps/'+c.githubAppSlug+'/installations/new';
  const access=await authorization(db,owner,c);
  if(!access)return {connected:false,install_url,repositories:[]};
  const selected=new Map((await bindings(db,owner)).rows.map(row=>[Number(row.repo_id),row]));
  return {connected:true,login:access.login,install_url,repositories:(await accessibleRepos(c,access)).map(repo=>{
    const source=selected.get(repo.id);
    return {id:repo.id,full_name:repo.full_name,selected:Boolean(source),source_id:source?.id,
      refresh_status:source?.refresh_status,last_success_at:source?.last_success_at};
  })};
}
export async function choosePrivateRepos(db:Pool,p:Principal,c:BeforehiConfig,ids:unknown){
  if(!Array.isArray(ids)||ids.length>12||ids.some(id=>!Number.isSafeInteger(id)||id<=0))throw problem(400,'Select up to 12 repositories.');
  const owner=p.account,access=await authorization(db,owner,c);
  if(!access)throw problem(403,'Connect your GitHub account first.');
  const chosen=ids.length?(await accessibleRepos(c,access)).filter(r=>ids.includes(r.id)):[];
  if(chosen.length!==new Set(ids).size)throw problem(403,'A selected repository is no longer accessible.');
  await transaction(db,async tx=>{
    await lockPrincipal(tx,p);
    if(!(await tx.query('SELECT 1 FROM github_private_oauth WHERE owner=$1 AND github_id=$2 FOR SHARE',[owner,access.userId])).rowCount)throw problem(409,'GitHub account changed.');
    await tx.query(`DELETE FROM profile_sources s USING github_private_repos r WHERE s.owner=$1 AND s.id=r.source_id
      AND NOT (r.repo_id=ANY($2::bigint[]))`,[owner,ids]);
    for(const repo of chosen){
      const old=(await tx.query('SELECT s.id FROM profile_sources s JOIN github_private_repos r ON s.id=r.source_id WHERE s.owner=$1 AND r.repo_id=$2',[owner,repo.id])).rows[0];
      if(old){
        await tx.query("UPDATE profile_sources SET next_refresh_at=now(),refresh_status='pending' WHERE id=$1 AND refresh_status='revoked'",[old.id]);
        continue;
      }
      const id=randomUUID();
      await tx.query(`INSERT INTO profile_sources(id,owner,provider,url,label,next_refresh_at)
        VALUES($1,$2,'github_private',$3,$4,now())`,[id,owner,'https://github.com/'+repo.full_name,repo.full_name]);
      await tx.query('INSERT INTO github_private_repos(source_id,installation_id,repo_id) VALUES($1,$2,$3)',[id,repo.installation,repo.id]);
    }
  });
}
export async function allowedPrivateSources(db:Pool,owner:string,c:BeforehiConfig):Promise<Set<string>>{
  if(!githubPrivateEnabled(c))return new Set();
  try {
    const access=await authorization(db,owner,c);
    if(!access)return new Set();
    const [rows,available]=await Promise.all([bindings(db,owner),accessibleRepos(c,access)]);
    const allowed=new Set(available.map(r=>r.installation+'/'+r.id));
    return new Set(rows.rows.filter(r=>allowed.has(r.installation_id+'/'+r.repo_id)).map(r=>r.id));
  } catch {return new Set();}
}
async function readPrivateRepo(db:Pool,owner:string,id:string,c:BeforehiConfig,claim:string,manual:boolean){
  const access=await authorization(db,owner,c);
  const row=(await bindings(db,owner)).rows.find(r=>r.id===id);
  if(!row||!access)throw problem(404,'Project unavailable.');
  const repo=(await accessibleRepos(c,access)).find(r=>r.id===Number(row.repo_id)&&r.installation===Number(row.installation_id));
  if(!repo){
    await db.query("UPDATE profile_sources SET facts='[]',refresh_status='revoked',last_success_at=NULL,next_refresh_at=NULL WHERE owner=$1 AND id=$2 AND last_checked_at::text=$3",[owner,id,claim]);
    return {status:'revoked'};
  }
  const path='/repos/'+repo.full_name;
  const [readme,commits]=await Promise.all([github(c,access.token,path+'/readme','application/vnd.github.raw+json'),
    github(c,access.token,path+'/commits?per_page=1&author='+encodeURIComponent(access.login))]);
  const facts:{kind:string;subject:string;text:string;private:true;observedAt?:string}[]=[];
  if(repo.description)facts.push({kind:'project',subject:repo.full_name,text:permittedChatText(repo.description,360),private:true});
  if(readme.ok){
    for(const text of readmeExcerpts(await boundedBody(readme,300_000)))
      facts.push({kind:'readme',subject:repo.full_name,text,private:true});
  }else if(readme.status!==404)throw problem(502,'Could not read the project README.');
  if(commits.ok){
    const rows=await json<{author?:{id:number};commit?:{author?:{date:string}}}[]>(commits);
    const date=rows.find(x=>String(x.author?.id)===access.userId)?.commit?.author?.date;
    if(date&&Number.isFinite(Date.parse(date)))facts.push({kind:'contribution',subject:repo.full_name,text:'Personal commit on '+date.slice(0,10),observedAt:date,private:true});
  }else if(![404,409].includes(commits.status))throw problem(502,'Could not read contribution dates.');
  if(!facts.some(fact=>fact.text.trim()))throw problem(422,'Couldn’t import any details from this repository.');
  const result=await transaction(db,async c=>{
    // Lock the source while deciding whether this is its first successful index;
    // this keeps the profile scheduling transition single-winner under races.
    const current=await c.query<{last_success_at:Date|null}>(`SELECT last_success_at FROM profile_sources
      WHERE owner=$1 AND id=$2 AND provider='github_private' AND last_checked_at::text=$3 FOR UPDATE`,[owner,id,claim]);
    const saved=await c.query(`UPDATE profile_sources SET facts=$3,last_success_at=now(),refresh_status='ok',
      next_refresh_at=now()+interval '1 day' WHERE owner=$1 AND id=$2 AND provider='github_private'
      AND last_checked_at::text=$4 RETURNING id`,
      [owner,id,JSON.stringify(facts),claim]);
    if(!saved.rowCount)return 'skipped' as const;
    const firstImport=Boolean(current.rows[0]&&!current.rows[0].last_success_at);
    const project={name:repo.full_name.split('/').at(-1)!,url:'https://github.com/'+repo.full_name};
    const restored=(firstImport||manual)&&await restoreImportedProjects(c,owner,[project]);
    if(firstImport)await scheduleSourceDescription(c,owner);
    else if(restored)await invalidateSourceDescription(c,owner);
    return 'ok' as const;
  });
  return {status:result};
}

export async function refreshPrivateRepo(db:Pool,owner:string,id:string,c:BeforehiConfig,manual=true){
  const {rows:[row]}=await db.query(`UPDATE profile_sources SET last_checked_at=clock_timestamp(),next_refresh_at=now()+interval '10 minutes',refresh_status='refreshing'
    WHERE owner=$1 AND id=$2 AND provider='github_private' AND (refresh_status<>'refreshing' OR next_refresh_at<=now())
    RETURNING last_checked_at::text AS claim`,[owner,id]);
  if(!row)return {status:'skipped'};
  try {return await readPrivateRepo(db,owner,id,c,row.claim,manual);}
  catch(error){
    await db.query(`UPDATE profile_sources SET refresh_status='error',next_refresh_at=now()+interval '2 hours'
      WHERE owner=$1 AND id=$2 AND last_checked_at::text=$3`,[owner,id,row.claim]);
    throw error;
  }
}

export async function runPrivateRefresh(db:Pool,c:BeforehiConfig){
  if(!githubPrivateEnabled(c))return;
  const {rows}=await db.query(`SELECT id,owner FROM profile_sources WHERE provider='github_private' AND next_refresh_at<=now()
    ORDER BY next_refresh_at,id LIMIT 2`);
  await Promise.allSettled(rows.map(row=>refreshPrivateRepo(db,row.owner,row.id,c,false)));
}
