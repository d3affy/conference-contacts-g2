import { createHash, randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import type { Pool, PoolClient } from 'pg';
import { lockPrincipal, telegramOnly } from './accounts.ts';
import type { Principal } from './accounts.ts';
import { newToken } from './auth-telegram.ts';
import { paidOwner, ResearchBudget } from './budget.ts';
import { ChatTools } from './chat-tools.ts';
import { permittedChatText } from './chat-title.ts';
import type { BeforehiConfig } from './config.ts';
import { digest, transaction } from './db.ts';
import { eventPageUrl } from './event-links.ts';
import { field, fields, problem } from './input.ts';
import { boundedBody } from './providers.ts';
import { readPublicHtml } from './public-event-pages.ts';

const providers=['github','linkedin','website'] as const;
type Provider=typeof providers[number];
type Project={name:string;description:string;url:string};
type Source={provider:Provider;url:string;label:string;summary:string;projects:Project[]};
type SavedSource=Source&{id:string};
type Step='calendar'|'profile'|'goal'|'done';
const githubLogin=/^[a-z0-9][a-z0-9-]{0,38}$/i;

function profileText(value:unknown,length:number) {
  return typeof value==='string'?permittedChatText(value).replace(/\[(?:link|email|removed|phone)\]/g,'')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim().slice(0,length):'';
}

function githubSettings(config:BeforehiConfig) {
  if(!config.githubClientId||!config.githubClientSecret||!config.githubRedirectUri)return;
  try {
    const callback=new URL(config.githubRedirectUri);
    const loopback=['127.0.0.1','[::1]'].includes(callback.hostname);
    if(callback.pathname!=='/api/v1/profile/github/callback'||callback.search||callback.hash||callback.username||callback.password||
      callback.protocol!=='https:'&&!(loopback&&callback.protocol==='http:')||
      config.origin&&!loopback&&callback.origin!==new URL(config.origin).origin)return;
    return {client_id:config.githubClientId,client_secret:config.githubClientSecret,redirect_uri:callback.href};
  } catch {return;}
}

export async function readProfileSetup(db:Pool,owner:string,config:BeforehiConfig) {
  const {rows}=await db.query<{onboarding_step:Step;sources:SavedSource[]}>(`
    SELECT a.onboarding_step,COALESCE((SELECT jsonb_agg(to_jsonb(s)-'owner'-'created_at' ORDER BY s.created_at,s.id)
      FROM profile_sources s WHERE s.owner=a.id),'[]') AS sources FROM accounts a WHERE a.id=$1`,[owner]);
  const account=rows[0];
  if(!account)throw problem(404,'Account not found.');
  const draft_about=[...new Set(account.sources.map(source=>source.summary).filter(Boolean))].join(' ').slice(0,320);
  return {step:account.onboarding_step,sources:account.sources,draft_about,github_oauth:Boolean(githubSettings(config))};
}

export async function advanceProfileSetup(db:Pool,p:Principal,value:unknown,config:BeforehiConfig) {
  telegramOnly(p);
  const {step}=fields(value);
  if(step!=='profile'&&step!=='goal'&&step!=='done')throw problem(400,'Invalid setup step.');
  await transaction(db,async c=>{
    await lockPrincipal(c,p);
    await c.query(`UPDATE accounts SET onboarding_step=$2 WHERE id=$1 AND
      array_position(ARRAY['calendar','profile','goal','done'],onboarding_step) <
      array_position(ARRAY['calendar','profile','goal','done'],$2::text)`,[p.account,step]);
  });
  return readProfileSetup(db,p.account,config);
}

function normalizedSource(provider:Provider,input:string) {
  const href=eventPageUrl(input);
  if(!href)throw problem(400,'Enter a public HTTPS link.');
  const url=new URL(href);
  if(provider==='website')return href;
  if(provider==='github') {
    const login=url.pathname.split('/')[1];
    if(url.hostname==='github.com'&&githubLogin.test(login)&&url.pathname.replace(/\/$/,'')==='/'+login)
      return 'https://github.com/'+login.toLowerCase();
    throw problem(400,'Use a public GitHub profile link.');
  }
  const slug=/^\/in\/([a-z0-9_%.\-]{2,140})\/?$/i.exec(url.pathname)?.[1];
  if(slug&&/^(?:www\.|[a-z]{2}\.)?linkedin\.com$/i.test(url.hostname))return 'https://www.linkedin.com/in/'+slug.toLowerCase();
  throw problem(400,'Use your public LinkedIn profile link.');
}

async function saveSource(c:PoolClient,owner:string,source:Source) {
  const existing=(await c.query<SavedSource>(`
    SELECT id,provider,url,label,summary,projects FROM profile_sources WHERE owner=$1 AND provider=$2 AND url=$3`,
  [owner,source.provider,source.url])).rows[0];
  if(existing&&!source.summary&&existing.summary)return existing;
  if(!existing) {
    const {rows:[{count}]}=await c.query<{count:number}>('SELECT count(*)::int FROM profile_sources WHERE owner=$1',[owner]);
    if(count>=12)throw problem(409,'Remove a source before adding another.');
  }
  const {rows}=await c.query<SavedSource>(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) ON CONFLICT(owner,provider,url) DO UPDATE SET
      label=EXCLUDED.label,summary=EXCLUDED.summary,projects=EXCLUDED.projects
    RETURNING id,provider,url,label,summary,projects`,
  [randomUUID(),owner,source.provider,source.url,source.label,source.summary,JSON.stringify(source.projects)]);
  return rows[0];
}

async function githubJson(config:BeforehiConfig,path:string,signal:AbortSignal,token?:string) {
  const headers:Record<string,string>={accept:'application/vnd.github+json','user-agent':'beforeHi'};
  if(token)headers.authorization='Bearer '+token;
  const response=await (config.fetcher??fetch)(new URL(path,'https://api.github.com'),{headers,signal,redirect:'error'});
  return JSON.parse(await boundedBody(response,400_000));
}

async function githubSource(config:BeforehiConfig,login:string,label:string,signal:AbortSignal,token?:string):Promise<Source> {
  const url='https://github.com/'+login.toLowerCase();
  const response=await githubJson(config,'/users/'+login+'/repos?sort=pushed&per_page=30&type=owner',signal,token);
  if(!Array.isArray(response))throw Error('Invalid GitHub project list.');
  const projects=response.filter(repo=>repo&&repo.private===false&&!repo.fork&&!repo.archived&&typeof repo.name==='string').slice(0,6)
    .map(repo=>({name:profileText(repo.name,90),description:profileText(repo.description,140),url:url+'/'+encodeURIComponent(repo.name)}));
  const summary=projects.slice(0,3).map(item=>[item.name,item.description].filter(Boolean).join(' — ')).join('; ').slice(0,280);
  return {provider:'github',url,label:label||login,summary,projects};
}

async function websiteSource(url:string,config:BeforehiConfig):Promise<Source> {
  const page=await readPublicHtml(url,AbortSignal.timeout(7000),config.fetcher).catch(()=>undefined);
  if(!page)return {provider:'website',url,label:new URL(url).hostname,summary:'',projects:[]};
  const $=load(page.html);
  const label=profileText($('meta[property="og:title"]').attr('content')||$('title').first().text(),100)||new URL(page.href).hostname;
  const description=profileText($('meta[property="og:description"]').attr('content')||$('meta[name="description"]').attr('content')||
    $('main p,article p').first().text(),165);
  const summary=label+(description?' — '+description:'');
  return {provider:'website',url,label,summary,projects:[{name:label,description,url:page.href}]};
}

async function linkedinSource(db:Pool,owner:string,url:string,config:BeforehiConfig):Promise<Source> {
  const pending:Source={provider:'linkedin',url,label:'LinkedIn profile',summary:'',projects:[]};
  const price=process.env.BEFOREHI_PDL_MICRO_USD;
  const key=process.env.PDL_API_KEY;
  if(!key||!price||!/^\d{1,6}$/u.test(price)||Number(price)>100_000||!await paidOwner(db,owner))return pending;
  const budget=new ResearchBudget(db,randomUUID(),Date.now()+6500,'development',1);
  const tools=new ChatTools(budget,{pdl:key,pdlMicroUsd:Number(price)},config.fetcher);
  const [lead]=tools.seed(url);
  if(!lead)return pending;
  const {items}=await tools.invoke('lookup_professional_profile',{source:lead.id});
  const hit=items[0];
  if(!hit)return pending;
  const [name,...work]=hit.text.split(' · ');
  return {...pending,label:profileText(name,100)||pending.label,summary:profileText(work.join(' · '),200)};
}

export async function addProfileSource(db:Pool,p:Principal,value:unknown,config:BeforehiConfig) {
  telegramOnly(p);
  const body=fields(value);
  const provider=providers.find(candidate=>candidate===body.provider);
  if(!provider)throw problem(400,'Choose a profile source.');
  const url=normalizedSource(provider,field(body.url,500,'public profile link'));
  let source:Source;
  if(provider==='github') {
    const login=new URL(url).pathname.slice(1);
    source=await githubSource(config,login,login,AbortSignal.timeout(7500)).catch(()=>{
      throw problem(422,'Could not read this GitHub profile. Check the link or try again.');
    });
  } else if(provider==='linkedin')source=await linkedinSource(db,p.account,url,config);
  else source=await websiteSource(url,config);
  return transaction(db,async c=>{await lockPrincipal(c,p);return saveSource(c,p.account,source);});
}

export async function deleteProfileSource(db:Pool,p:Principal,id:string) {
  telegramOnly(p);
  await transaction(db,async c=>{
    await lockPrincipal(c,p);
    if(!(await c.query('DELETE FROM profile_sources WHERE owner=$1 AND id=$2',[p.account,id])).rowCount)
      throw problem(404,'Profile source not found.');
  });
}

export async function startGithubProfile(db:Pool,p:Principal,config:BeforehiConfig) {
  telegramOnly(p);
  const settings=githubSettings(config);
  if(!settings)throw problem(503,'GitHub sign-in is unavailable. You can still add a public GitHub profile.');
  const state=newToken(),verifier=newToken();
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  await transaction(db,async c=>{
    await lockPrincipal(c,p);
    await c.query("DELETE FROM oauth_states WHERE expires_at<=now() OR (session_hash=$1 AND provider='github')",[p.sessionHash]);
    await c.query(`INSERT INTO oauth_states(hash,owner,session_hash,verifier,expires_at,provider)
      VALUES($1,$2,$3,$4,now()+interval '10 minutes','github')`,[digest(state),p.account,p.sessionHash,verifier]);
  });
  const url=new URL('https://github.com/login/oauth/authorize');
  url.search=new URLSearchParams({client_id:settings.client_id,redirect_uri:settings.redirect_uri,scope:'',state,
    code_challenge:challenge,code_challenge_method:'S256',allow_signup:'false'}).toString();
  return {authorization_url:url.href};
}

export async function finishGithubProfile(db:Pool,config:BeforehiConfig,query:{state?:string;code?:string;error?:string}) {
  const settings=githubSettings(config);
  if(!settings)throw problem(503,'GitHub sign-in is unavailable.');
  if(typeof query.state!=='string'||!/^[a-z0-9_-]{43}$/i.test(query.state))throw problem(400,'GitHub authorization expired.');
  const {rows:[state]}=await db.query<{owner:string;session_hash:string;verifier:string}>(`
    DELETE FROM oauth_states o USING telegram_sessions s WHERE o.hash=$1 AND o.provider='github' AND o.expires_at>now()
      AND s.token_hash=o.session_hash AND s.expires_at>now() RETURNING o.owner,o.session_hash,o.verifier`,[digest(query.state)]);
  if(!state)throw problem(400,'GitHub authorization expired.');
  if(query.error)return false;
  const code=field(query.code,2048,'GitHub authorization');
  const signal=AbortSignal.timeout(12_000);
  let source:Source;
  try {
    const response=await (config.fetcher??fetch)('https://github.com/login/oauth/access_token',{
      method:'POST',body:new URLSearchParams({...settings,code,code_verifier:state.verifier}),redirect:'error',signal,
      headers:{accept:'application/json'},
    });
    const {access_token:token}=JSON.parse(await boundedBody(response,16_000));
    if(typeof token!=='string'||!token)throw Error('GitHub token missing.');
    const account=await githubJson(config,'/user',signal,token);
    if(typeof account?.login!=='string'||!githubLogin.test(account.login))throw Error('GitHub profile missing.');
    source=await githubSource(config,account.login,profileText(account.name,100),signal,token);
  } catch {throw problem(502,'Could not import GitHub projects. Return to BeforeHi to try again.');}
  await transaction(db,async c=>{
    await lockPrincipal(c,{account:state.owner,sessionHash:state.session_hash,channel:'telegram'});
    await saveSource(c,state.owner,source);
  });
  return true;
}
