import { sourceUrl } from './evidence.ts';
import { normalized } from './identity.ts';
import { lumaUrl,fetchLuma } from './luma.ts';
import { EvidenceGateway,boundedBody } from './providers.ts';
import type { ProviderHit,XPost } from './providers.ts';
import type { ResearchBudget } from './budget.ts';
import { hostedWeb } from './runtime/chat-protocol.ts';
import type { ResearchTool } from './runtime/chat-protocol.ts';
import { localIntent } from './models.ts';
import { browsePeople,programmePersonReason,programmePersonSource,rankPeople } from './ranking.ts';
import { programmeTalks } from './luma-programs.ts';
import type { Answer } from './personal.ts';
import type { EventInfo } from './types.ts';
import { eventSectionExcerpts,eventSections,readPublicEventPage,readPublicEventSections } from './public-event-pages.ts';
import type { EventSection } from './public-event-pages.ts';

const sourceId={type:'string',description:'An S-number returned by an approved tool in this turn.'};
const query={type:'string',description:'Public professional search terms. For X use an exact person or event name, without query operators.'};
const eventDomains={
  luma:['luma.com','lu.ma'],meetup:['meetup.com'],eventbrite:['eventbrite.com','eventbrite.de','eventbrite.co.uk','eventbrite.fr','eventbrite.es'],
};
type EventProvider=keyof typeof eventDomains|'web';
const eventProviders=['luma','meetup','eventbrite','web'] as const;
function tool(name:string,description:string,properties:Record<string,unknown>={},required=Object.keys(properties)):ResearchTool {
  return {name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}};
}
const toolText=(description:string)=>({type:'string',description});
export const eventSearchTool=tool('search_events',
  'Find and verify public events when the user wants suggestions for which events to attend. Returns dated event listings with source IDs for further reading. Use search_programmes for a particular event the user already refers to, including when its name is approximate and they ask who to meet there. Use only public constraints and the goal expressly stated in the request. Never include private profile, contacts or calendar information in these arguments.',{
    city:toolText('City name, without a country or neighbourhood. Use a conventional spelling, such as Berlin.'),
    cities:{type:'array',items:{type:'string'},minItems:1,maxItems:2,description:'Use instead of city for a request spanning two cities.'},
    format:{type:'string',enum:['event','meetup','conference','workshop','hackathon'],
      description:'Use event for any format unless the user specifically asks for a narrower category.'},
    topic:toolText('Short English topic required for the event itself, e.g. AI. Omit if there is no strict topic requirement.'),
    goal:toolText('Short public English search terms for the user’s stated goal, e.g. crypto web3 startup investor pitch. A goal helps rank results. It is not a strict topic filter.'),
    period:{type:'string',enum:['today','tomorrow','thisWeek','nextWeek','weekend'],
      description:'Relative calendar period. Omit if no date is given or using from and through.'},
    from:toolText('First date inclusive, YYYY-MM-DD. Use supplied todayUtc to resolve a specific weekday or other range.'),
    through:toolText('Last date inclusive, YYYY-MM-DD. Omit for a single day.'),
    after:toolText('Earliest local start time inclusive as HH:mm. For evening use 17:00.'),
    before:toolText('Latest local start time inclusive as HH:mm.'),
    provider:{type:'string',enum:['luma','meetup','eventbrite','organizer'],description:'Strict listing provider when requested.'},
    free:{type:'boolean',description:'True when entry must be free.'},
    attendance_mode:{type:'string',enum:['in_person','online','hybrid'],description:'Strict attendance mode when requested.'},
    limit:{type:'integer',minimum:1,maximum:5,description:'Maximum number of distinct cards when the user specifies a count.'},
    chat_title:toolText('When nameChat is true, give a 2 to 6 word title in the user’s language, under 64 characters.'),
  },['format']);
export const upcomingTool=tool('list_upcoming',
  'Read the owner’s private Upcoming events for resolving “my event”, “my meeting”, or a relative date. This is personal context: never copy its title, location, attendees, or other private fields into public search queries. Use this before searching public events when the user refers to their own event.',{
    from:{type:'string',description:'Inclusive local date, YYYY-MM-DD.'},
    through:{type:'string',description:'Inclusive local date, YYYY-MM-DD.'},
    timezone:{type:'string',description:'IANA timezone for interpreting the date window.'},
    purpose:{type:'string',enum:['identify','list'],description:'Use identify when resolving an event for a follow-up, and list when the user wants their schedule.'},
  },[]);
export const researchTools=[
  tool('search_web','Search live public sources using OpenAI Web Search. Returns public source IDs. Useful for a cold person, company, or a new event.',{query}),
  tool('search_exa','Search public professional and organizer pages with Exa. Prefer an exact name plus one public qualifier.',{query}),
  tool('search_organization_people','Find named people at a fund, host or company in a public source. Use as soon as a relevant organization is identified. Looks up decision makers independently of event attendance.',{
    organization:toolText('Only the organization name exactly as printed in the source, without search keywords.'),source:sourceId}),
  tool('search_programmes','Locate the public programme or official listing for a particular event. Preserve the likely original full title when the user gives it translated or phonetically, then use the city and any date constraints. Keep the user’s networking goal and profile out of the query that identifies the event. Searches across public sites by default; set a provider to find a registration listing. Open the matching page to verify the edition and its published speakers, jury or organizers.',
    {query,provider:{type:'string',enum:eventProviders}},['query']),
  tool('read_source','Read an observed public source by ID. For an event question specify sections to read the relevant part of the programme. If a ticket listing lacks the answer, read the organizer’s programme next.',{
    source:sourceId,sections:{type:'array',items:{type:'string',enum:eventSections},minItems:1,maxItems:3},
  },['source']),
  tool('read_programme','Read a public Luma programme. Return named public speakers or featured guests with their source basis.',{source:sourceId}),
  tool('search_x','Search public X posts for the exact event or person, optionally narrowing to a known public handle. Original first-person posts can support attendance.',{query,handle:{type:'string'}},['query']),
  tool('read_x_post','Read an observed public X post or an X post URL explicitly supplied by the user.',{source:sourceId}),
  tool('lookup_professional_profile','Look up a verified or user-supplied public LinkedIn profile using the licensed People Data Labs API. Results are professional leads only.',{source:sourceId}),
];

export type ChatSource = ProviderHit & {
  id:string; channel:'web'|'x'|'luma'|'local'|'profile';
  metadata?:boolean;
  lead?:boolean; author?:string; postKind?:XPost['kind']; attendance?:string;
};
type Result={status:'ok'|'empty'|'unavailable'|'policy_blocked';items:ChatSource[]};
type Keys={openai?:string;exa?:string;getx?:string;pdl?:string;pdlMicroUsd?:number};
const result=(status:Result['status'],items:ChatSource[]=[]):Result=>({status,items});
const tidy=(value:unknown,length:number)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,length):'';

export function publicQuery(value:unknown) {
  const raw=tidy(value,360)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9_-]{12,}|(?:token|secret|password|api[_ ]?key)\s*[:=]\s*\S+)/gi,' ')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,' ')
    .replace(/(?:\+\d[\d ().-]{8,}\d)/g,' ')
    .replace(/https?:\/\/\S+/gi,' ')
    .replace(/[^\p{L}\p{M}\p{N} \-.,'’&()#@]/gu,' ')
    .replace(/\s+/g,' ').trim();
  return raw.length>=2 ? raw.slice(0,180) : '';
}

function linkedIn(url:string) {
  try {
    const parsed=new URL(url.startsWith('https://')?url:'https://'+url);
    const slug=/^\/in\/([A-Za-z0-9_%.-]{1,160})\/?$/.exec(parsed.pathname)?.[1];
    if (slug&&['www.linkedin.com','linkedin.com'].includes(parsed.hostname)&&!parsed.username&&!parsed.password&&!parsed.port) return 'https://www.linkedin.com/in/'+slug.toLowerCase();
  } catch { /* Unknown profile. */ }
}
function xLink(url:string) {
  const parsed=new URL(url);
  if (!['x.com','twitter.com','www.x.com','www.twitter.com'].includes(parsed.hostname)) return;
  const match=/^\/([A-Z0-9_]{1,15})(?:\/status\/(\d{1,24}))?\/?$/i.exec(parsed.pathname);
  return match&&{handle:match[1],id:match[2]};
}
function acceptedLeadUrl(value:string) {
  const url=sourceUrl(value);
  if(!url) return;
  const parsed=new URL(url);
  if(/\.(?:test|invalid|example|onion)$/.test(parsed.hostname) || parsed.hostname.length>180) return;
  if (/^\/(?:private|invite|join|login|signin)(?:\/|$)/i.test(parsed.pathname)) return;
  return url;
}

// Links extracted from an already approved public page may be followed only
// when they remain on that site or point to a recognized event provider.
export function observedPublicLinks(text:string, pageUrl:string) {
  const page=sourceUrl(pageUrl); if(!page)return [] as string[];
  const origin=new URL(page).origin;
  return [...new Set(text.match(/https:\/\/[^\s<>"')]+/gi) ?? [])]
    .map(value=>acceptedLeadUrl(value)).filter((value):value is string=>Boolean(value))
    .filter(value=>value!==page&&(new URL(value).origin===origin||/^(?:www\.)?(?:luma\.com|lu\.ma|meetup\.com|eventbrite\.(?:com|de|co\.uk|fr|es))$/i.test(new URL(value).hostname)))
    .slice(0,8);
}

export class ChatTools {
  readonly sources=new Map<string,ChatSource>();
  readonly recommendations=new Map<string,NonNullable<Answer['recommendations']>>();
  readonly programmes=new Map<string,EventInfo>();
  readonly programmeDescriptions=new Map<string,string>();
  readonly used=new Set<string>();
  readonly unavailable=new Set<string>();
  private readonly cache=new Map<string,Promise<Result>>();
  private nextSource=1;
  private readonly budget:ResearchBudget;
  private readonly keys:Keys;
  private readonly fetcher:typeof fetch;
  private readonly programmeGoal:string;
  private readonly privatePhrases:string[];
  private readonly programmeProfile:string;

  constructor(budget:ResearchBudget,keys:Keys,fetcher=fetch,programmeGoal='',privateFacts:string[]=[],programmeProfile=''){
    this.budget=budget;this.keys=keys;this.fetcher=fetcher;
    this.programmeGoal=programmeGoal;
    this.programmeProfile=programmeProfile;
    this.privatePhrases=privateFacts.map(s=>s.toLowerCase().trim()).filter(s=>s.length>2&&!programmeGoal.toLowerCase().includes(s));
  }

  catalog() {
    return researchTools.filter(entry=>entry.name==='lookup_professional_profile'?!!this.keys.pdl&&this.keys.pdlMicroUsd!==undefined:
      !['search_x','read_x_post'].includes(entry.name)||!!this.keys.getx);
  }

  mark(item:Omit<ChatSource,'id'>,separate=false) {
    const url=sourceUrl(item.url);
    if(!url) return;
    const old=[...this.sources.values()].find(source=>source.url===url&&(source.channel==='local')===(item.channel==='local')&&
      source.metadata===item.metadata&&(!separate||source.text===item.text));
    if(old) {
      if (!item.lead && item.text && (old.lead || item.text.length>old.text.length)) Object.assign(old,item,{url});
      return old;
    }
    if(this.sources.size>=48) return;
    const source:ChatSource={...item,url,id:'S'+this.nextSource++};
    this.sources.set(source.id,source);
    return source;
  }

  seed(message:string) {
    return [...message.matchAll(/https:\/\/[^\s<>"]+/gi)].slice(0,4).flatMap(match=>{
      const url=acceptedLeadUrl(match[0].replace(/[),.!?;]+$/,''));
      return url?this.mark({url,title:'User-provided public link',text:'',channel:'web',lead:true})??[]:[];
    });
  }

  invoke(name:string,value:unknown):Promise<Result> {
    if (!value||typeof value!=='object'||Array.isArray(value)||!this.catalog().some(entry=>entry.name===name)) return Promise.resolve(result('policy_blocked'));
    const args=value as Record<string,unknown>;
    if(Object.keys(args).some(key=>!['query','source','handle'].includes(key)&&!(name==='search_organization_people'&&key==='organization')&&!(name==='search_programmes'&&key==='provider')&&
      !(name==='read_source'&&key==='sections')))
      return Promise.resolve(result('policy_blocked'));
    const sections=Array.isArray(args.sections)?args.sections.filter((item):item is EventSection=>eventSections.includes(item)):[];
    if(args.sections!==undefined&&(!Array.isArray(args.sections)||!sections.length||sections.length>3||args.sections.length!==sections.length))
      return Promise.resolve(result('policy_blocked'));
    const provider=eventProviders.find(value=>value===args.provider);
    if(args.provider!==undefined&&!provider)return Promise.resolve(result('policy_blocked'));
    const q=this.publicQuery(name==='search_organization_people'?args.organization:args.query);
    const id=typeof args.source==='string' && /^S\d{1,2}$/.test(args.source)?args.source:'';
    const handle=typeof args.handle==='string' && /^@?[A-Za-z\d_]{1,15}$/.test(args.handle)?args.handle.replace(/^@/,''):'';
    if(handle&&!this.publicQuery(handle))return Promise.resolve(result('policy_blocked'));
    if(!name.startsWith('search_')&&!this.sources.has(id)) return Promise.resolve(result('policy_blocked'));
    const key=JSON.stringify([name,normalized(q),id,handle.toLowerCase(),provider,sections]);
    const prior=this.cache.get(key);
    if(prior) return prior;
    if(this.cache.size>=8)return Promise.resolve(result('unavailable'));
    this.used.add(name);
    const pending=this.execute(name,q,id,handle,provider,sections).catch(()=>result('unavailable')).then(output=>{
      if (output.status==='unavailable') this.unavailable.add(name);
      return output;
    });
    this.cache.set(key,pending);
    return pending;
  }

  publicQuery(value:unknown) {
    // A public result can independently establish a term. Private memory alone cannot supply search terms.
    const publicText=[...this.sources.values()].filter(s=>s.channel!=='local').map(s=>s.title+' '+s.url).join(' ').toLowerCase();
    const q=publicQuery(value);
    const disclosed=q.toLowerCase();
    if(this.privatePhrases.some(phrase=>disclosed.includes(phrase)&&!publicText.includes(phrase)))return '';
    return q;
  }

  private async execute(name:string,q:string,id:string,handle:string,provider:EventProvider|undefined,sections:EventSection[]):Promise<Result> {
    const source=this.sources.get(id);
    if(name==='search_organization_people') {
      if(!source||source.channel==='profile'||source.channel==='local'||q.length<2||q.length>120||
        !(' '+normalized(source.title+' '+source.text)+' ').includes(' '+normalized(q)+' '))return result('policy_blocked');
      return this.exa('"'+q+'" team founder partners leadership investment team official');
    }
    if(name==='search_web') {
      if(!q||!this.keys.openai)return result('unavailable');
      const found=await hostedWeb(this.budget,this.keys.openai,q,this.fetcher);
      if(!found)return result('unavailable');
      const unique=new Map(found.filter(row=>row.url).map(row=>[row.url!,row]));
      const items=[...unique.values()].slice(0,6).flatMap(row=>{
        const url=acceptedLeadUrl(row.url!);
        return url?this.mark({url,title:tidy(row.title,140)||new URL(url).hostname,text:'',channel:'web',lead:true})??[]:[];
      });
      return result(items.length?'ok':'empty',items);
    }
    if(name==='search_exa'||name==='search_programmes') return q?this.exa(q,undefined,name==='search_programmes'?provider:undefined):result('policy_blocked');
    if(name==='search_x') {
      if(!q&&!handle)return result('policy_blocked');
      const scope=new EvidenceGateway({purpose:'public_professional',subject:q,publicQuery:q||undefined,
        domains:[],handle:handle||undefined},this.budget,this.keys,this.fetcher);
      const found=await scope.invoke('getxapi_search_posts',{});
      if(found.status==='quota_exhausted_or_unavailable')return result('unavailable');
      const rows=(found.items as (XPost|ProviderHit)[]).slice(0,5).flatMap(hit=>{
        if(!acceptedLeadUrl(hit.url))return [];
        if('handle' in hit)return this.mark({...hit,title:'@'+hit.handle,channel:'x',author:hit.handle,postKind:hit.kind})??[];
        return this.mark({...hit,channel:'web',lead:!hit.text})??[];
      });
      return result(rows.length?'ok':'empty',rows);
    }
    if(!source)return result('policy_blocked');
    if(name==='read_source'&&sections.length&&source.channel==='web') {
      const luma=lumaUrl(source.url);
      const signal=AbortSignal.timeout(Math.max(1,Math.min(7000,this.budget.deadline-Date.now())));
      const selected=luma?await fetchLuma(luma,this.fetcher).then(page=>({url:luma,
        excerpts:eventSectionExcerpts(page.description.map(line=>line.text),sections)})).catch(()=>undefined):
        await readPublicEventSections(source.url,sections,signal,this.fetcher).catch(()=>undefined);
      if(selected?.excerpts.length) {
        const items=selected.excerpts.flatMap(text=>this.mark({url:selected.url,title:source.title,text,channel:'web'},true)??[]);
        if(items.length)return result('ok',items);
      }
      return this.exa('',source,undefined,sections);
    }
    if(name==='read_programme' || (name==='read_source'&&lumaUrl(source.url)))return this.programme(source);
    if(name==='lookup_professional_profile')return this.profile(source);
    if(name==='read_x_post') {
      const direct=xLink(source.url);
      if(!direct||!direct.id)return result('policy_blocked');
      const scope=new EvidenceGateway({purpose:'public_professional',subject:'public post',domains:[],handle:direct.handle,
        directPost:{id:direct.id,handle:direct.handle}},this.budget,this.keys,this.fetcher);
      const found=await scope.invoke('getxapi_read_post',{id:direct.id});
      const rows=(found.items as XPost[]).flatMap(post=>this.mark({...post,title:'@'+post.handle,channel:'x',author:post.handle,postKind:post.kind})??[]);
      return result(found.status==='quota_exhausted_or_unavailable'?'unavailable':rows.length?'ok':'empty',rows);
    }
    if(name!=='read_source'||source.channel!=='web') return result('policy_blocked');
    const fetched=await this.exa('',source);
    return fetched.items.length||!source.text?fetched:result('ok',[source]);
  }

  private async exa(q:string,requested?:ChatSource,provider?:EventProvider,sections:EventSection[]=[]) {
    if(!this.keys.exa)return result('unavailable');
    const read=!!requested;
    const response=await this.budget.call('exa',read?30_000:60_000,'exa-chat-public',async signal=>{
      const wire=read?{urls:[requested.url],text:{maxCharacters:sections.length?14000:12000},highlights:true}:
        {query:q,numResults:5,includeDomains:provider&&provider!=='web'?eventDomains[provider]:undefined,
          excludeDomains:provider==='web'?Object.values(eventDomains).flat():undefined,contents:{text:{maxCharacters:1800},highlights:true}};
      const res=await this.fetcher('https://api.exa.ai/'+(read?'contents':'search'),{method:'POST',redirect:'error',signal,
        headers:{'content-type':'application/json','x-api-key':this.keys.exa!},body:JSON.stringify(wire)});
      return JSON.parse(await boundedBody(res,240_000)) as {results?:Record<string,unknown>[];costDollars?:{total?:number}};
    },value=>typeof value.costDollars?.total==='number'?Math.ceil(value.costDollars.total*1_000_000):null);
    if(!response)return result('unavailable');
    const items=(response.results ?? []).slice(0,5).flatMap(row=>{
      const url=acceptedLeadUrl(typeof row.url==='string'?row.url:'');
      if(!url||requested&&new URL(url).origin!==new URL(requested.url).origin)return [];
      const highlight=Array.isArray(row.highlights)?row.highlights.find(value=>typeof value==='string'&&value.length>=65):undefined;
      const body=typeof row.text==='string'&&row.text.trim()?row.text:undefined;
      if(read&&sections.length&&body) {
        const excerpts=eventSectionExcerpts(body.split(/\n+/u).map(line=>tidy(line,1400)).filter(Boolean),sections);
        if(excerpts.length)return excerpts.flatMap(text=>this.mark({url,title:requested.title,text,channel:'web'},true)??[]);
      }
      const text=tidy(read?(body ?? highlight):(highlight ?? body),read?1850:750);
      const date=typeof row.publishedDate==='string'&&Number.isFinite(Date.parse(row.publishedDate))?row.publishedDate:undefined;
      const primary=this.mark({url,title:tidy(row.title,170)||requested?.title||new URL(url).hostname,text,channel:'web',date,lead:!text});
      if(!read||!requested)return primary?[primary]:[];
      // Keep later, query-relevant Exa highlights as separately attributable
      // excerpts instead of silently dropping them behind the first 1850 chars.
      const extras=(Array.isArray(row.highlights)?row.highlights:[])
        .filter((value):value is string=>typeof value==='string'&&Boolean(value.trim())&&value.trim()!==text)
        .slice(0,3).flatMap(value=>{const marked=this.mark({url,title:tidy(row.title,170)||requested.title,
          text:tidy(value,900),channel:'web',date},true);return marked?[marked]:[];});
      // Linked team and registration pages are leads until read.
      const links=observedPublicLinks(body??'',url)
        .flatMap(value=>this.mark({url:value,title:new URL(value).pathname,text:'',channel:'web',lead:true})??[]);
      return [...new Map([...(primary?[primary]:[]),...extras,...links].map(s=>[s.id,s])).values()];
    });
    return result(items.length?'ok':'empty',items);
  }

  async discoverEvent(source:ChatSource,zone:string) {
    if(!this.sources.has(source.id)||Date.now()>=this.budget.deadline)return [];
    const url=lumaUrl(source.url);
    if(url) {
      this.used.add('read_programme');
      await this.programme(source,false);
      const event=this.programmes.get(url);
      return event?[{event,description:this.programmeDescriptions.get(url) ?? '',recommendations:this.recommendations.get(url)}]:[];
    }
    this.used.add('read_event_page');
    const deadline=AbortSignal.timeout(Math.max(1,Math.min(9000,this.budget.deadline-Date.now())));
    return (await readPublicEventPage(source.url,zone,deadline,this.fetcher)).map(item=>({...item,recommendations:undefined}));
  }

  private async programme(source:ChatSource,returnSources=true) {
    const url=lumaUrl(source.url);
    if(!url)return result('policy_blocked');
    const page=await fetchLuma(url,this.fetcher);
    const {event,people}=page;
    this.programmes.set(url,event);
    const description=tidy(page.description.map(line=>line.text).join(' '),2800);
    this.programmeDescriptions.set(url,description);
    source.title=event.name;
    const rank=await rankPeople(people,localIntent(this.programmeGoal,this.programmeProfile),this.programmeProfile,async()=>{throw Error('Local programme ranking.');});
    const places=new Map(rank.map((entry,index)=>[entry.id,index]));
    const selected=[...people].sort((a,b)=>(places.get(a.id)??Infinity)-(places.get(b.id)??Infinity)).slice(0,8);
    const talks=programmeTalks(page);
    const defaultCards=new Map(browsePeople(people).map(item=>[item.id,item]));
    const meetings=selected.slice(0,3).map(person=>{
      const card=rank.find(item=>item.id===person.id) ?? defaultCards.get(person.id);
      const reference=programmePersonSource(person,url,card?.reason);
      return {title:person.name,subtitle:[person.role,person.company].filter(Boolean).join(' · '),
        detail:reference?programmePersonReason(person,reference.quote,card?.match):undefined,
        conversation:card?.opener,organization:person.company,url:reference?.url ?? event.url,
        excerpt:reference?.quote};
    });
    if(meetings.length||talks.length)this.recommendations.set(url,{meetings,talks});
    if(!returnSources)return result('ok');
    const rows=selected.flatMap(person=>{
      const reference=person.sources.find(item=>lumaUrl(item.url)===url);
      const text=tidy(reference?.quote || [person.name,person.role,person.company].filter(Boolean).join(' · '),480);
      return text?this.mark({url,title:event.name,text,channel:'luma',date:event.start,attendance:person.attendance},true)??[]:[];
    });
    for(const talk of talks) {
      const text=`${talk.subtitle} · ${talk.title}`;
      const source=this.mark({url,title:event.name,text,channel:'luma',date:event.start},true);
      if(source)rows.push(source);
    }
    if(!rows.length&&description) {
      const summary=this.mark({url,title:event.name,text:description.slice(0,480),channel:'luma',date:event.start},true);
      if(summary)rows.push(summary);
    }
    return result(rows.length?'ok':'empty',rows);
  }

  private async profile(source:ChatSource) {
    const url=linkedIn(source.url);
    const price=this.keys.pdlMicroUsd;
    if(!url||!this.keys.pdl||price===undefined)return result('policy_blocked');
    const endpoint=new URL('https://api.peopledatalabs.com/v5/person/enrich');
    endpoint.search=new URLSearchParams({profile:url,min_likelihood:'9',
      data_include:'full_name,linkedin_url,job_title,job_company_name,job_last_updated'}).toString();
    const row=await this.budget.call('pdl',Math.max(1,price),'pdl-professional-enrich',async signal=>{
      const x=await this.fetcher(endpoint,{redirect:'error',signal,headers:{'x-api-key':this.keys.pdl!}});
      if(x.status===404) {await x.body?.cancel();return {matched:false};}
      const payload=JSON.parse(await boundedBody(x,80_000));
      const data=payload.data;
      if(payload.likelihood<9||linkedIn(String(data?.linkedin_url ?? ''))!==url)return {matched:true};
      return {matched:true,name:tidy(data.full_name,110),role:tidy(data.job_title,100),company:tidy(data.job_company_name,110)};
    },match=>match.matched?price:0);
    if(!row)return result('unavailable');
    if(!row.name)return result('empty');
    const lead:ChatSource={id:source.id,url,title:row.name,text:[row.name,row.role,row.company].filter(Boolean).join(' · '),channel:'profile',lead:true};
    return result('ok',[lead]);
  }
}
