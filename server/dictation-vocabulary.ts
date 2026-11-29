import type { Pool } from 'pg';
import { permittedChatText } from './chat-title.ts';
import { digest } from './db.ts';
import { excludedTextFilter, listProjectExclusions, visibleSource } from './project-exclusions.ts';
import type { ProfessionalFact } from './professional-profile.ts';
import { fullProfileMemoryEnabled, profileFactKey } from './user-memory.ts';

type Source = {
  id: string; provider: string; url: string; summary: string; facts: ProfessionalFact[];
  projects: {name: string; description: string; url: string}[];
};

export function dictationTerms(facts: readonly ProfessionalFact[]) {
  const terms = new Map<string, string>();
  let bytes = 0;
  function add(value = '') {
    const term = value.normalize('NFKC').trim();
    if (terms.size >= 32 || term.length > 60 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N}+#-]*(?: [\p{L}\p{N}][\p{L}\p{M}\p{N}+#-]*){0,3}$/u.test(term)) return;
    if (term.length < 2 || permittedChatText(term) !== term || !/\p{L}/u.test(term)) return;
    const key = term.toLowerCase(), size = encodeURIComponent(term).length + '&keyterm='.length;
    if (terms.has(key) || bytes + size > 1900) return;
    terms.set(key, term);
    bytes += size;
  }
  // Preserve project spellings before allocating space to names mentioned in descriptions.
  for (const fact of facts) if (fact.kind === 'project') add(fact.subject);
  for (const fact of facts) if (fact.kind === 'topic') add(fact.text);
  for (const fact of facts) {
    const text = permittedChatText(fact.text).replace(/\[(?:link|removed|phone|email)\]/gu, ' ');
    for (const match of text.matchAll(/(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}\p{N}]{2,}|[\p{Ll}]+\p{Lu}[\p{L}\p{N}]+)(?![\p{L}\p{N}])/gu)) {
      // An ordinary capital at the beginning of a sentence is weak evidence of a name.
      if (/(?:^|[.!?]\s*)$/u.test(text.slice(0, match.index).trimEnd()) && !/\p{Lu}.*\p{Lu}/u.test(match[0])) continue;
      add(match[0]);
    }
  }
  return [...terms.values()];
}

export async function dictationVocabulary(db: Pool, account: string) {
  const [sources, overrides, exclusions] = await Promise.all([
    db.query<Source>(`SELECT id,provider,url,summary,projects,facts FROM profile_sources
      WHERE owner=$1 AND provider IN ('website','github','linkedin') AND refresh_status <> 'revoked'
      ORDER BY last_success_at DESC NULLS LAST, created_at DESC, id LIMIT 32`, [account]),
    db.query<{fact_id:string}>('SELECT fact_id FROM memory_overrides WHERE owner=$1', [account]),
    listProjectExclusions(db, account),
  ]);
  const hidden = new Set(overrides.rows.map(row => row.fact_id));
  const filterText = excludedTextFilter(exclusions);
  const facts: ProfessionalFact[] = [];
  for (const row of sources.rows) {
    const source = visibleSource(row, exclusions, true);
    const imported: ProfessionalFact[] = fullProfileMemoryEnabled(account) && source.facts.length ? source.facts : source.projects.map(project =>
      ({kind:'project', subject:project.name, text:project.description || project.name}));
    for (const fact of imported) {
      if (fact.private || !['project','topic','readme'].includes(fact.kind)) continue;
      if (hidden.has(digest(profileFactKey(row.id, fact)))) continue;
      facts.push({...fact, subject:filterText(fact.subject ?? ''), text:filterText(fact.text)});
    }
  }
  return dictationTerms(facts);
}
