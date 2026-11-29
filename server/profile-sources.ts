import { saveOAuthState, consumeOAuthState, lockOAuthOwner } from './oauth-state.ts';
import { createHash, randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import type { Pool, PoolClient } from 'pg';
import { lockPrincipal } from './accounts.ts';
import { invalidateSourceDescription,scheduleSourceDescription,type DescriptionStatus } from './automatic-profile.ts';
import { allowedPrivateSources,githubPrivateEnabled } from './github-private.ts';
import type { Principal } from './accounts.ts';
import { newToken } from './auth-telegram.ts';
import { paidOwner, ResearchBudget } from './budget.ts';
import { ChatTools } from './chat-tools.ts';
import { permittedChatText } from './chat-title.ts';
import type { BeforehiConfig } from './config.ts';
import { transaction } from './db.ts';
import { eventPageUrl } from './event-links.ts';
import { field, fields, problem } from './input.ts';
import { boundedBody } from './providers.ts';

import { readPublicHtml } from './public-event-pages.ts';
import { linkedinProfileUrl, parallelLinkedinPage } from './parallel-linkedin.ts';
import { boundedAbout, cachedLinkedinProfile, parseLinkedinArchive, publicProfessionalFacts, readmeExcerpts } from './professional-profile.ts';
import { importedProjectIdentities, listProjectExclusions, restoreImportedProjects, visibleSource } from './project-exclusions.ts';

const providers=['github','linkedin','website'] as const;
type InternalProvider='linkedin_archive';
type Provider=typeof providers[number];
type LinkedinIndex='exa'|'parallel';
export type ProfileFact={kind:string;text:string;subject?:string;from?:string;to?:string;observedAt?:string;url?:string;private?:boolean;cached?:true;index?:LinkedinIndex};
type Project={name:string;description:string;url:string};
export type Source={provider:Provider|InternalProvider;url:string;label:string;summary:string;projects:Project[];facts?:ProfileFact[];/** Direct self-description, intentionally transient until persisted by orchestration. */aboutText?:string};
type SavedSource=Source&{id:string};
type Step='calendar'|'profile'|'goal'|'done';
const githubLogin=/^[a-z0-9][a-z0-9-]{0,38}$/i;
const githubAccountNotFound = 'Couldn’t find that GitHub account.';
const duplicateSourceMessage:Record<Provider,string>={
  github:'This GitHub account is already added.',
  linkedin:'This LinkedIn profile is already added.',
  website:'This website is already added.',
};
const noProfileDataMessage:Record<Provider,string>={
  github:'Couldn’t import public details from this GitHub account.',
  linkedin:'Couldn’t import public details from this LinkedIn profile. Check the link or import your LinkedIn archive.',
  website:'Couldn’t import public details from this website. Check the address or try a project page.',
};

function hasProfileData(source:Source) {
  return Boolean(source.summary||source.projects.length||source.facts?.some(fact=>fact.text));
}

function profileText(value:unknown,length:number) {
  return typeof value==='string'?permittedChatText(value).replace(/\[(?:link|email|removed|phone)\]/g,'')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim().slice(0,length):'';
}
function aboutValue(value:unknown) {
  return typeof value==='string'?boundedAbout(value)||undefined:undefined;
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
  const {rows}=await db.query<{onboarding_step:Step;private_login?:string;sources:SavedSource[];status:DescriptionStatus|null;description:string|null;private_ids:string[]|null;importing_private:boolean}>(`
    SELECT a.onboarding_step,d.status,d.description,d.private_ids,(SELECT o.login FROM github_private_oauth o WHERE o.owner=a.id) AS private_login,
      EXISTS(SELECT FROM profile_sources s WHERE s.owner=a.id AND s.provider='github_private' AND s.last_success_at IS NULL
        AND s.refresh_status IN ('pending','refreshing')) AS importing_private,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'provider',s.provider,'url',s.url,'label',s.label,'summary',CASE WHEN s.provider='linkedin_archive' THEN '' ELSE s.summary END,'projects',s.projects,'facts',s.facts,'refresh_status',s.refresh_status,'last_checked_at',s.last_checked_at,'last_success_at',s.last_success_at,'next_refresh_at',s.next_refresh_at,'github_authorized_at',s.github_authorized_at,
      'cached',(s.facts->0->>'cached'='true') IS TRUE)
      ORDER BY s.created_at,s.id) FROM profile_sources s WHERE s.owner=a.id AND s.provider IN ('github','linkedin','website','linkedin_archive')),'[]') AS sources
      FROM accounts a LEFT JOIN source_descriptions d ON d.owner=a.id WHERE a.id=$1`,[owner]);
  const account=rows[0];
  if(!account)throw problem(404,'Account not found.');
  const exclusions=await listProjectExclusions(db,owner);
  const visibleSources=account.sources.map(source=>visibleSource(source,exclusions));
  const outputSources=visibleSources.map(({facts:_,...source})=>source);
  let draft_about=account.description??[...new Set(visibleSources.filter(source=>providers.includes(source.provider as Provider)).map(source=>source.summary).filter(Boolean))].join(' ').slice(0,320);
  let description_status=account.importing_private?'pending' as const:account.status??undefined;
  if(draft_about&&account.private_ids?.length) {
    const allowed=await allowedPrivateSources(db,owner,config);
    if(account.private_ids.some(id=>!allowed.has(id))) {
      draft_about='';
      if(description_status==='ready')description_status='failed';
    }
  }
  return {step:account.onboarding_step,sources:outputSources,draft_about,description_status,
    github_oauth:Boolean(githubSettings(config)),github_private:githubPrivateEnabled(config),github_private_login:account.private_login};
}

export async function advanceProfileSetup(db:Pool,p:Principal,value:unknown,config:BeforehiConfig) {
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

function githubProfileUrl(input: string) {
  let login = input.replace(/^@/, '');
  if (!githubLogin.test(login)) {
    const address = input.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, 'https://github.com/');
    const href = eventPageUrl(address);
    if (!href) return '';
    const url = new URL(href);
    if (url.hostname !== 'github.com') return '';
    login = url.pathname.slice(1).replace(/\/$/, '');
  }
  return githubLogin.test(login) ? 'https://github.com/' + login.toLowerCase() : '';
}

function normalizedSource(provider:Provider,input:string) {
  if (provider === 'github') {
    const profile = githubProfileUrl(input);
    if (profile) return profile;
    throw problem(400, githubAccountNotFound);
  }
  const address=provider==='website'&&!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)?'https://'+input:input;
  const href=eventPageUrl(address);
  if(!href)throw problem(400,provider==='website'?'Enter a public website address.':'Enter a public HTTPS link.');
  if(provider==='website')return href;
  const profile=linkedinProfileUrl(href);
  if(profile)return profile;
  throw problem(400,'Use your public LinkedIn profile link.');
}

function websiteSourceKey(address:string) {
  const href=eventPageUrl(address);
  if(!href)return address;
  const url=new URL(href);
  return url.hostname.replace(/^www\./,'')+url.pathname.replace(/\/$/,'')+url.search;
}

async function findSavedSource(db:Pool|PoolClient,owner:string,provider:Source['provider'],url:string) {
  const website=provider==='website';
  const {rows}=await db.query<SavedSource>(`
    SELECT id,provider,url,label,summary,projects,facts FROM profile_sources WHERE owner=$1 AND provider=$2
    ${website?'':'AND url=$3'}`,website?[owner,provider]:[owner,provider,url]);
  if(!website)return rows[0];
  const key=websiteSourceKey(url);
  return rows.find(source=>websiteSourceKey(source.url)===key);
}

async function saveSource(c:PoolClient,owner:string,source:Source,duplicateMessage?:string,language?:unknown) {
  const existing=await findSavedSource(c,owner,source.provider,source.url);
  if(existing&&duplicateMessage)throw problem(409,duplicateMessage);
  if(!existing) {
    const {rows:[{count}]}=await c.query<{count:number}>('SELECT count(*)::int FROM profile_sources WHERE owner=$1',[owner]);
    if(count>=12)throw problem(409,'Remove a source before adding another.');
  }
  const sourceId=existing?.id??randomUUID();
  const {rows}=await c.query<SavedSource>(`INSERT INTO profile_sources(id,owner,provider,url,label,summary,projects,facts,last_checked_at,last_success_at,next_refresh_at,refresh_status)
    VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,now(),now(),CASE WHEN $3='github' THEN now()+interval '1 day' WHEN $3<>'linkedin_archive' THEN now()+interval '7 days' END,'ok') ON CONFLICT(owner,provider,url) DO UPDATE SET
      label=EXCLUDED.label,summary=EXCLUDED.summary,projects=EXCLUDED.projects,facts=EXCLUDED.facts,last_checked_at=now(),last_success_at=now(),next_refresh_at=EXCLUDED.next_refresh_at,refresh_status=EXCLUDED.refresh_status
    RETURNING id,provider,url,label,summary,projects,facts`,
  [sourceId,owner,source.provider,source.url,source.label,source.summary,JSON.stringify(source.projects),JSON.stringify(source.facts??[])]);
  const restored=await restoreImportedProjects(c,owner,importedProjectIdentities(source));
  const exclusions=await listProjectExclusions(c,owner);
  if(!existing)await scheduleSourceDescription(c,owner,visibleSource(source,exclusions).aboutText,language);
  else if(restored)await invalidateSourceDescription(c,owner);
  return visibleSource(rows[0],exclusions);
}

async function githubJson(config:BeforehiConfig,path:string,signal:AbortSignal,token?:string) {
  const headers:Record<string,string>={accept:'application/vnd.github+json','user-agent':'beforeHi'};
  if(token)headers.authorization='Bearer '+token;
  const response=await (config.fetcher??fetch)(new URL(path,'https://api.github.com'),{headers,signal,redirect:'error'});
  return JSON.parse(await boundedBody(response,400_000));
}

async function githubSource(config:BeforehiConfig,login:string,label:string,signal:AbortSignal,token?:string,refresh=false,authenticatedBio?:string):Promise<Source> {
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
  const [user,authored]=await Promise.all([
    authenticatedBio?{bio:authenticatedBio}:optional('/users/'+login),
    optional('/search/issues?q='+encodeURIComponent('author:'+login+' is:pr is:public')+'&sort=created&order=desc&per_page=20'),
  ]);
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
  const aboutText=aboutValue(user?.bio);
  const bio=profileText(user?.bio,650);
  if(bio)facts.unshift({kind:'profile',text:bio,url});
  const source:Source={provider:'github',url,label:label||login,summary,projects,facts,aboutText};
  if(!summary)source.summary=aboutText??bio;
  return source;
}

async function readWebsitePage(url:string,signal:AbortSignal,config:BeforehiConfig) {
  const page=await readPublicHtml(url,signal,config.fetcher).catch(()=>undefined);
  if(!page)return;
  const $=load(page.html);
  const base=new URL(page.href);
  const entities=$('script[type="application/ld+json"]').toArray().flatMap(node=>{
    try {
      const json=JSON.parse($(node).text());
      return (Array.isArray(json)?json:Array.isArray(json?.['@graph'])?json['@graph']:[json]).map(profileObject);
    } catch {return [];}
  });
  const subject=entities.find(entry=>entry['@type']==='ProfilePage')?.mainEntity;
  const person=[profileObject(subject),...entities].find(entry=>entry['@type']==='Person'&&(
    entry===subject||(typeof subject==='object'&&entry['@id']&&entry['@id']===profileObject(subject)['@id'])||
    typeof entry.url==='string'&&eventPageUrl(entry.url)===eventPageUrl(page.href)));
  const personalAbout=/^(?:about me|my bio(?:graphy)?|bio(?:graphy)?|обо мне|о себе|über mich)$/iu;
  const aboutLink=$('a[href]').toArray().find(node=>personalAbout.test($(node).text().trim()));
  const aboutHref=aboutLink&&$(aboutLink).attr('href');
  const aboutUrl=aboutHref&&URL.canParse(aboutHref,base)?eventPageUrl(new URL(aboutHref,base).href):undefined;
  $('script,style,nav,header,footer,form').remove();
  // Streamed React pages can carry the server-rendered main content in separate segments.
  const segments=$('div[hidden][id^="S:"]').filter((_index,node)=>/^S:[0-9a-f]+$/i.test($(node).attr('id')??''));
  $('[hidden]').not(segments).remove();
  const main=$('main,[role=main]').first();
  const content=main.length?main.add(segments):$('body');
  const label=profileText($('meta[property="og:title"]').attr('content')||$('title').first().text()||
    content.find('h1').first().text(),100);
  const description=profileText($('meta[property="og:description"]').attr('content')||$('meta[name="description"]').attr('content')||
    content.find('p').toArray().map(node=>$(node).text().trim()).find(Boolean),220);
  const links=new Map<string,Project>();
  for(const node of content.find('a[href]').toArray()) {
    const anchor=$(node);
    let target:URL;
    try { target=new URL(anchor.attr('href')!,base); } catch { continue; }
    if(target.origin!==base.origin||target.pathname===base.pathname)continue;
    const project=anchor.closest('article,[data-project],#projects,.projects');
    const collection=/^\/(?:projects|portfolio|work|case-studies)\/?$/i.test(target.pathname);
    if(!collection&&!project.length&&!anchor.is('[class*="project-card" i]'))continue;
    const href=eventPageUrl(target.href);
    const name=profileText((anchor.attr('aria-label')||anchor.text()).replace(/^(?:open|view)\s+/i,''),90);
    if(href&&name&&!links.has(href))links.set(href,{url:href,name,description:profileText(project.find('p').first().text(),180)});
  }
  // A generic site-level "About" page is often company/project copy, not the
  // owner's self-description. Only use explicit personal headings as HTML
  // fallback; Person JSON-LD remains a direct profile signal.
  const aboutHeading=$('h1,h2,h3,h4').filter((_i,node)=>personalAbout.test($(node).text().trim())).first();
  const siblings=aboutHeading.nextUntil('h1,h2,h3,h4,section,article');
  const aboutHtml=siblings.filter('p').add(siblings.find('p')).toArray().map(p=>$(p).text()).join(' ');
  const bio=person?.description||aboutHtml;
  return {href:page.href,label,description,aboutText:aboutValue(bio),bio:profileText(bio,650),
    aboutUrl,links:[...links.values()].slice(0,12)};
}

async function websiteSource(url:string,config:BeforehiConfig):Promise<Source> {
  const signal=AbortSignal.timeout(7000);
  const page=await readWebsitePage(url,signal,config);
  const source:Source={provider:'website',url,label:new URL(url).hostname,summary:'',projects:[]};
  if(!page)return source;
  source.label=page.label||source.label;
  if(page.description)source.summary=[page.label,page.description].filter(Boolean).join(' — ').slice(0,320);
  const pageOrigin=new URL(page.href).origin;
  const aboutPage=!page.bio&&page.aboutUrl&&page.aboutUrl!==page.href&&new URL(page.aboutUrl).origin===pageOrigin
    ?await readWebsitePage(page.aboutUrl,signal,config):undefined;
  const bioPage=aboutPage&&new URL(aboutPage.href).origin===pageOrigin?aboutPage:page;
  source.aboutText=bioPage.aboutText;
  const sections=await Promise.all(page.links.slice(0,3).map(link=>readWebsitePage(link.url,signal,config)));
  const projects=new Map<string,Project>();
  for(const [index,link] of page.links.entries()) {
    const section=sections[index];
    const sameOrigin=section&&new URL(section.href).origin===pageOrigin?section:undefined;
    for(const project of sameOrigin?.links.length?sameOrigin.links:[{...link,description:sameOrigin?.description||link.description}]) {
      if(project.url!==page.href)projects.set(project.url,project);
    }
  }
  source.projects=[...projects.values()].slice(0,12);
  const detailPages=source.projects.filter(project=>!project.description&&!page.links.some(link=>link.url===project.url)).slice(0,3);
  await Promise.all(detailPages.map(async project=>{
    const detail=await readWebsitePage(project.url,signal,config);
    if(detail&&new URL(detail.href).origin===pageOrigin)project.description=detail.description;
  }));
  if(bioPage.bio) {
    source.facts=[{kind:'profile',text:bioPage.bio,url:bioPage.href},
      ...(source.summary&&!source.summary.includes(bioPage.bio)?[{kind:'profile',text:source.summary,url}]:[]),
      ...source.projects.map(p=>({kind:'project',text:p.description||p.name,subject:p.name,url:p.url}))];
  }
  return source;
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
  const aboutHeading=$('h1,h2,h3,h4').filter((_i,node)=>/^(?:about(?: me)?|bio)$/iu.test($(node).text().trim())).first();
  const aboutRoot=aboutHeading.closest('section,article,div');
  const htmlAbout=aboutRoot.length?aboutRoot.find('p').toArray().map(node=>$(node).text()).join(' '):'';
  const aboutEvidence=profileText(person?.description||htmlAbout,650);
  const about=aboutValue(person?.description||htmlAbout);
  const summary=[work,about].filter((part,index,parts)=>part&&parts.indexOf(part)===index).join(' — ').slice(0,280);
  const facts=publicProfessionalFacts($,person,url).flatMap(fact=>{
    const text=profileText(fact.text,650);
    return text?[{...fact,text,subject:profileText(fact.subject,120)||undefined}]:[];
  });
  if(summary)facts.unshift({kind:'profile',text:summary,subject:label,url});
  if(aboutEvidence&&!facts.some(fact=>fact.kind==='profile'&&fact.text.includes(aboutEvidence)))facts.unshift({kind:'profile',text:aboutEvidence,subject:label,url});
  const projects=facts.filter(f=>f.kind==='project').map(f=>({name:f.subject||f.text.slice(0,90),description:f.text,url:f.url||url}));
  return facts.length?{provider:'linkedin',url,label,summary,projects,facts,aboutText:aboutValue(about)}:undefined;
}

type IndexedPage={url:string;text:string;acquiredAt?:string};
async function exaLinkedinPage(db:Pool,key:string,url:string,config:BeforehiConfig,deadline:number):Promise<IndexedPage|undefined> {
  const budget=new ResearchBudget(db,randomUUID()+'-linkedin-profile',deadline,'development',1);
  const data=await budget.call('exa',30_000,'exa-chat-public',async signal=>{
    const response=await (config.fetcher??fetch)('https://api.exa.ai/contents',{
      method:'POST',redirect:'error',signal,headers:{'content-type':'application/json','x-api-key':key},
      body:JSON.stringify({urls:[url],maxAgeHours:-1,text:{maxCharacters:12000}}),
    });
    return JSON.parse(await boundedBody(response,150_000)) as
      {results?:{url:string;text?:string;publishedDate?:string}[];costDollars?:{total?:number}};
  },value=>typeof value.costDollars?.total==='number'?Math.ceil(value.costDollars.total*1_000_000):null);
  const row=Array.isArray(data?.results)?data.results.find(item=>linkedinProfileUrl(item?.url)===url):undefined;
  if(row&&typeof row.text==='string')return {url:row.url,text:row.text,acquiredAt:row.publishedDate};
}

function parseIndexedPage(url:string,page:IndexedPage|undefined,index:LinkedinIndex):Source|undefined {
  if(!page||linkedinProfileUrl(page.url)!==url)return;
  const profile=cachedLinkedinProfile(page.text);
  const label=profileText(profile?.name,100);
  if(!profile||!label)return;
  const date=page.acquiredAt;
  const observedAt=typeof date==='string'&&Number.isFinite(Date.parse(date))?date:undefined;
  const facts=profile.facts.map<ProfileFact>(fact=>({...fact,url,cached:true,index,
    text:profileText(fact.text,650),subject:profileText(fact.subject,120)||undefined,observedAt,
  })).filter(fact=>fact.text);
  if(!facts.length)return;
  return {provider:'linkedin',url,label,summary:profileText(profile.summary,280),aboutText:aboutValue(profile.aboutText),projects:[],facts};
}

function combinedLinkedinSource(exa:Source|undefined,parallel:Source|undefined,previous?:Source):Source|undefined {
  const fresh=exa??parallel;
  if(!fresh)return;
  const samePerson=(source:Source)=>source.label.normalize('NFKC').toLowerCase()===fresh.label.normalize('NFKC').toLowerCase();
  const retained=(index:LinkedinIndex)=>{
    if(!previous||!samePerson(previous))return;
    // Older cached imports predate the index field and came exclusively from Exa.
    const facts=previous.facts?.filter(fact=>fact.cached&&(fact.index??'exa')===index);
    if(facts?.length)return {...previous,facts};
  };
  const primary=exa??retained('exa');
  const supplement=parallel??retained('parallel');
  const sources=[primary,supplement].filter((source):source is Source=>Boolean(source&&samePerson(source)));
  const facts:ProfileFact[]=[];
  const kinds=new Set<string>(),projects=new Map<string,Project>();
  for(const source of sources) {
    for(const fact of source.facts??[]) {
      if(fact.kind==='project'&&fact.subject) {
        const key=fact.subject.normalize('NFKC').toLowerCase();
        if(projects.has(key))continue;
        projects.set(key,{name:fact.subject,description:fact.text,url:fact.url??source.url});
      } else if(kinds.has(fact.kind))continue;
      facts.push(fact);
    }
    for(const fact of source.facts??[])kinds.add(fact.kind);
  }
  return {...fresh,summary:sources.find(source=>source.summary)?.summary??'',aboutText:sources.find(source=>source.aboutText)?.aboutText,facts,projects:[...projects.values()]};
}

async function linkedinSource(db:Pool,owner:string,url:string,config:BeforehiConfig,previous?:Source,manual=true):Promise<Source|undefined> {
  const deadline=Date.now()+12_000;
  const publicSource=await publicLinkedinSource(url,config.fetcher??fetch).catch(()=>undefined);
  if(publicSource)return publicSource;
  // An older index snapshot must not overwrite a profile previously read directly.
  if(previous&&hasProfileData(previous)&&!previous.facts?.some(fact=>fact.cached))return;
  const price=process.env.BEFOREHI_PDL_MICRO_USD;
  const key=process.env.PDL_API_KEY;
  const exa=process.env.EXA_API_KEY;
  const paid=manual&&Boolean(exa||key)&&await paidOwner(db,owner);
  const [exaPage,parallelPage]=await Promise.all([
    exa&&paid?exaLinkedinPage(db,exa,url,config,Math.min(deadline,Date.now()+8000)):undefined,
    parallelLinkedinPage(url,config.fetcher??fetch,AbortSignal.timeout(Math.max(1,Math.min(deadline-Date.now(),5500)))),
  ]);
  const retained=manual&&previous?visibleSource(previous,await listProjectExclusions(db,owner)):previous;
  const indexed=combinedLinkedinSource(parseIndexedPage(url,exaPage,'exa'),parseIndexedPage(url,parallelPage,'parallel'),retained);
  if(indexed)return indexed;
  if(previous&&hasProfileData(previous)||!paid||!key||!price||!/^\d{1,6}$/u.test(price)||Number(price)>100_000)return;
  const budget=new ResearchBudget(db,randomUUID(),Math.min(deadline,Date.now()+6500),'development',1);
  const tools=new ChatTools(budget,{pdl:key,pdlMicroUsd:Number(price)},config.fetcher);
  const [lead]=tools.seed(url);
  if(!lead)return;
  const {items}=await tools.invoke('lookup_professional_profile',{source:lead.id});
  const hit=items[0];
  if(!hit)return;
  const [name,...work]=hit.text.split(' · ');
  return {provider:'linkedin',url,label:profileText(name,100)||'LinkedIn profile',
    summary:profileText(work.join(' · '),200),projects:[]};
}

export async function addProfileSource(db:Pool,p:Principal,value:unknown,config:BeforehiConfig) {
  const body=fields(value);
  const provider=providers.find(candidate=>candidate===body.provider);
  if(!provider)throw problem(400,'Choose a profile source.');
  const url=normalizedSource(provider,field(body.url,500,'public profile link'));
  const duplicateMessage=duplicateSourceMessage[provider];
  if(await findSavedSource(db,p.account,provider,url))throw problem(409,duplicateMessage);
  let source:Source|undefined;
  if(provider==='github') {
    const login=new URL(url).pathname.slice(1);
    source=await githubSource(config,login,login,AbortSignal.timeout(7500)).catch(error=>{
      if ((error as {status?:number}).status === 404) {
        throw problem(404, githubAccountNotFound);
      }
      throw problem(422,'Could not read this GitHub profile. Check the link or try again.');
    });
  } else if(provider==='linkedin')source=await linkedinSource(db,p.account,url,config);
  else source=await websiteSource(url,config);
  if(!source||!hasProfileData(source))throw problem(422,noProfileDataMessage[provider]);
  return transaction(db,async c=>{await lockPrincipal(c,p);return saveSource(c,p.account,source,duplicateMessage,body.language);});
}

export async function deleteProfileSource(db:Pool,p:Principal,id:string) {
  await transaction(db,async c=>{
    await lockPrincipal(c,p);
    if(!(await c.query('DELETE FROM profile_sources WHERE owner=$1 AND id=$2',[p.account,id])).rowCount)
      throw problem(404,'Profile source not found.');
  });
}

export async function startGithubProfile(db:Pool,p:Principal,config:BeforehiConfig) {
  const settings=githubSettings(config);
  if(!settings)throw problem(503,'GitHub sign-in is unavailable. You can still add a public GitHub profile.');
  const state=newToken(),verifier=newToken();
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  await saveOAuthState(db,p,'github',state,verifier);
  const url=new URL('https://github.com/login/oauth/authorize');
  url.search=new URLSearchParams({client_id:settings.client_id,redirect_uri:settings.redirect_uri,scope:'',state,
    code_challenge:challenge,code_challenge_method:'S256',allow_signup:'false'}).toString();
  return {authorization_url:url.href};
}

export async function finishGithubProfile(db:Pool,config:BeforehiConfig,query:{state?:string;code?:string;error?:string}) {
  const settings=githubSettings(config);
  if(!settings)throw problem(503,'GitHub sign-in is unavailable.');
  if(typeof query.state!=='string'||!/^[a-z0-9_-]{43}$/i.test(query.state))throw problem(400,'GitHub authorization expired.');
  const state=await consumeOAuthState(db,'github',query.state);
  if(query.error)return {connected:false,telegram:Boolean(state.session_hash)};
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
    source=await githubSource(config,account.login,profileText(account.name,100),signal,token,false,account.bio);
  } catch {throw problem(502,'Could not import GitHub projects. Return to BeforeHi to try again.');}
  if(!hasProfileData(source))throw problem(422,noProfileDataMessage.github);
  await transaction(db,async c=>{
    await lockOAuthOwner(c,state);
    await saveSource(c,state.owner,source);
    await c.query(`UPDATE profile_sources SET github_authorized_at=now()
      WHERE owner=$1 AND provider='github' AND url=$2`,[state.owner,source.url]);
  });
  return {connected:true,telegram:Boolean(state.session_hash)};
}

async function refreshOne(db:Pool,config:BeforehiConfig,row:any,manual=false) {
  if(!['github','linkedin','website'].includes(row.provider)) return {id:row.id,status:'skipped'};
  try {
    let source:Source|undefined;
    if(row.provider==='github') source=await githubSource(config,new URL(row.url).pathname.slice(1),row.label,AbortSignal.timeout(12000),undefined,true);
    else if(row.provider==='linkedin') source=await linkedinSource(db,row.owner,row.url,config,row,manual);
    else source=await websiteSource(row.url,config);
    if(!source||!hasProfileData(source))throw Error('No public profile data');
    const snapshot=source;
    return await transaction(db,async c=>{
      const result=await c.query(`UPDATE profile_sources SET label=$3,summary=$4,projects=$5::jsonb,facts=$6::jsonb,last_checked_at=now(),last_success_at=now(),next_refresh_at=now()+CASE WHEN provider='github' THEN interval '1 day' ELSE interval '7 days' END,refresh_status='ok' WHERE id=$1 AND owner=$2 AND provider=$7 AND last_checked_at::text=$8 RETURNING id`,[row.id,row.owner,snapshot.label,snapshot.summary,JSON.stringify(snapshot.projects),JSON.stringify(snapshot.facts??[]),row.provider,row.claimed_at]);
      if(!result.rowCount)return {id:row.id,status:'skipped'};
      if(manual&&await restoreImportedProjects(c,row.owner,importedProjectIdentities(snapshot)))await invalidateSourceDescription(c,row.owner);
      return {id:row.id,status:'ok'};
    });
  } catch {
    const result=await db.query(`UPDATE profile_sources SET next_refresh_at=now()+CASE WHEN provider='github' THEN interval '1 day' ELSE interval '7 days' END,
      refresh_status='error' WHERE id=$1 AND owner=$2 AND provider=$3 AND last_checked_at::text=$4`,[row.id,row.owner,row.provider,row.claimed_at]);
    return {id:row.id,status:result.rowCount?'error':'skipped'};
  }
}

/** Refresh due public sources. Safe to call from a worker; failures retain prior facts. */
export async function refreshProfileSources(db:Pool,config:BeforehiConfig,opts:{owner?:string;force?:boolean}={}) {
  const {rows}=await db.query<any>(`WITH claimed AS (SELECT id FROM profile_sources WHERE ($1::uuid IS NULL OR owner=$1::uuid) AND ($2::boolean OR next_refresh_at IS NULL OR next_refresh_at<=now()) AND provider IN ('github','linkedin','website') ORDER BY next_refresh_at NULLS FIRST LIMIT 2 FOR UPDATE SKIP LOCKED)
    UPDATE profile_sources s SET last_checked_at=now(),next_refresh_at=now()+interval '5 minutes',refresh_status='refreshing' FROM claimed c WHERE s.id=c.id RETURNING s.id,s.owner,s.provider,s.url,s.label,s.summary,s.projects,s.facts,s.last_checked_at::text AS claimed_at`,[opts.owner??null,!!opts.force]);
  const results=[];
  for(const row of rows) results.push(await refreshOne(db,config,row));
  return results;
}

export async function refreshProfileSource(db:Pool,config:BeforehiConfig,owner:string,id:string) {
  const {rows}=await db.query(`UPDATE profile_sources SET refresh_status='refreshing',last_checked_at=clock_timestamp(),
    next_refresh_at=now()+interval '5 minutes' WHERE id=$1 AND owner=$2 AND provider IN ('github','website','linkedin')
    AND (refresh_status<>'refreshing' OR next_refresh_at<=now()) RETURNING id,owner,provider,url,label,summary,projects,facts,last_checked_at::text AS claimed_at`,[id,owner]);
  if(rows[0])return refreshOne(db,config,rows[0],true);
  const existing=await db.query('SELECT provider FROM profile_sources WHERE id=$1 AND owner=$2',[id,owner]);
  if(!existing.rowCount)throw problem(404,'Profile source not found.');
  return {id,status:'skipped'};
}

export async function importLinkedinArchive(db:Pool,p:Principal,input:Buffer|Uint8Array,language?:unknown) {
  let facts:ProfileFact[];
  try {facts=parseLinkedinArchive(Buffer.from(input));} catch {throw problem(400,'Could not read this LinkedIn export. Choose a valid ZIP archive.');}
  const label='LinkedIn archive';
  if(!facts.length)throw problem(400,'Archive did not contain supported LinkedIn professional data.');
  const about=aboutValue(facts.find(fact=>fact.kind==='profile')?.text);
  const source:Source={provider:'linkedin_archive',url:'urn:beforehi:linkedin-export',label,summary:'',projects:[],facts,aboutText:about};
  return transaction(db,async c=>{await lockPrincipal(c,p);return saveSource(c,p.account,source,undefined,language);});
}
