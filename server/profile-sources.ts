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
import { parseLinkedinArchive, publicProfessionalFacts, readmeExcerpts } from './professional-profile.ts';

const providers=['github','linkedin','website'] as const;
type InternalProvider='linkedin_archive';
type Provider=typeof providers[number];
export type ProfileFact={kind:string;text:string;subject?:string;from?:string;to?:string;observedAt?:string;url?:string;private?:boolean};
type Project={name:string;description:string;url:string};
export type Source={provider:Provider|InternalProvider;url:string;label:string;summary:string;projects:Project[];facts?:ProfileFact[]};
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
  const {rows}=await db.query<{onboarding_step:Step;private_login?:string;sources:SavedSource[]}>(`
    SELECT a.onboarding_step,(SELECT o.login FROM github_private_oauth o WHERE o.owner=a.id) AS private_login,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'provider',s.provider,'url',s.url,'label',s.label,'summary',CASE WHEN s.provider='linkedin_archive' THEN '' ELSE s.summary END,'projects',s.projects,'refresh_status',s.refresh_status,'last_checked_at',s.last_checked_at,'last_success_at',s.last_success_at,'next_refresh_at',s.next_refresh_at,'github_authorized_at',s.github_authorized_at)
      ORDER BY s.created_at,s.id) FROM profile_sources s WHERE s.owner=a.id AND s.provider IN ('github','linkedin','website','linkedin_archive')),'[]') AS sources FROM accounts a WHERE a.id=$1`,[owner]);
  const account=rows[0];
  if(!account)throw problem(404,'Account not found.');
  const draft_about=[...new Set(account.sources.filter(source=>providers.includes(source.provider as Provider)).map(source=>source.summary).filter(Boolean))].join(' ').slice(0,320);
  return {step:account.onboarding_step,sources:account.sources,draft_about,github_oauth:Boolean(githubSettings(config)),github_private_login:account.private_login};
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

function linkedinProfileUrl(input:unknown) {
  const href=typeof input==='string'?eventPageUrl(input):'';
  if(!href)return '';
  const url=new URL(href);
  const slug=/^\/in\/([a-z0-9_%.\-]{2,140})\/?$/i.exec(url.pathname)?.[1];
  return slug&&/^(?:www\.|[a-z]{2}\.)?linkedin\.com$/i.test(url.hostname)?
    'https://www.linkedin.com/in/'+slug.toLowerCase():'';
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
  const profile=linkedinProfileUrl(href);
  if(profile)return profile;
  throw problem(400,'Use your public LinkedIn profile link.');
}

async function saveSource(c:PoolClient,owner:string,source:Source) {
  const existing=(await c.query<SavedSource>(`
    SELECT id,provider,url,label,summary,projects,facts FROM profile_sources WHERE owner=$1 AND provider=$2 AND url=$3`,
  [owner,source.provider,source.url])).rows[0];
  if(existing&&!source.summary&&!source.facts?.length&&!source.projects.length&&existing.summary)return existing;
  if(!existing) {
    const {rows:[{count}]}=await c.query<{count:number}>('SELECT count(*)::int FROM profile_sources WHERE owner=$1',[owner]);
    if(count>=12)throw problem(409,'Remove a source before adding another.');
  }
  const initialStatus=source.summary||source.projects.length||source.facts?.length?'ok':'missing';
  const {rows}=await c.query<SavedSource>(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects,facts,last_checked_at,last_success_at,next_refresh_at,refresh_status)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,now(),CASE WHEN $9='ok' THEN now() ELSE NULL END,CASE WHEN $3='github' THEN now()+interval '1 day' WHEN $3<>'linkedin_archive' THEN now()+interval '7 days' END,$9) ON CONFLICT(owner,provider,url) DO UPDATE SET
      label=EXCLUDED.label,summary=EXCLUDED.summary,projects=EXCLUDED.projects,facts=EXCLUDED.facts,last_checked_at=now(),last_success_at=COALESCE(EXCLUDED.last_success_at,profile_sources.last_success_at),next_refresh_at=EXCLUDED.next_refresh_at,refresh_status=EXCLUDED.refresh_status
    RETURNING id,provider,url,label,summary,projects,facts`,
  [randomUUID(),owner,source.provider,source.url,source.label,source.summary,JSON.stringify(source.projects),JSON.stringify(source.facts??[]),initialStatus]);
  return rows[0];
}

async function githubJson(config:BeforehiConfig,path:string,signal:AbortSignal,token?:string) {
  const headers:Record<string,string>={accept:'application/vnd.github+json','user-agent':'beforeHi'};
  if(token)headers.authorization='Bearer '+token;
  const response=await (config.fetcher??fetch)(new URL(path,'https://api.github.com'),{headers,signal,redirect:'error'});
  return JSON.parse(await boundedBody(response,400_000));
}

async function githubSource(config:BeforehiConfig,login:string,label:string,signal:AbortSignal,token?:string,refresh=false):Promise<Source> {
  async function optional(path:string){
    try {return await githubJson(config,path,signal,token);}
    catch(error){
      const status=(error as {status?:number}).status;
      if(refresh&&status!==404&&status!==409)throw error;
    }
  }
  const url='https://github.com/'+login.toLowerCase();
  const response=await githubJson(config,'/users/'+login+'/repos?sort=pushed&per_page=30&type=owner',signal,token);
  if(!Array.isArray(response))throw Error('Invalid GitHub project list.');
  const visible=response.filter(repo=>repo?.private===false&&!repo.fork&&!repo.archived&&
    typeof repo.name==='string'&&/^[a-z0-9_.-]+$/i.test(repo.name));
  const projects:Project[]=visible.map(repo=>({name:profileText(repo.name,90),description:profileText(repo.description,180),
    url:url+'/'+encodeURIComponent(repo.name)}));
  const summary=projects.slice(0,3).map(item=>[item.name,item.description].filter(Boolean).join(' — ')).join('; ').slice(0,280);
  const facts:ProfileFact[]=projects.flatMap((project,i)=>[
    {kind:'project',text:project.description||project.name,subject:project.name,url:project.url},
    ...(Array.isArray(visible[i].topics)?visible[i].topics:[]).slice(0,16).map((topic:string)=>({
      kind:'topic',text:profileText(topic,90),subject:project.name,url:project.url})),
  ]);
  const authored=await optional('/search/issues?q='+encodeURIComponent('author:'+login+' is:pr is:public')+
    '&sort=created&order=desc&per_page=20');
  for(const pr of Array.isArray(authored?.items)?authored.items:[]){
    const name=/^https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)$/.exec(pr.repository_url)?.[1];
    if(name&&pr.user?.login?.toLowerCase()===login.toLowerCase()&&pr.title)
      facts.push({kind:'pull_request',text:profileText(pr.title,180),subject:name.toLowerCase().startsWith(login.toLowerCase()+'/')?name.slice(login.length+1):name,observedAt:pr.created_at,url:pr.html_url});
  }
  const activity=await Promise.all(projects.slice(0,4).map(async project=>{
    const path='/repos/'+login+'/'+encodeURIComponent(project.name);
    const [commits,readme]=await Promise.all([
      optional(path+'/commits?author='+encodeURIComponent(login)+'&per_page=3'),
      optional(path+'/readme'),
    ]);
    const result:ProfileFact[]=[];
    for(const commit of Array.isArray(commits)?commits:[]){
      if(commit.author?.login?.toLowerCase()!==login.toLowerCase())continue;
      const text=profileText(commit.commit?.message,180),date=commit.commit?.author?.date;
      if(text&&date&&Number.isFinite(Date.parse(date)))result.push({kind:'commit',subject:project.name,text,observedAt:date,url:commit.html_url});
    }
    if(readme?.encoding==='base64'&&typeof readme.content==='string'){
      const paragraphs=readmeExcerpts(Buffer.from(readme.content,'base64').toString('utf8'));
      for(const text of paragraphs)result.push({kind:'readme',text,subject:project.name,url:project.url});
    }
    return result;
  }));
  facts.push(...activity.flat());
  return {provider:'github',url,label:label||login,summary,projects,facts};
}

async function websiteSource(url:string,config:BeforehiConfig):Promise<Source> {
  const page=await readPublicHtml(url,AbortSignal.timeout(7000),config.fetcher).catch(()=>undefined);
  if(!page)return {provider:'website',url,label:new URL(url).hostname,summary:'',projects:[]};
  const $=load(page.html);
  const label=profileText($('meta[property="og:title"]').attr('content')||$('title').first().text(),100)||new URL(page.href).hostname;
  const description=profileText($('meta[property="og:description"]').attr('content')||$('meta[name="description"]').attr('content')||
    $('main p,article p').first().text(),165);
  const summary=label+(description?' — '+description:'');
  const projects=$('main h1,main h2,main h3,article h1,article h2,article h3').toArray().slice(0,12).map(h=>({name:profileText($(h).text(),90),description:profileText($(h).nextAll('p').first().text(),140),url:page.href})).filter(x=>x.name);
  return {provider:'website',url,label,summary,projects:projects.length?projects:[{name:label,description,url:page.href}]};
}

function profileObject(value:unknown):Record<string,unknown> {
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
}

async function publicLinkedinSource(url:string,fetcher:typeof fetch):Promise<Source|undefined> {
  // url is the normalized www.linkedin.com profile URL. A redirect can lead to a sign-in page.
  const response=await fetcher(url,{headers:{accept:'text/html'},redirect:'manual',signal:AbortSignal.timeout(6500)});
  if(!response.ok||!/^text\/html\b/i.test(response.headers.get('content-type')??'')) {
    await response.body?.cancel();
    return;
  }
  const $=load(await boundedBody(response,2_500_000));
  const canonical=linkedinProfileUrl($('link[rel="canonical"]').attr('href'));
  if(canonical&&canonical!==url)return;
  const person=$('script[type="application/ld+json"]').toArray().slice(0,12).flatMap(node=>{
    try {
      const root:unknown=JSON.parse($(node).text());
      const graph=profileObject(root)['@graph'];
      const entries=Array.isArray(root)?root:Array.isArray(graph)?graph:[profileObject(root).mainEntity,root];
      return entries.slice(0,200).map(profileObject);
    } catch {return [];}
  }).find(entry=>entry['@type']==='Person'&&linkedinProfileUrl(entry.url)===url);

  const headline=canonical===url?profileText($('.top-card-layout__headline').first().text(),170):'';
  const label=profileText(person?.name,100)||
    (canonical===url?profileText($('h1.top-card-layout__title').first().text(),100):'');
  if(!label)return;
  const role=Array.isArray(person?.jobTitle)?person.jobTitle[0]:person?.jobTitle;
  const employer=Array.isArray(person?.worksFor)?person.worksFor[0]:person?.worksFor;
  const work=headline||[profileText(role,100),profileText(profileObject(employer).name,100)].filter(Boolean).join(' · ');
  const about=profileText(person?.description,240);
  const summary=[work,about].filter((part,index,parts)=>part&&parts.indexOf(part)===index).join(' — ').slice(0,280);
  const facts=publicProfessionalFacts($,person,url).flatMap(fact=>{
    const text=profileText(fact.text,650);
    return text?[{...fact,text,subject:profileText(fact.subject,120)||undefined}]:[];
  });
  if(summary)facts.unshift({kind:'profile',text:summary,subject:label,url});
  const projects=facts.filter(f=>f.kind==='project').map(f=>({name:f.subject||f.text.slice(0,90),description:f.text,url:f.url||url}));
  return facts.length?{provider:'linkedin',url,label,summary,projects,facts}:undefined;
}

async function linkedinSource(db:Pool,owner:string,url:string,config:BeforehiConfig):Promise<Source> {
  const publicSource=await publicLinkedinSource(url,config.fetcher??fetch).catch(()=>undefined);
  if(publicSource)return publicSource;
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
    await c.query(`UPDATE profile_sources SET github_authorized_at=now()
      WHERE owner=$1 AND provider='github' AND url=$2`,[state.owner,source.url]);
  });
  return true;
}

async function refreshOne(db:Pool,config:BeforehiConfig,row:any) {
  if(!['github','linkedin','website'].includes(row.provider)) return {id:row.id,status:'skipped'};
  try {
    let source:Source|undefined;
    if(row.provider==='github') source=await githubSource(config,new URL(row.url).pathname.slice(1),row.label,AbortSignal.timeout(12000),undefined,true);
    else if(row.provider==='linkedin') source=await publicLinkedinSource(row.url,config.fetcher??fetch);
    else source=await websiteSource(row.url,config);
    if(!source || (!source.summary && !source.projects.length && !(source.facts?.length))) throw Error('No public profile data');
    const result=await db.query(`UPDATE profile_sources SET label=$3,summary=$4,projects=$5::jsonb,facts=$6::jsonb,last_checked_at=now(),last_success_at=now(),next_refresh_at=now()+CASE WHEN provider='github' THEN interval '1 day' ELSE interval '7 days' END,refresh_status='ok' WHERE id=$1 AND owner=$2 AND provider=$7 AND last_checked_at::text=$8 RETURNING id`,[row.id,row.owner,source.label,source.summary,JSON.stringify(source.projects),JSON.stringify(source.facts??[]),row.provider,row.claimed_at]);
    return {id:row.id,status:result.rowCount?'ok':'skipped'};
  } catch { await db.query(`UPDATE profile_sources SET next_refresh_at=now()+CASE WHEN provider='github' THEN interval '1 day' ELSE interval '7 days' END,refresh_status='error' WHERE id=$1 AND owner=$2 AND provider=$3 AND last_checked_at::text=$4`,[row.id,row.owner,row.provider,row.claimed_at]); return {id:row.id,status:'error'}; }
}

/** Refresh due public sources. Safe to call from a worker; failures retain prior facts. */
export async function refreshProfileSources(db:Pool,config:BeforehiConfig,opts:{owner?:string;force?:boolean}={}) {
  const {rows}=await db.query<any>(`WITH claimed AS (SELECT id FROM profile_sources WHERE ($1::uuid IS NULL OR owner=$1::uuid) AND ($2::boolean OR next_refresh_at IS NULL OR next_refresh_at<=now()) AND provider IN ('github','linkedin','website') ORDER BY next_refresh_at NULLS FIRST LIMIT 2 FOR UPDATE SKIP LOCKED)
    UPDATE profile_sources s SET last_checked_at=now(),next_refresh_at=now()+interval '5 minutes',refresh_status='refreshing' FROM claimed c WHERE s.id=c.id RETURNING s.id,s.owner,s.provider,s.url,s.label,s.last_checked_at::text AS claimed_at`,[opts.owner??null,!!opts.force]);
  const results=[];
  for(const row of rows) results.push(await refreshOne(db,config,row));
  return results;
}

export async function refreshProfileSource(db:Pool,config:BeforehiConfig,owner:string,id:string) {
  const {rows}=await db.query(`UPDATE profile_sources SET refresh_status='refreshing',last_checked_at=clock_timestamp(),
    next_refresh_at=now()+interval '5 minutes' WHERE id=$1 AND owner=$2 AND provider IN ('github','website','linkedin')
    AND (refresh_status<>'refreshing' OR next_refresh_at<=now()) RETURNING id,owner,provider,url,label,last_checked_at::text AS claimed_at`,[id,owner]);
  if(rows[0])return refreshOne(db,config,rows[0]);
  const existing=await db.query('SELECT provider FROM profile_sources WHERE id=$1 AND owner=$2',[id,owner]);
  if(!existing.rowCount)throw problem(404,'Profile source not found.');
  return {id,status:'skipped'};
}

export async function importLinkedinArchive(db:Pool,p:Principal,input:Buffer|Uint8Array) {
  telegramOnly(p);
  let facts:ProfileFact[];
  try {facts=parseLinkedinArchive(Buffer.from(input));} catch {throw problem(400,'Could not read this LinkedIn export. Choose a valid ZIP archive.');}
  const label='LinkedIn archive';
  if(!facts.length)throw problem(400,'Archive did not contain supported LinkedIn professional data.');
  const source:Source={provider:'linkedin_archive',url:'urn:beforehi:linkedin-export',label,summary:'',projects:[],facts};
  return transaction(db,async c=>{await lockPrincipal(c,p);return saveSource(c,p.account,source);});
}
