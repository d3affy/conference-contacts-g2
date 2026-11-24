CREATE TABLE IF NOT EXISTS installations (
  id uuid PRIMARY KEY, token_hash text UNIQUE NOT NULL,
  profile text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS events (
  id text PRIMARY KEY, info jsonb NOT NULL, collected_at timestamptz
);
CREATE TABLE IF NOT EXISTS people (
  id text PRIMARY KEY, profile jsonb NOT NULL, refreshed_at timestamptz
);
ALTER TABLE people ADD COLUMN IF NOT EXISTS refresh_failed_at timestamptz;
CREATE TABLE IF NOT EXISTS person_keys (
  key text PRIMARY KEY, person_id text NOT NULL REFERENCES people(id)
);
CREATE TABLE IF NOT EXISTS event_people (
  event_id text NOT NULL REFERENCES events(id), person_id text NOT NULL REFERENCES people(id),
  entry jsonb NOT NULL, retrieved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(event_id, person_id)
);
CREATE TABLE IF NOT EXISTS searches (
  id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES installations(id),
  query text NOT NULL, profile text NOT NULL, intent jsonb, choices jsonb, selected jsonb,
  event_id text REFERENCES events(id), results jsonb, error text,
  status text NOT NULL DEFAULT 'queued', stage text NOT NULL DEFAULT 'Queued',
  created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  lease uuid, lease_until timestamptz, attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS searches_queue ON searches (created_at) WHERE status IN ('queued','working');
CREATE INDEX IF NOT EXISTS searches_owner_event ON searches (owner,event_id,completed_at DESC) WHERE status='done';
ALTER TABLE searches ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'match';
ALTER TABLE searches ADD COLUMN IF NOT EXISTS roster_size integer;
CREATE TABLE IF NOT EXISTS contacts (
  owner uuid NOT NULL REFERENCES installations(id), event_id text NOT NULL REFERENCES events(id),
  person_id text NOT NULL REFERENCES people(id), state jsonb NOT NULL, card jsonb NOT NULL,
  PRIMARY KEY(owner,event_id,person_id)
);
CREATE TABLE IF NOT EXISTS usage_buckets (
  key text PRIMARY KEY, count integer NOT NULL, expires_at timestamptz NOT NULL
);
