CREATE TABLE source_descriptions (
  owner uuid PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
  revision uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('ready','pending','failed','manual')),
  description text NOT NULL DEFAULT '',
  language text NOT NULL DEFAULT 'en',
  private_ids uuid[] NOT NULL DEFAULT '{}',
  run_after timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX source_descriptions_due ON source_descriptions(run_after) WHERE status='pending';

-- Invalidate derived text on every removal path, including GitHub webhooks and account merges.
CREATE FUNCTION invalidate_source_description() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE source_descriptions SET status=CASE WHEN EXISTS (
    SELECT FROM profile_sources s WHERE s.owner=OLD.owner AND s.refresh_status<>'revoked'
      AND (s.summary<>'' OR s.facts<>'[]'::jsonb OR s.projects<>'[]'::jsonb)
    ) THEN 'pending' ELSE 'manual' END,description='',private_ids='{}',revision=gen_random_uuid(),attempts=0,run_after=now()
    WHERE owner=OLD.owner AND status<>'manual';
  RETURN NULL;
END $$;
CREATE TRIGGER source_description_removed AFTER DELETE ON profile_sources
  FOR EACH ROW EXECUTE FUNCTION invalidate_source_description();
CREATE TRIGGER source_description_access_changed AFTER UPDATE OF owner,refresh_status ON profile_sources
  FOR EACH ROW WHEN (OLD.owner<>NEW.owner OR (OLD.refresh_status<>NEW.refresh_status AND NEW.refresh_status='revoked'))
  EXECUTE FUNCTION invalidate_source_description();

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON source_descriptions TO beforehi_api;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='beforehi_worker') THEN
    GRANT SELECT,INSERT,UPDATE ON source_descriptions TO beforehi_worker;
  END IF;
END $$;
