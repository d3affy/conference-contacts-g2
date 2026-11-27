CREATE TABLE IF NOT EXISTS topic_threads (
  owner uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
  topic_kind text NOT NULL CHECK (topic_kind IN ('event','meeting','person','brief')),
  topic_key text NOT NULL,
  thread_id uuid NOT NULL UNIQUE REFERENCES threads ON DELETE CASCADE,
  context jsonb NOT NULL,
  overview_job_id uuid REFERENCES work_jobs ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner,topic_kind,topic_key)
);
