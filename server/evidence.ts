import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { digest } from './db.ts';
import { normalized } from './identity.ts';
import { httpsUrl, problem } from './input.ts';
import { grantActive } from './personal.ts';
import type { Evidence } from './personal.ts';

export type Scope = 'public' | { owner: string; connection?: string };
export type Observation = { url: string; issuer: string; excerpt: string; publishedOn?: string; observedAt: string; sourceKey?: string };
export type Predicate = 'role_at' | 'organization_description' | 'public_program' | 'investment_geography' | 'public_statement' | 'registry_identifier';
export type Claim = {subject: string; predicate: Predicate; value: string; effectiveOn?: string; untilOn?: string};
export type Fact = {
  id: string; predicate: Predicate; value: string; effective_on: string | null; until_on: string | null; evidence: Evidence;
};

export function sourceUrl(input: string) {
  const value = httpsUrl(input);
  if (!value) return;
  const url = new URL(value);
  for (const key of url.searchParams.keys()) {
    if (/(?:token|secret|auth|session|password|email|signature|x-amz|oauth|^key$|^code$)/i.test(key)) return;
  }
  for (const key of [...url.searchParams.keys()]) if (/^(utm_.*|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  return url.href;
}

export async function ingestObservation(scope: Scope, source: Observation, claims: Claim[], client: PoolClient) {
  const url = sourceUrl(source.url);
  if (!url || !source.excerpt.trim() || !source.issuer.trim() || !Number.isFinite(Date.parse(source.observedAt)) || !claims.length || claims.length > 20) {
    throw problem(422, 'Invalid evidence.');
  }
  const owner = scope === 'public' ? null : scope.owner;
  const connection = scope === 'public' ? null : scope.connection ?? null;
  if (connection && !(await client.query(`SELECT c.id FROM connections c WHERE c.id=$1 AND c.owner=$2 AND ${grantActive} FOR SHARE`, [connection, owner])).rowCount) {
    throw problem(404, 'Source unavailable.');
  }
  const scopeKey = scope === 'public' ? 'public' : 'owner:' + owner + (connection ? ':source:' + connection : '');
  const key = digest([source.sourceKey ?? url, normalized(source.excerpt)].join('\0'));
  const saved = await client.query<{id: string; created: boolean}>(`INSERT INTO source_observations(id,scope_key,owner,connection_id,source_key,url,issuer,published_on,observed_at,excerpt)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(scope_key,source_key) DO UPDATE SET
    observed_at=GREATEST(source_observations.observed_at,EXCLUDED.observed_at),usable=true RETURNING id,(xmax=0) AS created`,
  [randomUUID(), scopeKey, owner, connection, key, url, source.issuer.slice(0, 120), source.publishedOn ?? null, source.observedAt, source.excerpt.slice(0, 800)]);
  const observation = saved.rows[0];
  const evidence: Evidence[] = [];
  for (const candidate of claims) {
    const subject = normalized(candidate.subject).slice(0, 250);
    const value = candidate.value.trim().slice(0, 500);
    if (!subject || !value) throw problem(422, 'Invalid assertion.');
    const stable = digest(JSON.stringify([subject, candidate.predicate, normalized(value), candidate.effectiveOn ?? null, candidate.untilOn ?? null]));
    const inserted = await client.query<{id: string}>(`INSERT INTO claims(id,scope_key,subject,predicate,value,effective_on,until_on,stable_key)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(scope_key,stable_key) DO UPDATE SET stable_key=claims.stable_key RETURNING id`,
    [randomUUID(), scopeKey, subject, candidate.predicate, value, candidate.effectiveOn ?? null, candidate.untilOn ?? null, stable]);
    const claimId = inserted.rows[0].id;
    const link = await client.query<{id: string}>(`INSERT INTO claim_evidence(id,claim_id,observation_id) VALUES($1,$2,$3)
      ON CONFLICT(claim_id,observation_id) DO UPDATE SET claim_id=claim_evidence.claim_id RETURNING id`, [randomUUID(), claimId, observation.id]);
    evidence.push({ id: link.rows[0].id, claim_id: claimId, url, label: source.issuer.slice(0, 120), observed_at: source.observedAt, excerpt: source.excerpt.slice(0, 500) });
  }
  return { observation_id: observation.id, status: observation.created ? 'created' : 'unchanged', evidence };
}

export async function getFacts(db: Pool | PoolClient, owner: string, subject: string, predicates: Predicate[], asOf: string) {
  const r = await db.query<Fact>(`SELECT c0.id,c0.predicate,c0.value,c0.effective_on::text,c0.until_on::text,
    jsonb_build_object('id',e.id,'claim_id',c0.id,'url',s.url,'label',s.issuer,'observed_at',s.observed_at,'excerpt',s.excerpt) AS evidence
    FROM claims c0 JOIN claim_evidence e ON e.claim_id=c0.id JOIN source_observations s ON s.id=e.observation_id
    LEFT JOIN connections c ON c.id=s.connection_id
    WHERE c0.subject=$2 AND c0.predicate=ANY($3) AND s.usable AND (s.observed_at AT TIME ZONE 'UTC')::date<=$4::date AND
    (s.owner IS NULL OR s.owner=$1) AND (s.connection_id IS NULL OR (c.owner=$1 AND ${grantActive}))
    ORDER BY c0.effective_on DESC NULLS LAST,s.observed_at DESC,e.id LIMIT 30`, [owner, normalized(subject), predicates, asOf]);
  return relevantFacts(r.rows, asOf);
}

export function independentEvidence(rows: Fact[]) {
  const sources = new Set<string>();
  const excerpts = new Set<string>();
  const grouped: Fact[] = [];
  for (const row of rows) {
    const host = new URL(row.evidence.url).hostname.replace(/^www\./,'');
    const excerpt = normalized(row.evidence.excerpt ?? '');
    if (sources.has(host) || (excerpt && excerpts.has(excerpt))) continue;
    sources.add(host);
    if (excerpt) excerpts.add(excerpt);
    grouped.push(row);
  }
  return grouped;
}

export function relevantFacts(rows: Fact[], asOf: string) {
  const dated = rows.filter(row => !row.effective_on || row.effective_on <= asOf)
    .sort((a,b) => (b.effective_on ?? '').localeCompare(a.effective_on ?? ''));
  const historical = dated.filter(row => row.until_on && row.until_on <= asOf);
  const current = dated.filter(row => !row.until_on || row.until_on > asOf);
  const superseded = current.filter(row => row.predicate === 'role_at' && row.effective_on && current.some(newer =>
    newer.predicate === row.predicate && newer.effective_on && newer.effective_on > row.effective_on! &&
    new URL(newer.evidence.url).hostname === new URL(row.evidence.url).hostname &&
    /\b(?:succeeds|replaces|succeeded|replaced)\b/i.test(newer.evidence.excerpt ?? '') &&
    normalized(newer.evidence.excerpt ?? '').includes(normalized(row.value))));
  const ids = new Set(superseded.map(row => row.id));
  return { current: current.filter(row => !ids.has(row.id)), historical: [...historical, ...superseded] };
}
