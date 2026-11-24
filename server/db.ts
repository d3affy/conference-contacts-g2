import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Pool, PoolClient } from 'pg';
import type { Candidate, EventInfo } from './types.ts';

export function database(url = process.env.DATABASE_URL) {
  if (!url) throw new Error('Set DATABASE_URL for the live service.');
  return new pg.Pool({ connectionString: url, max: 12, connectionTimeoutMillis: 5000 });
}

export async function transaction<T>(db: Pool | PoolClient, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const own = 'totalCount' in db;
  const client = own ? await db.connect() : db;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { if (own) client.release(); }
}

export async function migrate(db: Pool) {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await transaction(db, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('g2-schema-v1'))");
    await c.query(schema);
  });
}

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export async function install(db: Pool) {
  const token = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO installations(id,token_hash) VALUES ($1,$2)', [randomUUID(), digest(token)]);
  return { token };
}

export async function allowUsage(db: Pool, key: string, limit: number) {
  const result = await db.query(`INSERT INTO usage_buckets(key,count,expires_at) VALUES ($1,1,now()+interval '1 hour')
    ON CONFLICT(key) DO UPDATE SET count = CASE WHEN usage_buckets.expires_at<=now() THEN 1 ELSE usage_buckets.count+1 END,
    expires_at = CASE WHEN usage_buckets.expires_at<=now() THEN EXCLUDED.expires_at ELSE usage_buckets.expires_at END
    RETURNING count`, [key]);
  return result.rows[0].count <= limit;
}

function identityKeys(p: Candidate) {
  const keys = ['id:' + p.id];
  for (const network of ['linkedin','x','telegram'] as const) {
    const handle = p.socials[network]?.trim().toLowerCase();
    if (handle && /^[a-z0-9_.%-]{2,160}$/.test(handle)) keys.push(network + ':' + handle);
  }
  return keys;
}

type Research = {
  collectEvent(event: EventInfo): Promise<Candidate[]>;
  enrichProfiles(candidates: Candidate[]): Promise<Candidate[]>;
  normalizeFacets(person: Candidate): NonNullable<Candidate['facets']>;
};

type PublicProfile = Pick<Candidate,'bio'|'socials'|'profileSources'>;
function applyProfile(person: Candidate, profile: PublicProfile): Candidate {
  const refs = profile.profileSources ?? [];
  return { ...person, bio: person.bio || profile.bio, socials: { ...profile.socials, ...person.socials },
    profileSources: refs.length ? refs : person.profileSources, sources: [...person.sources, ...refs.filter(s => !person.sources.some(o => o.url === s.url && o.quote === s.quote))] };
}

/** Only public event data crosses this boundary. User goals never enter the shared cache. */
export async function directory(db: Pool, event: EventInfo, research: Research): Promise<Candidate[]> {
  const c = await db.connect();
  const lock = 'event:' + event.id;
  try {
    await c.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [lock]);
    const cached = await c.query("SELECT id FROM events WHERE id=$1 AND collected_at > now()-interval '6 hours'", [event.id]);
    if (cached.rowCount) {
      const rows = await c.query('SELECT entry FROM event_people WHERE event_id=$1 ORDER BY person_id', [event.id]);
      return rows.rows.map(row => {
        const person = row.entry as Candidate;
        // Cached facets were derived from the profile. Recheck them with the current matching rules.
        return { ...person, facets: research.normalizeFacets({ ...person, facets: undefined }) };
      });
    }
    const retrievedAt=new Date().toISOString();
    const entries=(await research.collectEvent(event)).map(p=>({...p,
      sources:p.sources.map(s=>({...s,retrievedAt:s.retrievedAt??retrievedAt})),
      profileSources:p.profileSources?.map(s=>({...s,retrievedAt:s.retrievedAt??retrievedAt}))}));
    const keys = entries.flatMap(identityKeys);
    const known = await c.query(`SELECT k.key,p.profile,p.refreshed_at > now()-interval '30 days' AS fresh
      FROM person_keys k JOIN people p ON p.id=k.person_id WHERE k.key=ANY($1::text[])`, [keys]);
    const profiles = new Map(known.rows.filter(row => row.fresh).map(row => [row.key,row.profile as PublicProfile]));
    const stale: Candidate[] = [];
    const hydrated = entries.map(person => {
      const profile = identityKeys(person).map(key => profiles.get(key)).find(Boolean);
      if (profile) return applyProfile(person, profile);
      stale.push(person);
      return person;
    });
    const enriched = await research.enrichProfiles(stale);
    const updates = new Map(enriched.map(p => [p.id,p]));
    return await transaction(c, async tx => {
      // Serialize the short identity merge across different concurrent event imports.
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('g2-person-merge'))");
      await tx.query(`INSERT INTO events(id,info,collected_at) VALUES($1,$2,now())
        ON CONFLICT(id) DO UPDATE SET info=excluded.info,collected_at=now()`, [event.id,event]);
      await tx.query('DELETE FROM event_people WHERE event_id=$1', [event.id]);
      const aliases = await tx.query('SELECT key,person_id FROM person_keys WHERE key=ANY($1::text[])',
        [hydrated.flatMap(p => identityKeys(updates.get(p.id) ?? p))]);
      const indexed = new Map<string,string>(aliases.rows.map(r => [r.key,r.person_id]));
      const output = new Map<string,Candidate>();
      for (const original of hydrated) {
        const updated=updates.get(original.id)??original;
        const stamp=(source:Candidate['sources'][number])=>({...source,retrievedAt:source.retrievedAt??retrievedAt});
        const person={...updated,sources:updated.sources.map(stamp),profileSources:updated.profileSources?.map(stamp)};
        const aliases = identityKeys(person);
        const ids = new Set(aliases.map(k => indexed.get(k)).filter((id): id is string => Boolean(id)));
        const id = indexed.get(aliases[0]) ?? (ids.size === 1 ? [...ids][0] : person.id);
        const profile = { bio: person.bio, socials: person.socials, profileSources: person.profileSources ?? [] };
        const refreshed = updates.has(original.id) && Boolean(person.bio || person.profileSources?.length || Object.values(person.socials).some(Boolean));
        await tx.query(`INSERT INTO people(id,profile,refreshed_at) VALUES($1,$2,CASE WHEN $3 THEN now() END)
          ON CONFLICT(id) DO UPDATE SET profile=CASE WHEN $3 THEN excluded.profile ELSE people.profile END,
          refreshed_at=CASE WHEN $3 THEN now() ELSE people.refreshed_at END`, [id,profile,refreshed]);
        for (const key of aliases) {
          if (indexed.has(key)) continue;
          await tx.query('INSERT INTO person_keys(key,person_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [key,id]);
          indexed.set(key,id);
        }
        const existing = output.get(id);
        const merged = existing ? { ...existing, sources: [...existing.sources,...person.sources] } : { ...person,id };
        merged.facets = research.normalizeFacets(merged);
        output.set(id,merged);
      }
      const rows = [...output.values()];
      await tx.query(`INSERT INTO event_people(event_id,person_id,entry)
        SELECT $1, item->>'id', item FROM jsonb_array_elements($2::jsonb) AS item`, [event.id,JSON.stringify(rows)]);
      return rows;
    });
  } finally {
    try { await c.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [lock]); }
    finally { c.release(); }
  }
}
