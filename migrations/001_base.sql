-- The owner user runs this. The app runs as control_app, which gets only what it needs.
-- control_app has no password here: outside development, give it one by hand (docs in .env.example).
DO $$ BEGIN
  CREATE ROLE control_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO control_app;

CREATE TABLE people (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  role text NOT NULL CHECK (role IN ('viewer', 'helper', 'owner')),
  may_read_text boolean NOT NULL DEFAULT false,
  may_decide boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);
GRANT SELECT, INSERT ON people TO control_app;

CREATE TABLE passkeys (
  id text PRIMARY KEY, -- The credential id, base64url
  person_id text NOT NULL REFERENCES people,
  public_key bytea NOT NULL,
  counter bigint NOT NULL,
  transports text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX ON passkeys (person_id);
GRANT SELECT, INSERT, UPDATE (counter, last_used_at) ON passkeys TO control_app;

-- One-time links from the command line. person_id is null for the first owner. The app can use one up, and can't make one.
CREATE TABLE links (
  token_hash text PRIMARY KEY,
  person_id text REFERENCES people,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
GRANT SELECT, UPDATE (used_at) ON links TO control_app;

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  person_id text NOT NULL REFERENCES people,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  passkey_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON sessions (person_id);
GRANT SELECT, INSERT, DELETE, UPDATE (last_used_at, passkey_at) ON sessions TO control_app;

-- bound_to: the hash of the link or the session it was made for, or '' for sign-in
CREATE TABLE challenges (
  challenge text PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('register', 'login', 'again')),
  bound_to text NOT NULL,
  person_id text,
  person_name text,
  expires_at timestamptz NOT NULL
);
GRANT SELECT, INSERT, DELETE ON challenges TO control_app;

CREATE TABLE clients (
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE nodes (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  client_id text NOT NULL REFERENCES clients,
  label text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('production', 'test')),
  base_url text NOT NULL,
  region text,
  database text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Control's half of each node's key pair. `secret` is encrypted with a key that isn't in this database.
CREATE TABLE node_keys (
  node_id text NOT NULL REFERENCES nodes,
  kid text NOT NULL,
  public_key text NOT NULL,
  secret bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  PRIMARY KEY (node_id, kid)
);
GRANT SELECT ON clients, nodes, node_keys TO control_app;

CREATE TABLE node_snapshots (
  node_id text PRIMARY KEY REFERENCES nodes,
  status jsonb,
  seen_at timestamptz,
  tried_at timestamptz,
  problem text, -- Why the last try failed, as a code
  switched_off_since timestamptz
);
GRANT SELECT, INSERT, UPDATE ON node_snapshots TO control_app;

CREATE TABLE actions (
  id text PRIMARY KEY,
  person_id text NOT NULL REFERENCES people,
  node_id text NOT NULL REFERENCES nodes,
  request jsonb NOT NULL,
  shown jsonb NOT NULL, -- What the person saw
  expected jsonb, -- The node's state that it was based on, sent along
  risky boolean NOT NULL,
  loosens boolean NOT NULL,
  state text NOT NULL DEFAULT 'shown' CHECK (state IN ('shown', 'running', 'done', 'refused', 'failed', 'unsure')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  reason text,
  confirmed_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX ON actions (confirmed_at) WHERE state = 'running';
GRANT SELECT, INSERT, UPDATE (state, reason, confirmed_at, finished_at) ON actions TO control_app;

-- The record. The app can add a line, and the database fills in the number, the time and the hashes.
CREATE TABLE record (
  n bigint PRIMARY KEY,
  at timestamptz NOT NULL,
  person_id text,
  person text NOT NULL,
  kind text NOT NULL,
  node_id text,
  node_label text,
  client_id text,
  action_id text,
  what text NOT NULL,
  reason text,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'started', 'refused', 'failed', 'unsure')),
  before_hash text NOT NULL,
  hash text NOT NULL
);
CREATE INDEX ON record (node_id, n);
CREATE INDEX ON record (client_id, n);

CREATE FUNCTION record_add() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE last record;
BEGIN
  -- One at a time, until this transaction ends. So nobody can build on the same line
  PERFORM pg_advisory_xact_lock(4300, 1);
  SELECT r.n, r.hash INTO last FROM public.record r ORDER BY r.n DESC LIMIT 1;
  NEW.n := coalesce(last.n, 0) + 1;
  NEW.before_hash := coalesce(last.hash, repeat('0', 64));
  NEW.at := date_trunc('milliseconds', clock_timestamp());
  -- src/server/record.ts works out the same hash on its own. Change both, or neither
  NEW.hash := encode(sha256(convert_to(jsonb_build_array(
    NEW.before_hash, NEW.n, to_char(NEW.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), NEW.person_id, NEW.person, NEW.kind,
    NEW.node_id, NEW.node_label, NEW.client_id, NEW.action_id, NEW.what, NEW.reason, NEW.outcome
  )::text, 'UTF8')), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER record_add BEFORE INSERT ON record FOR EACH ROW EXECUTE FUNCTION record_add();

CREATE FUNCTION record_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'The record can only be added to'; END $$;
CREATE TRIGGER record_keep BEFORE UPDATE OR DELETE OR TRUNCATE ON record FOR EACH STATEMENT EXECUTE FUNCTION record_refuse();
GRANT SELECT, INSERT ON record TO control_app;
