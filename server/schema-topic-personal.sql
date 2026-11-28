CREATE TABLE IF NOT EXISTS topic_personal (
  owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  topic_kind text NOT NULL CHECK (topic_kind IN ('event','meeting','person','brief','talk')),
  topic_key text NOT NULL,
  marked boolean NOT NULL DEFAULT false,
  conversation text CHECK (char_length(conversation)<=1000),
  version integer NOT NULL DEFAULT 0 CHECK (version>=0),
  PRIMARY KEY(owner,topic_kind,topic_key)
);
CREATE TABLE IF NOT EXISTS topic_notes (
  id uuid PRIMARY KEY,
  owner uuid NOT NULL,
  topic_kind text NOT NULL,
  topic_key text NOT NULL,
  text text NOT NULL CHECK (char_length(text)<=1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner,topic_kind,topic_key) REFERENCES topic_personal ON DELETE CASCADE
);
CREATE INDEX topic_notes_order ON topic_notes(owner,topic_kind,topic_key,created_at,id);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='beforehi_api') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON topic_personal,topic_notes TO beforehi_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='beforehi_worker') THEN
    GRANT SELECT,INSERT,UPDATE ON topic_personal TO beforehi_worker;
    GRANT SELECT,INSERT,UPDATE,DELETE ON topic_notes TO beforehi_worker;
  END IF;
END $$;
