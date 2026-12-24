-- Clients and their people, notes and problems (issue 17), calls (18) and the call view (44).
-- Every new column of clients has a default or may be empty, so that (id, name) is still enough to add one.
ALTER TABLE clients
  ADD COLUMN plan text NOT NULL DEFAULT '',
  ADD COLUMN state text NOT NULL DEFAULT 'trial' CHECK (state IN ('trial', 'active', 'paused', 'ended')),
  ADD COLUMN time_zone text, -- An IANA name, such as Europe/Dublin
  ADD COLUMN app_url text, -- The client's own app
  ADD COLUMN dashboard_url text; -- Their node's own dashboard
GRANT INSERT, UPDATE (name, plan, state, time_zone, app_url, dashboard_url) ON clients TO control_app;

CREATE TABLE contacts (
  id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES clients,
  name text NOT NULL,
  role text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  reach text NOT NULL DEFAULT '', -- How they like to be reached
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON contacts (client_id);
GRANT SELECT, INSERT, DELETE, UPDATE (name, role, email, phone, reach) ON contacts TO control_app;

CREATE TABLE notes (
  id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES clients,
  body text NOT NULL,
  person text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  changed_at timestamptz
);
CREATE INDEX ON notes (client_id);
GRANT SELECT, INSERT, DELETE, UPDATE (body, person, changed_at) ON notes TO control_app;

CREATE TABLE problems (
  id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES clients,
  node_id text REFERENCES nodes,
  title text NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'waiting', 'solved')),
  since timestamptz NOT NULL DEFAULT now(),
  solved_at timestamptz
);
CREATE INDEX ON problems (client_id);
GRANT SELECT, INSERT, UPDATE (node_id, title, state, solved_at) ON problems TO control_app;

-- What was done during a call is the person's lines of the record for this client, between from_n and to_n.
CREATE TABLE calls (
  id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES clients,
  node_id text REFERENCES nodes,
  person_id text NOT NULL REFERENCES people,
  person text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  notes text NOT NULL DEFAULT '',
  outcome text,
  left_to_do text NOT NULL DEFAULT '',
  from_n bigint NOT NULL DEFAULT 0,
  to_n bigint
);
CREATE UNIQUE INDEX calls_one_at_a_time ON calls (person_id) WHERE ended_at IS NULL;
CREATE INDEX ON calls (client_id, started_at);
GRANT SELECT, INSERT, UPDATE (ended_at, notes, outcome, left_to_do, from_n, to_n) ON calls TO control_app;

-- While set, the server gives this session nothing of any other client (src/server/call-view.ts)
ALTER TABLE sessions ADD COLUMN call_view_client_id text REFERENCES clients;
GRANT UPDATE (call_view_client_id) ON sessions TO control_app;
