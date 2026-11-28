ALTER TABLE profile_sources
  ADD COLUMN facts jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN last_checked_at timestamptz,
  ADD COLUMN last_success_at timestamptz,
  ADD COLUMN next_refresh_at timestamptz,
  ADD COLUMN refresh_status text NOT NULL DEFAULT 'pending';
ALTER TABLE profile_sources DROP CONSTRAINT profile_sources_provider_check;
ALTER TABLE profile_sources ADD CHECK(provider IN ('github','linkedin','website','linkedin_archive','github_private'));
CREATE INDEX profile_sources_due ON profile_sources(next_refresh_at) WHERE provider IN ('github','website','linkedin');
ALTER TABLE turns ADD COLUMN memory jsonb NOT NULL DEFAULT '[]';
ALTER TABLE chat_preferences ADD COLUMN goal_updated_at timestamptz, ADD COLUMN about_updated_at timestamptz;
ALTER TABLE chat_preferences ALTER COLUMN goal_updated_at SET DEFAULT now(), ALTER COLUMN about_updated_at SET DEFAULT now();
CREATE TABLE memory_overrides (
  owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  fact_id text NOT NULL,
  replacement text CHECK(char_length(replacement) BETWEEN 1 AND 600),
  PRIMARY KEY(owner,fact_id)
);
DO $$ BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON memory_overrides TO beforehi_api;
  END IF;
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_worker') THEN
    GRANT SELECT ON memory_overrides TO beforehi_worker;
    GRANT SELECT,UPDATE ON profile_sources TO beforehi_worker;
  END IF;
END $$;
