CREATE TABLE chat_preferences (
  owner uuid PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
  about text NOT NULL DEFAULT '' CHECK (char_length(about)<=320),
  goal text NOT NULL DEFAULT '' CHECK (char_length(goal)<=320),
  runtime text NOT NULL DEFAULT 'default' CHECK (runtime IN ('default','responses','codex'))
);
CREATE INDEX work_jobs_chat_thread ON work_jobs(owner,(input->>'thread_id'),created_at DESC,id DESC)
  WHERE kind='brief' AND input ? 'chat';
CREATE INDEX turns_by_brief ON turns(brief_id,created_at DESC);
