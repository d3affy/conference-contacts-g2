CREATE TABLE github_private_oauth (
  owner uuid PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
  github_id bigint NOT NULL,
  login text NOT NULL,
  credential text NOT NULL
);
CREATE TABLE github_private_repos (
  source_id uuid PRIMARY KEY REFERENCES profile_sources ON DELETE CASCADE,
  installation_id bigint NOT NULL,
  repo_id bigint NOT NULL
);
CREATE INDEX github_repo_installation ON github_private_repos(installation_id,repo_id);
CREATE INDEX github_private_due ON profile_sources(next_refresh_at) WHERE provider='github_private';
DO $$ BEGIN
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_api') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON github_private_oauth,github_private_repos TO beforehi_api;
  END IF;
  IF EXISTS(SELECT FROM pg_roles WHERE rolname='beforehi_worker') THEN
    GRANT SELECT,UPDATE ON github_private_oauth TO beforehi_worker;
    GRANT SELECT ON github_private_repos TO beforehi_worker;
  END IF;
END $$;
