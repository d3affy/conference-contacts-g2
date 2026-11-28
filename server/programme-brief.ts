import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Answer,Evidence } from './personal.ts';
import { publicProgrammeContact } from './briefs.ts';
import { ingestObservation,sourceUrl } from './evidence.ts';
import type { Claim,Predicate } from './evidence.ts';
import { normalized } from './identity.ts';
import { programmePersonReason,programmePersonSource } from './ranking.ts';
import type { Candidate,Ranked } from './types.ts';

export async function writeSource(c:PoolClient,person:Candidate,predicate:Predicate='public_program') {
  const parts: Evidence[] = [];
  for (const origin of person.sources.filter(src => src.quote && sourceUrl(src.url)).slice(0,3)) {
    const claims:Claim[] = [{subject:person.name + ' | ' + person.company,predicate,value:origin.quote}];
    const quoted = normalized(origin.quote);
    if (person.role && quoted.includes(normalized(person.role)) && quoted.includes(normalized(person.name))) {
      claims.push({subject:claims[0].subject,predicate:'role_at',value:person.role});
    }
    if(person.company && quoted.includes(normalized(person.company)) && /\b(?:builds|develops|provides|manufactures)\b/i.test(origin.quote)) {
      claims.push({subject:person.company,predicate:'organization_description',value:origin.quote});
    }
    const evidence = await ingestObservation('public',{
      url:origin.url,issuer:origin.label,excerpt:origin.quote,observedAt:origin.retrievedAt ?? new Date().toISOString(),
      publishedOn:origin.publishedAt?.slice(0,10),
    },claims,c);
    parts.push(...evidence.evidence);
  }
  return [...new Map(parts.map(e=>[e.id,e])).values()];
}

export function personAnswer(person:Candidate,evidence:Evidence[],rank?:Ranked):Answer {
  const role = person.role ? [person.role,person.company].filter(Boolean).join(' at ') : person.company;
  const published = evidence.length > 0;
  const detail = published ? [rank?.reason ?? evidence[0].excerpt,rank?.opener ? 'Ask: ' + rank.opener : undefined].filter(Boolean).join('\n\n')
    : 'The identity or professional role could not be confirmed with a public source.';
  const title = published ? [person.name,role].filter(Boolean).join(' · ') : person.name;
  const source=rank&&evidence.map(item=>programmePersonSource(person,item.url,rank.reason)).find(Boolean);
  return { answer_id:randomUUID(),outcome:published ? 'supported' : 'partial',hud:title.slice(0,105),detail,
    as_of:evidence[0]?.observed_at,missing:published ? [] : ['verified_profile'],evidence,contact:published?publicProgrammeContact(person):undefined,
    why:source?programmePersonReason(person,source.quote,rank?.match):undefined,conversation:published?rank?.opener || undefined:undefined };
}
