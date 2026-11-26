import type { Pool } from 'pg';
import type { WorkItem } from './briefs.ts';
import { paidOwner,ResearchBudget } from './budget.ts';
import { transaction } from './db.ts';
import type { Fact,Predicate } from './evidence.ts';
import { getFacts,ingestObservation } from './evidence.ts';
import { normalized } from './identity.ts';
import { grantActive } from './personal.ts';
import { EvidenceGateway } from './providers.ts';
import type { ProviderHit } from './providers.ts';
import { codexRuntime } from './runtime/codex.ts';
import { responsesRuntime } from './runtime/responses.ts';

export function intentPredicates(question:string):Predicate[] {
  const previous=/\b(?:previous|former|predecessor)\b|предыдущ|до него|до неё/iu.test(question);
  if(previous || /\b(?:ceo|chief executive|appoint(?:ed|ment)|role|joined|current position)\b|директор|назначен|должност/iu.test(question)) return ['role_at'];
  if(/invest[^.]{0,50}(?:\beurope\b|\beu\b)|инвест[^.]{0,50}европ/iu.test(question)) return ['investment_geography'];
  if(/what (?:does|is).*compan|company (?:do|about)|чем занимается|business model/iu.test(question)) return ['organization_description'];
  return ['role_at','organization_description','public_program'];
}

const acceptableName=(value:string)=>value.length>=2&&value.length<=100&&/^[\p{L}\p{M}\p{N}\s‘’.'&,()/-]+$/u.test(value);

async function connectionStillActive(db:Pool,job:WorkItem) {
  if(!job.connection_id) return true;
  return Boolean((await db.query(`SELECT 1 FROM connections c WHERE c.owner=$1 AND c.id=$2 AND ${grantActive}`,
    [job.owner,job.connection_id])).rowCount);
}

function officialDomains(job:WorkItem) {
  // An official domain is supplied by a published professional identity anchor, never guessed from a name.
  return [...new Set(job.input.selection?.entry?.sources.flatMap(source=>{
    if(!/^(?:Official company|Company biography|Organization website)$/i.test(source.label)) return [];
    try {return [new URL(source.url).hostname.toLowerCase().replace(/^www\./,'')];} catch {return [];}
  }) ?? [])].slice(0,3);
}

export function isUsableIssuerHit(hit:ProviderHit,name:string,organization:string) {
  const text=normalized([hit.title,hit.text].join(' '));
  return Boolean(hit.text && text.includes(normalized(name)) && text.includes(normalized(organization)) &&
    /\b(?:ceo|chief executive|founder|co founder|partner|director|engineer|researcher|appointed|builds|provides|develops)\b/i.test(text));
}

export async function researchFacts(db:Pool,job:WorkItem,deadline:number):Promise<Fact[]> {
  const {name,organization,question}=job.input;
  if(!job.input.external||!acceptableName(name)||!acceptableName(organization)||!await paidOwner(db,job.owner)||
    !await connectionStillActive(db,job)) return [];
  const domains=officialDomains(job);
  if(!domains.length) return [];
  const predicates=intentPredicates(question);
  if(predicates.includes('investment_geography')) return [];
  const budget=new ResearchBudget(db,job.id+'-'+job.attempts,deadline);
  const gateway=new EvidenceGateway({purpose:'public_professional',subject:name,organization,domains},
    budget,{exa:process.env.EXA_API_KEY,getx:process.env.GETXAPI_API_KEY});
  const leads=await gateway.invoke('exa_search_web',{});
  const hits=(leads.items as ProviderHit[]).filter(hit=>isUsableIssuerHit(hit,name,organization)).slice(0,2);
  if(!hits.length || Date.now()>=deadline || !await connectionStillActive(db,job)) return [];
  const exact=await gateway.invoke('fetch_evidence',{url:hits[0].url});
  const source=(exact.items as ProviderHit[]).filter(hit=>isUsableIssuerHit(hit,name,organization));
  if(!source.length || !await connectionStillActive(db,job)) return [];
  let selected=source.map(hit=>hit.url);
  if(process.env.OPENAI_API_KEY) {
    const key=process.env.OPENAI_API_KEY;
    const target={person:name,organization,predicates};
    const preferred=await codexRuntime(budget,key,gateway,source,target).catch(()=>undefined);
    selected=preferred ?? await responsesRuntime(budget,key,gateway,source,target).catch(()=>[]);
  }
  const record=source.find(hit=>selected.includes(hit.url));
  if(!record) return [];
  const subject=name+' | '+organization;
  const company=predicates.length===1&&predicates[0]==='organization_description';
  const observedAt=new Date().toISOString();
  const publishedOn=record.date?.slice(0,10);
  await transaction(db, async c=>{
    if(job.connection_id && !(await c.query(`SELECT 1 FROM connections c WHERE c.owner=$1 AND c.id=$2 AND ${grantActive} FOR SHARE`,
      [job.owner,job.connection_id])).rowCount) return;
    const scope=job.connection_id?{owner:job.owner,connection:job.connection_id}:{owner:job.owner};
    await ingestObservation(scope,{
      url:record.url,issuer:new URL(record.url).hostname,excerpt:record.text,publishedOn,observedAt,
    },[{subject,predicate:company?'organization_description':'role_at',value:record.text,effectiveOn:publishedOn}],c);
  });
  return (await getFacts(db,job.owner,subject,predicates,observedAt.slice(0,10))).current;
}
