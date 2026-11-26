CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  telegram_user_id bigint UNIQUE,
  bookmark_revision bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE account_installations (
  installation_id uuid PRIMARY KEY REFERENCES installations ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts
);
CREATE INDEX account_installations_owner ON account_installations(account_id);
CREATE TABLE telegram_sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX telegram_sessions_expiry ON telegram_sessions(expires_at);
CREATE TABLE telegram_proofs (hash text PRIMARY KEY, expires_at timestamptz NOT NULL);
CREATE INDEX telegram_proofs_expiry ON telegram_proofs(expires_at);
CREATE TABLE pairings (
  id uuid PRIMARY KEY,
  installation_id uuid NOT NULL REFERENCES installations ON DELETE CASCADE,
  code_hash text UNIQUE NOT NULL,
  proposed_account_id uuid REFERENCES accounts,
  accepted_account_id uuid REFERENCES accounts,
  transfer_revision text,
  acknowledged_phone boolean NOT NULL DEFAULT false,
  acknowledged_glasses boolean NOT NULL DEFAULT false,
  cancelled boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL
);
CREATE INDEX pairings_install ON pairings(installation_id);
CREATE TABLE connections (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts,
  provider text NOT NULL CHECK (provider IN ('google_calendar','ics','luma','program','organizer_csv')),
  active boolean NOT NULL DEFAULT true,
  credential text,
  cursor text,
  coverage text NOT NULL DEFAULT 'pending',
  revision bigint NOT NULL DEFAULT 1,
  synced_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX connections_google ON connections(owner,provider) WHERE provider='google_calendar' AND active;
CREATE INDEX connections_owner ON connections(owner,created_at DESC);
CREATE TABLE oauth_states (
  hash text PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts,
  session_hash text NOT NULL REFERENCES telegram_sessions ON DELETE CASCADE,
  verifier text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE meetings (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts,
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  external_id text NOT NULL,
  title text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  subject text,
  organization text,
  event_url text,
  UNIQUE(connection_id,external_id)
);
CREATE INDEX meetings_owner_start ON meetings(owner,starts_at,id);
CREATE TABLE private_roster (
  id uuid PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES connections ON DELETE CASCADE,
  owner uuid NOT NULL REFERENCES accounts,
  name text NOT NULL,
  organization text NOT NULL,
  role text NOT NULL,
  slot text NOT NULL DEFAULT '',
  public_url text,
  attendance text NOT NULL
);
CREATE INDEX private_roster_owner ON private_roster(owner,connection_id);
CREATE TABLE source_observations (
  id uuid PRIMARY KEY,
  scope_key text NOT NULL,
  owner uuid REFERENCES accounts,
  connection_id uuid REFERENCES connections ON DELETE CASCADE,
  source_key text NOT NULL,
  url text NOT NULL,
  issuer text NOT NULL,
  published_on date,
  observed_at timestamptz NOT NULL,
  excerpt text NOT NULL,
  usable boolean NOT NULL DEFAULT true,
  UNIQUE(scope_key,source_key),
  CHECK (owner IS NOT NULL OR connection_id IS NULL)
);
CREATE TABLE claims (
  id uuid PRIMARY KEY,
  scope_key text NOT NULL,
  subject text NOT NULL,
  predicate text NOT NULL,
  value text NOT NULL,
  effective_on date,
  until_on date,
  stable_key text NOT NULL,
  UNIQUE(scope_key,stable_key)
);
CREATE INDEX claims_subject ON claims(subject,predicate,scope_key);
CREATE TABLE claim_evidence (
  id uuid PRIMARY KEY,
  claim_id uuid NOT NULL REFERENCES claims ON DELETE CASCADE,
  observation_id uuid NOT NULL REFERENCES source_observations ON DELETE CASCADE,
  UNIQUE(claim_id,observation_id)
);
CREATE TABLE briefs (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts,
  subject text NOT NULL,
  title text NOT NULL,
  connection_id uuid REFERENCES connections ON DELETE SET NULL,
  answer jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX briefs_owner ON briefs(owner,created_at DESC);
CREATE TABLE threads (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts,
  subject text NOT NULL DEFAULT '',
  brief_id uuid REFERENCES briefs ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX threads_owner ON threads(owner);
CREATE TABLE turns (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES threads ON DELETE CASCADE,
  brief_id uuid NOT NULL REFERENCES briefs ON DELETE CASCADE,
  question text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('glasses','telegram')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX turns_thread_date ON turns(thread_id,created_at DESC,id DESC);
CREATE TABLE bookmarks (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts,
  brief_id uuid NOT NULL REFERENCES briefs ON DELETE CASCADE,
  pinned boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  saved_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner,brief_id)
);
CREATE INDEX bookmarks_order ON bookmarks(owner,pinned DESC,saved_at DESC,id DESC);
CREATE TABLE request_receipts (
  owner uuid NOT NULL REFERENCES accounts,
  action text NOT NULL,
  key text NOT NULL,
  body_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner,action,key)
);
CREATE TABLE work_jobs (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL REFERENCES accounts,
  connection_id uuid REFERENCES connections ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('event','brief','calendar','delivery')),
  input_key text NOT NULL,
  input jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','waiting_input','done','partial','failed','cancelled')),
  stage text NOT NULL DEFAULT 'Queued',
  result jsonb,
  lease uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  run_after timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner,kind,input_key)
);
CREATE INDEX work_jobs_queue ON work_jobs(run_after,created_at) WHERE state IN ('queued','running');
CREATE TABLE resolutions (
  id uuid PRIMARY KEY,
  job_id uuid UNIQUE NOT NULL REFERENCES work_jobs ON DELETE CASCADE,
  candidates jsonb NOT NULL,
  choice text,
  expires_at timestamptz NOT NULL
);
CREATE TABLE telegram_updates (id bigint PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE telegram_chats (user_id bigint PRIMARY KEY, chat_id bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE spend_entries (
  project text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('development','judging')),
  provider text NOT NULL,
  run_id text NOT NULL,
  idempotency_key text NOT NULL,
  reserved_max integer NOT NULL CHECK (reserved_max > 0),
  actual integer CHECK (actual >= 0 AND actual <= reserved_max),
  status text NOT NULL CHECK (status IN ('reserved','settled','uncertain')),
  tariff text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project,provider,idempotency_key)
);
