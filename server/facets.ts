import type { Facets, Candidate } from './types.ts';
const dictionaries:Record<keyof Facets,Record<string,RegExp>> = {
  roles:{
    investor:/\b(?:investors?|venture capital(?:ist)?s?|angel invest\w*|VCs?|general partners?|GP at\b|partner at [\w &]+ (?:ventures|capital))\b|инвестор|венчур/i,
    founder:/\b(?:co[- ]?)?founders?\b|основател|фаундер/i,
    engineer:/\b(?:engineers?|developers?|CTO|chief technology officer)\b|инженер|разработчик/i,
    designer:/\bdesigners?\b|дизайнер/i, organizer:/\b(?:hosts?|organi[sz]ers?)\b|организатор/i,
    speaker:/\b(?:speak(?:er|ing)s?|presenters?|panell?ists?)\b|спикер|докладчик/i
  },
  topics:{ AI:/\b(?:AI|ML|machine learning|artificial intelligence)\b|(?:^|\s)ии(?:\s|$)|машинно[ег]/i,
    fintech:/fintech|финтех/i, web3:/web\s?3|crypto|крипт/i, SaaS:/\bsaas\b/i,
    devtools:/\bdev(?:eloper)?\s?tools|developer tooling|инструмент\w* для разработчик/iu,
    climate:/climate|климат/i, health:/health|медтех/i, startup:/startup|стартап/i},
  stages:{'pre-seed':/\bpre[-\s]+seed\b|пресид/i,seed:/\bseed\b|посевн/i,'series a':/series\s+a\b|серии а/i,'series b':/series\s+b\b|серии б/i},
  geographies:{Berlin:/berlin|берлин/i,London:/london|лондон/i,Paris:/paris|париж/i,'San Francisco':/san francisco|сан-франциско/i,
    'New York':/new york|нью-йорк/i,Europe:/\beurope\b|европ/i,US:/\b(?:usa|united states|us-based)\b|сша/i}
};
export function extractFacets(input:string):Facets {
  const text = input.replace(/[‐‑–—]/gu, '-');
  const withoutPreSeed = text.replace(/\bpre[-\s]+seed\b/giu, ' ');
  const select=(k:keyof Facets)=>Object.entries(dictionaries[k]).filter(([name,regex])=>
    regex.test(k === 'stages' && name === 'seed' ? withoutPreSeed : text)).map(([name])=>name.toLowerCase());
  return {roles:select('roles'),topics:select('topics'),stages:select('stages'),geographies:select('geographies')};
}
export function canonical(key:keyof Facets,value:string) {
  return extractFacets(value)[key][0]??value.trim().toLowerCase();
}
export function isKnownFacet(key: keyof Facets, term: string) {
  return Object.keys(dictionaries[key]).some(label => label.toLowerCase() === term);
}

function statesInvestorRole(person: Candidate) {
  const partner = /^(?:(?:managing|founding|venture|investment)\s+)?partner$/iu.test(person.role.trim());
  // 500 Global identifies itself as a venture capital firm at https://500.co/.
  if (partner && /(?:^500 global$|\b(?:ventures|venture capital|venture fund)$)/iu.test(person.company.trim())) return true;
  const title = /^(?:(?:early[- ]stage|seed|pre[- ]seed|angel|venture capital)\s+)*investor\b(?=$|[,/&:]|\s+(?:@|(?:at|and|with|in|backing|investing|focused)\b))|^(?:venture capitalist|general partner)\b|^vc(?:$|[,:/@]|\s+(?:at\b|@))|^(?:gp|partner) at\b[^;]{0,90}\b(?:capital|ventures|fund|partners)\b|^(?:венчурный\s+)?инвестор(?:$|[\s,:/])/iu;
  const named = person.name.trim().toLowerCase() + ' is ';
  return [person.role, person.bio].some(text => text.split(/[.!?\n;|]/u).some(segment => {
    const statement = segment.trim();
    const description = statement.toLowerCase().startsWith(named) ? statement.slice(named.length) : statement;
    return /^(?:i invest in|инвестирую в)\s/iu.test(description)
      || title.test(description.replace(/^(?:i am|i['’]m|я)\s+/iu, '').replace(/^(?:an?|the)\s+/iu, ''));
  }));
}

export function normalizeFacets(c:Candidate):Facets {
  const extracted=extractFacets([c.role,c.company,c.bio,c.attendance].join(' '));
  extracted.roles = extracted.roles.filter(role => role !== 'investor');
  if (statesInvestorRole(c)) extracted.roles.push('investor');
  if (c.attendance==='speaker') extracted.roles.push('speaker');
  if (c.attendance==='host') extracted.roles.push('organizer');
  for (const k of Object.keys(extracted) as (keyof Facets)[])
    extracted[k]=[...new Set([...extracted[k],...(c.facets?.[k]??[]).map(v=>canonical(k,v))])];
  return extracted;
}
