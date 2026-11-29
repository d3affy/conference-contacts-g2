import { readFile } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Pool, PoolClient } from 'pg';
import type { Candidate, EventInfo, ProfileChecks } from './types.ts';
import { normalized } from './identity.ts';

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
  const beforeHi = await readFile(new URL('./schema-beforehi.sql', import.meta.url), 'utf8');
  const chat = await readFile(new URL('./schema-chat.sql', import.meta.url), 'utf8');
  const topic = await readFile(new URL('./schema-topic.sql', import.meta.url), 'utf8');
  const topicPersonal = await readFile(new URL('./schema-topic-personal.sql', import.meta.url), 'utf8');
  await transaction(db, async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('g2-schema-v1'))");
    await c.query(schema);
    await c.query('CREATE TABLE IF NOT EXISTS beforehi_schema_migrations(version integer PRIMARY KEY)');
    const migration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (1) ON CONFLICT DO NOTHING RETURNING version');
    if (migration.rowCount) await c.query(beforeHi);
    const chatMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (2) ON CONFLICT DO NOTHING RETURNING version');
    if (chatMigration.rowCount) await c.query(chat);
    const topicMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (3) ON CONFLICT DO NOTHING RETURNING version');
    if (topicMigration.rowCount) await c.query(topic);
    const talkMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (4) ON CONFLICT DO NOTHING RETURNING version');
    if (talkMigration.rowCount) await c.query(`ALTER TABLE topic_threads DROP CONSTRAINT topic_threads_topic_kind_check,
      ADD CONSTRAINT topic_threads_topic_kind_check CHECK (topic_kind IN ('event','meeting','person','brief','talk'))`);
    const upcomingMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (5) ON CONFLICT DO NOTHING RETURNING version');
    if (upcomingMigration.rowCount) await c.query(`
      ALTER TABLE bookmarks ADD COLUMN event_id text REFERENCES events, ADD COLUMN upcoming boolean NOT NULL DEFAULT false;
      WITH legacy AS (
        SELECT DISTINCT ON (b.owner,e.id) b.id AS bookmark_id,e.id AS event_id
        FROM bookmarks b JOIN work_jobs j ON j.owner=b.owner AND j.result->>'brief_id'=b.brief_id::text
        JOIN events e ON e.id=COALESCE(j.result->>'event_id',j.input->'chat'->'context'->>'event_id')
        WHERE e.info->>'url' ~ '^https://(luma[.]com|lu[.]ma)/' AND j.state IN ('done','partial')
          AND (j.kind='event' OR j.input ? 'topic_overview')
        ORDER BY b.owner,e.id,b.pinned DESC,b.saved_at DESC,b.id
      )
      UPDATE bookmarks b SET event_id=legacy.event_id FROM legacy WHERE b.id=legacy.bookmark_id;
      CREATE UNIQUE INDEX bookmarks_owner_event ON bookmarks(owner,event_id) WHERE event_id IS NOT NULL;
    `);
    const topicAccessMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (6) ON CONFLICT DO NOTHING RETURNING version');
    if (topicAccessMigration.rowCount) await c.query(`
      DO $$ BEGIN
        IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='beforehi_worker') THEN
          GRANT SELECT ON topic_threads TO beforehi_worker;
        END IF;
      END $$;
    `);
    const chatTitleMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (7) ON CONFLICT DO NOTHING RETURNING version');
    if (chatTitleMigration.rowCount) await c.query('ALTER TABLE threads ADD COLUMN title text');
    const onboardingMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (8) ON CONFLICT DO NOTHING RETURNING version');
    if(onboardingMigration.rowCount)await c.query(`
      ALTER TABLE accounts ADD COLUMN onboarding_step text NOT NULL DEFAULT 'done'
        CHECK (onboarding_step IN ('calendar','profile','done'));
      ALTER TABLE accounts ALTER COLUMN onboarding_step SET DEFAULT 'calendar';
      ALTER TABLE oauth_states ADD COLUMN provider text NOT NULL DEFAULT 'calendar';
      CREATE TABLE profile_sources (
        id uuid PRIMARY KEY,
        owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
        provider text NOT NULL CHECK (provider IN ('github','linkedin','website')),
        url text NOT NULL,
        label text NOT NULL,
        summary text NOT NULL DEFAULT '',
        projects jsonb NOT NULL DEFAULT '[]',
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (owner,provider,url)
      );
    `);
    const onboardingGoalMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (9) ON CONFLICT DO NOTHING RETURNING version');
    if(onboardingGoalMigration.rowCount)await c.query(`
      ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_onboarding_step_check;
      ALTER TABLE accounts ADD CONSTRAINT accounts_onboarding_step_check
        CHECK (onboarding_step IN ('calendar','profile','goal','done'));
    `);
    const topicPersonalMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (10) ON CONFLICT DO NOTHING RETURNING version');
    if(topicPersonalMigration.rowCount) await c.query(topicPersonal);
    const memoryMigration=await c.query('INSERT INTO beforehi_schema_migrations VALUES (11) ON CONFLICT DO NOTHING RETURNING version');
    if(memoryMigration.rowCount) {
      await c.query(await readFile(new URL('./schema-user-memory.sql',import.meta.url),'utf8'));
      await c.query(await readFile(new URL('./schema-github-private.sql',import.meta.url),'utf8'));
    }
    const purgeMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (12) ON CONFLICT DO NOTHING RETURNING version');
    if (purgeMigration.rowCount) await c.query(`
      DO $$ BEGIN
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
          GRANT SELECT (scope_key), DELETE ON claims TO beforehi_api;
        END IF;
      END $$;
    `);
    const githubIdentityMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (13) ON CONFLICT DO NOTHING RETURNING version');
    if (githubIdentityMigration.rowCount) await c.query(`
      ALTER TABLE oauth_states ADD COLUMN github_login text;
      ALTER TABLE profile_sources ADD COLUMN github_authorized_at timestamptz;
    `);
    const glassesAccessMigration = await c.query('INSERT INTO beforehi_schema_migrations VALUES (14) ON CONFLICT DO NOTHING RETURNING version');
    if (glassesAccessMigration.rowCount) await c.query(`
      DO $$ BEGIN
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
          GRANT INSERT, UPDATE (observed_at, usable) ON source_observations TO beforehi_api;
          GRANT INSERT, SELECT (id, scope_key, stable_key), UPDATE (stable_key) ON claims TO beforehi_api;
          GRANT INSERT, UPDATE (claim_id) ON claim_evidence TO beforehi_api;
        END IF;
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_worker') THEN
          GRANT SELECT (account_id) ON account_installations TO beforehi_worker;
        END IF;
      END $$;
    `);
    const installationOAuth = await c.query('INSERT INTO beforehi_schema_migrations VALUES (15) ON CONFLICT DO NOTHING RETURNING version');
    if(installationOAuth.rowCount) await c.query(`
      ALTER TABLE oauth_states ALTER COLUMN session_hash DROP NOT NULL,
        ADD COLUMN installation_hash text REFERENCES installations(token_hash) ON DELETE CASCADE,
        ADD CONSTRAINT oauth_state_one_session CHECK (num_nonnulls(session_hash,installation_hash)=1);
      DO $$ BEGIN
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
          GRANT UPDATE (owner,scope_key) ON source_observations TO beforehi_api;
          GRANT UPDATE (scope_key) ON claims TO beforehi_api;
          GRANT UPDATE (owner) ON private_roster TO beforehi_api;
        END IF;
      END $$;
    `);
    const descriptions=await c.query('INSERT INTO beforehi_schema_migrations VALUES (16) ON CONFLICT DO NOTHING RETURNING version');
    if(descriptions.rowCount)await c.query(await readFile(new URL('./schema-source-descriptions.sql',import.meta.url),'utf8'));
    const projectExclusions=await c.query('INSERT INTO beforehi_schema_migrations VALUES (17) ON CONFLICT DO NOTHING RETURNING version');
    if(projectExclusions.rowCount)await c.query(`
      CREATE TABLE profile_project_exclusions (
        owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
        project_name text NOT NULL,
        project_url text NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX profile_project_exclusions_identity ON profile_project_exclusions(owner,md5(project_name),md5(project_url));
      DO $$ BEGIN
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
          GRANT SELECT,INSERT,DELETE ON profile_project_exclusions TO beforehi_api;
        END IF;
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_worker') THEN
          GRANT SELECT ON profile_project_exclusions TO beforehi_worker;
        END IF;
      END $$;
    `);
    const restorePrivateProjects=await c.query('INSERT INTO beforehi_schema_migrations VALUES (18) ON CONFLICT DO NOTHING RETURNING version');
    if(restorePrivateProjects.rowCount)await c.query(`DO $$ BEGIN
      IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_worker') THEN
        GRANT DELETE ON profile_project_exclusions TO beforehi_worker;
      END IF;
    END $$`);
    const lumaAccounts = await c.query('INSERT INTO beforehi_schema_migrations VALUES (19) ON CONFLICT DO NOTHING RETURNING version');
    if (lumaAccounts.rowCount) await c.query(`
      ALTER TABLE connections DROP CONSTRAINT connections_provider_check,
        ADD CHECK (provider IN ('google_calendar','ics','luma','program','organizer_csv','luma_account'));
      CREATE UNIQUE INDEX connections_luma_account ON connections(owner) WHERE provider='luma_account' AND active;
      ALTER TABLE meetings ADD COLUMN registration_status text, ADD COLUMN location text,
        ADD COLUMN luma_event_id text, ADD COLUMN public_event_url boolean NOT NULL DEFAULT true,
        ADD COLUMN in_upcoming boolean NOT NULL DEFAULT true;
      CREATE INDEX meetings_owner_luma_id ON meetings(owner,luma_event_id) WHERE luma_event_id IS NOT NULL;
      ALTER TABLE oauth_states ADD COLUMN stay_on_calendar boolean NOT NULL DEFAULT false;
      DO $$ BEGIN
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_worker') THEN
          GRANT UPDATE (credential) ON connections TO beforehi_worker;
          GRANT SELECT (registration_status,location,luma_event_id,public_event_url,in_upcoming),
            INSERT (registration_status,location,luma_event_id,public_event_url,in_upcoming),
            UPDATE (registration_status,location,luma_event_id,public_event_url,in_upcoming) ON meetings TO beforehi_worker;
        END IF;
        IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
          GRANT SELECT (stay_on_calendar),INSERT (stay_on_calendar) ON oauth_states TO beforehi_api;
          GRANT SELECT (registration_status,location,luma_event_id,public_event_url,in_upcoming),
            INSERT (registration_status,location,luma_event_id,public_event_url,in_upcoming),
            UPDATE (registration_status,location,luma_event_id,public_event_url,in_upcoming) ON meetings TO beforehi_api;
        END IF;
      END $$;
    `);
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
  enrichProfiles(candidates: Candidate[]): Promise<ProfileChecks>;
  normalizeFacets(person: Candidate): NonNullable<Candidate['facets']>;
};

type PublicProfile = Pick<Candidate,'bio'|'socials'|'profileSources'> & Partial<Pick<Candidate,'name'|'company'>>;
type KnownProfile = { key: string; person_id: string; profile: PublicProfile; refreshed_at: Date | null; fresh: boolean | null; can_retry: boolean };

function matchProfile(person: Candidate, known: Map<string, KnownProfile>) {
  const [key, ...aliases] = identityKeys(person);
  const direct = known.get(key);
  if (direct) return direct;
  const matches = aliases.flatMap(alias => known.get(alias) ?? []).filter(match => {
    const previous=match.profile;
    return previous.name && previous.company && person.company && normalized(previous.name)===normalized(person.name) &&
      normalized(previous.company)===normalized(person.company);
  });
  if (new Set(matches.map(match => match.person_id)).size === 1) return matches[0];
}

function applyProfile(person: Candidate, profile: PublicProfile): Candidate {
  const refs = person.bio ? person.profileSources ?? [] : profile.profileSources ?? [];
  const socials = Object.fromEntries(Object.entries(person.socials).filter(([, value]) => value));
  return { ...person, bio: person.bio || profile.bio, socials: { ...profile.socials, ...socials },
    profileSources: refs, sources: [...person.sources, ...refs.filter(s => !person.sources.some(o => o.url === s.url && o.quote === s.quote))] };
}

function observedProfile(person: Candidate, previous?: KnownProfile) {
  if (person.bio) return true;
  const native = person.id.startsWith('luma:') || person.id.startsWith('x:');
  if (!previous?.profile.bio) return native || Object.values(person.socials).some(Boolean);
  // A known source can remove its own bio. An empty Luma bio cannot invalidate a bio from elsewhere.
  if (!native || previous.key !== 'id:' + person.id) return false;
  const nativeLabels = person.id.startsWith('luma:') ? ['Luma host', 'Luma featured guest'] : ['Public X bio'];
  return previous.profile.profileSources?.some(source => nativeLabels.includes(source.label)) ?? false;
}

/** Only public event data crosses this boundary. User goals never enter the shared cache. */
export async function directory(db: Pool, event: EventInfo, research: Research): Promise<Candidate[]> {
  const c = await db.connect();
  const lock = 'event:' + event.id;
  try {
    await c.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [lock]);
    const cached = await c.query(`SELECT collected_at > now()-interval '6 hours' AS fresh, EXISTS (
      SELECT 1 FROM event_people ep JOIN people p ON p.id=ep.person_id WHERE ep.event_id=e.id AND (
        p.refreshed_at > ep.retrieved_at OR (p.refreshed_at <= now()-interval '24 hours'
          AND (p.refresh_failed_at IS NULL OR p.refresh_failed_at <= now()-interval '1 hour'))
      )) AS needs_profile_update FROM events e WHERE id=$1`, [event.id]);
    const cache = cached.rows[0];
    async function cachedRoster(): Promise<Candidate[]> {
      const rows = await c.query('SELECT entry FROM event_people WHERE event_id=$1 ORDER BY person_id', [event.id]);
      return rows.rows.map(row => {
        const person = row.entry as Candidate;
        // Cached facets were derived from the profile. Recheck them with the current matching rules.
        return { ...person, facets: research.normalizeFacets({ ...person, facets: undefined }) };
      });
    }
    if (cache?.fresh && !cache.needs_profile_update) return await cachedRoster();

    let collected: Candidate[];
    try { collected = await research.collectEvent(event); }
    catch (error) {
      if (!cache?.fresh) throw error;
      await c.query(`UPDATE people p SET refresh_failed_at=now() FROM event_people ep
        WHERE ep.event_id=$1 AND ep.person_id=p.id AND p.refreshed_at <= now()-interval '24 hours'`, [event.id]);
      return await cachedRoster();
    }
    const retrievedAt=new Date().toISOString();
    const stamp=(source:Candidate['sources'][number])=>({...source,retrievedAt:source.retrievedAt??retrievedAt});
    const entries=collected.map(p=>({...p,sources:p.sources.map(stamp),profileSources:p.profileSources?.map(stamp)}));
    const keys = entries.flatMap(identityKeys);
    const known = await c.query<KnownProfile>(`SELECT k.key,k.person_id,p.profile,p.refreshed_at,
      p.refreshed_at > now()-interval '24 hours' AS fresh,
      p.refresh_failed_at IS NULL OR p.refresh_failed_at <= now()-interval '1 hour' AS can_retry
      FROM person_keys k JOIN people p ON p.id=k.person_id WHERE k.key=ANY($1::text[])`, [keys]);
    const profiles = new Map(known.rows.map(row => [row.key,row]));
    const roster = entries.map(person => ({person, previous:matchProfile(person,profiles)}));
    const stale = roster.filter(({previous}) => !previous?.fresh && previous?.can_retry !== false)
      .sort((a,b) => (a.previous?.refreshed_at?.getTime() ?? Number.MAX_SAFE_INTEGER)
        - (b.previous?.refreshed_at?.getTime() ?? Number.MAX_SAFE_INTEGER));
    const attempted = new Set(stale.map(({person}) => person.id));
    const noChecks:ProfileChecks={verified:[],deferred:[]};
    const checks = stale.length ? await research.enrichProfiles(stale.map(row => row.person)).catch(() => noChecks) : noChecks;
    const updates = new Map(checks.verified.map(person => [person.id,person]));
    const deferred = new Set(checks.deferred);
    const checkedAt = new Date().toISOString();
    const hydrated = roster.map(({person, previous}) => {
      const update = updates.get(person.id);
      const checked = attempted.has(person.id);
      const verified = checked && (Boolean(update) || observedProfile(person,previous));
      const value = update ?? (!verified && previous ? applyProfile(person,previous.profile) : person);
      return { person:value, verified, failed:checked && !verified && !deferred.has(person.id) && Boolean(previous?.refreshed_at) };
    });
    return await transaction(c, async tx => {
      // Serialize the short identity merge across different concurrent event imports.
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('g2-person-merge'))");
      await tx.query(`INSERT INTO events(id,info,collected_at) VALUES($1,$2,now())
        ON CONFLICT(id) DO UPDATE SET info=excluded.info,collected_at=now()`, [event.id,event]);
      await tx.query('DELETE FROM event_people WHERE event_id=$1', [event.id]);
      const aliases = await tx.query('SELECT key,person_id FROM person_keys WHERE key=ANY($1::text[])',
        [hydrated.flatMap(row => identityKeys(row.person))]);
      const indexed = new Map<string,string>(aliases.rows.map(r => [r.key,r.person_id]));
      const output = new Map<string,Candidate>();
      for (const {person:updated,verified,failed} of hydrated) {
        const person={...updated,sources:updated.sources.map(stamp),profileSources:updated.profileSources?.map(stamp)};
        const aliases = identityKeys(person);
        const ids = new Set(aliases.map(k => indexed.get(k)).filter((id): id is string => Boolean(id)));
        const id = indexed.get(aliases[0]) ?? (ids.size === 1 ? [...ids][0] : person.id);
        const profile = { name:person.name, company:person.company, bio: person.bio, socials: person.socials, profileSources: person.profileSources ?? [] };
        if (verified) {
          await tx.query(`INSERT INTO people(id,profile,refreshed_at) VALUES($1,$2,$3)
            ON CONFLICT(id) DO UPDATE SET profile=excluded.profile,refreshed_at=excluded.refreshed_at,refresh_failed_at=NULL
            WHERE people.refreshed_at IS NULL OR people.refreshed_at <= excluded.refreshed_at`, [id,profile,checkedAt]);
        } else {
          await tx.query('INSERT INTO people(id,profile) VALUES($1,$2) ON CONFLICT(id) DO NOTHING', [id,profile]);
          if (failed) await tx.query("UPDATE people SET refresh_failed_at=now() WHERE id=$1 AND refreshed_at <= now()-interval '24 hours'", [id]);
        }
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
