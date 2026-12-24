-- What strangers can reach: requests from the public site, events from nodes. And setups, which follow from requests.
-- The routes under /intake run as control_intake. It can add to its own tables and look up keys, and nothing else.
DO $$ BEGIN
  CREATE ROLE control_intake LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;
GRANT USAGE ON SCHEMA public TO control_intake;

-- Public halves only
CREATE TABLE site_keys (
  kid text PRIMARY KEY CHECK (kid ~ '^[A-Za-z0-9_.-]{1,64}$'),
  public_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
CREATE TABLE node_event_keys (
  node_id text NOT NULL REFERENCES nodes,
  kid text NOT NULL CHECK (kid ~ '^[A-Za-z0-9_.-]{1,64}$'),
  public_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  PRIMARY KEY (node_id, kid)
);
CREATE INDEX ON node_event_keys (kid);
GRANT SELECT ON site_keys, node_event_keys TO control_intake;
GRANT SELECT, INSERT, UPDATE (retired_at) ON site_keys, node_event_keys TO control_app;

-- Each pass works once. A row can go when its pass has ended
CREATE TABLE intake_passes (
  iss text NOT NULL,
  jti text NOT NULL,
  ends_at timestamptz NOT NULL,
  PRIMARY KEY (iss, jti)
);
CREATE INDEX ON intake_passes (ends_at);
GRANT INSERT ON intake_passes TO control_intake;
GRANT SELECT, DELETE ON intake_passes TO control_app;

-- `contents` is what the site sent, after the schema. Its words were typed by a stranger.
CREATE TABLE site_requests (
  request_id text PRIMARY KEY CHECK (request_id ~ '^[0-9a-f]{32}$'),
  customer_id text NOT NULL,
  kind text NOT NULL,
  contents jsonb NOT NULL,
  contents_sha256 text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  -- The rest is what the site can read back
  state text NOT NULL DEFAULT 'received' CHECK (state IN ('received', 'in_review', 'needs_customer', 'setting_up', 'ready', 'declined', 'cancelled')),
  message text NOT NULL DEFAULT 'We got your request, and will look at it soon.' CHECK (length(message) <= 500),
  node_url text CHECK (node_url IS NULL OR (state = 'ready' AND node_url LIKE 'https://%')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON site_requests (customer_id);
CREATE INDEX ON site_requests (received_at);
GRANT INSERT (request_id, customer_id, kind, contents, contents_sha256),
  SELECT (request_id, customer_id, contents_sha256, state, message, node_url, updated_at) ON site_requests TO control_intake;
GRANT SELECT, DELETE, UPDATE (state, message, node_url, updated_at) ON site_requests TO control_app;

-- `happened_at`: a sender whose clock is ahead can't speak for the future
CREATE TABLE site_payments (
  n bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id text PRIMARY KEY CHECK (event_id ~ '^[0-9a-f]{32}$'),
  customer_id text NOT NULL,
  contents jsonb NOT NULL,
  contents_sha256 text NOT NULL,
  at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  happened_at timestamptz NOT NULL GENERATED ALWAYS AS (least(at, received_at)) STORED
);
CREATE INDEX ON site_payments (customer_id, happened_at, n);
GRANT INSERT (event_id, customer_id, contents, contents_sha256, at), SELECT (event_id, contents_sha256) ON site_payments TO control_intake;
GRANT SELECT, DELETE ON site_payments TO control_app;

-- Which client a customer of the site became. Their later requests and payments follow.
CREATE TABLE site_customers (
  customer_id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES clients,
  linked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON site_customers (client_id);
GRANT SELECT, INSERT, UPDATE (client_id, linked_at) ON site_customers TO control_app;

CREATE TABLE node_events (
  n bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  node_id text NOT NULL REFERENCES nodes,
  id text NOT NULL,
  type text NOT NULL,
  data jsonb NOT NULL,
  at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  happened_at timestamptz NOT NULL GENERATED ALWAYS AS (least(at, received_at)) STORED,
  PRIMARY KEY (node_id, id)
);
CREATE INDEX ON node_events (node_id, happened_at, n);
GRANT INSERT (node_id, id, type, data, at) ON node_events TO control_intake;
GRANT SELECT ON node_events TO control_app;

-- All that the intake may know about a node: did the client switch the connection off? The latest word counts,
-- from Control's own question or from the node. By Control's clock, as a node's may be wrong.
CREATE VIEW intake_nodes WITH (security_barrier) AS
SELECT nodes.id AS node_id, coalesce((
  SELECT word.off FROM (
    (SELECT s.problem IS NOT NULL AS off, s.tried_at AS at FROM node_snapshots s
      WHERE s.node_id = nodes.id AND (s.problem = 'switched_off' OR (s.problem IS NULL AND s.seen_at IS NOT NULL)))
    UNION ALL
    (SELECT e.data->>'mode' = 'off', e.received_at FROM node_events e
      WHERE e.node_id = nodes.id AND e.type = 'connection_changed' ORDER BY e.received_at DESC, e.n DESC LIMIT 1)
  ) word ORDER BY word.at DESC LIMIT 1), false) AS off
FROM nodes;
GRANT SELECT ON intake_nodes TO control_intake;

CREATE TABLE setups (
  id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES clients,
  request_id text UNIQUE REFERENCES site_requests ON DELETE SET NULL,
  node_id text UNIQUE REFERENCES nodes,
  connection text NOT NULL CHECK (connection IN ('full', 'read', 'off')), -- What was agreed with the client
  database text NOT NULL CHECK (database IN ('neon', 'cloudsql')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL,
  finished_at timestamptz
);
-- What each step is, and what it waits for, is in src/server/setup-steps.ts
CREATE TABLE setup_steps (
  setup_id text NOT NULL REFERENCES setups,
  step text NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'skipped')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  done_at timestamptz,
  done_by text,
  PRIMARY KEY (setup_id, step)
);
GRANT SELECT, INSERT, UPDATE (node_id, connection, database, finished_at) ON setups TO control_app;
GRANT SELECT, INSERT, UPDATE (state, note, done_at, done_by) ON setup_steps TO control_app;

-- The app makes clients, nodes and their keys now. A node and a key only through the two steps.
GRANT INSERT (id, name) ON clients TO control_app;
-- Still only the owner's user can change where a node is, or a key.
GRANT INSERT ON nodes TO control_app;
GRANT INSERT ON node_keys TO control_app;
-- An action that makes a node, or that is about the site, has no node yet
ALTER TABLE actions ALTER COLUMN node_id DROP NOT NULL;
