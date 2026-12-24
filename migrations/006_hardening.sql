-- What the break-in test found (issue 32). Both users keep only what they need, and what strangers send can't fill the disk.
-- A function can be used only by whoever it's granted to, also one that a later file adds
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
DO $$ BEGIN EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database()); END $$;

-- ---- Keys: a key is made now, and ended once. Only the end can change

CREATE FUNCTION key_times() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
    NEW.retired_at := NULL;
    RETURN NEW;
  END IF;
  IF to_jsonb(NEW) - 'retired_at' <> to_jsonb(OLD) - 'retired_at' THEN RAISE EXCEPTION 'A key can only be ended'; END IF;
  IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS NULL THEN RAISE EXCEPTION 'A key that was ended stays ended'; END IF;
  NEW.retired_at := coalesce(OLD.retired_at, CASE WHEN NEW.retired_at IS NOT NULL THEN now() END);
  RETURN NEW;
END $$;
CREATE TRIGGER key_times BEFORE INSERT OR UPDATE ON node_keys FOR EACH ROW EXECUTE FUNCTION key_times();
CREATE TRIGGER key_times BEFORE INSERT OR UPDATE ON node_event_keys FOR EACH ROW EXECUTE FUNCTION key_times();
CREATE TRIGGER key_times BEFORE INSERT OR UPDATE ON site_keys FOR EACH ROW EXECUTE FUNCTION key_times();

-- The newest key signs. So the app may give a node its first one, and a new one only comes from the owner's user
CREATE FUNCTION node_key_first() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_user = 'control_app' AND EXISTS (SELECT 1 FROM public.node_keys k WHERE k.node_id = NEW.node_id) THEN RAISE EXCEPTION 'This node has a key already'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER node_key_first BEFORE INSERT ON node_keys FOR EACH ROW EXECUTE FUNCTION node_key_first();

REVOKE INSERT ON node_keys, node_event_keys, site_keys FROM control_app;
GRANT INSERT (node_id, kid, public_key, secret) ON node_keys TO control_app;
GRANT INSERT (node_id, kid, public_key) ON node_event_keys TO control_app;
GRANT INSERT (kid, public_key) ON site_keys TO control_app;

-- ---- Locks. Any database user can take an advisory lock, so none is used: whoever holds one could stop everybody

CREATE TABLE record_turn (); -- Never holds anything. Nobody but the owner can lock it
CREATE OR REPLACE FUNCTION record_add() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE last record;
BEGIN
  -- One at a time, until this transaction ends. So nobody can build on the same line
  LOCK TABLE public.record_turn IN EXCLUSIVE MODE;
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
REVOKE ALL ON FUNCTION record_add, record_refuse FROM PUBLIC;

-- One confirm at a time for each person, until the transaction ends
CREATE FUNCTION person_turn(who text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT 1 FROM public.people p WHERE p.id = who FOR NO KEY UPDATE;
$$;

-- As in 004, but with a table lock: two setup links can't both make a first owner
CREATE OR REPLACE FUNCTION use_link(token text, new_id text, new_name text, key_id text, key_public bytea, key_counter bigint, key_transports text[])
RETURNS TABLE (id text, name text, recovered boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE link public.links;
BEGIN
  LOCK TABLE public.links IN SHARE ROW EXCLUSIVE MODE;
  UPDATE public.links l SET used_at = now()
    WHERE l.token_hash = encode(sha256(convert_to(use_link.token, 'UTF8')), 'hex') AND l.used_at IS NULL AND l.expires_at > now()
      AND CASE WHEN l.person_id IS NULL THEN NOT EXISTS (SELECT 1 FROM public.people)
          ELSE EXISTS (SELECT 1 FROM public.people p WHERE p.id = l.person_id AND p.disabled_at IS NULL) END
    RETURNING l.* INTO link;
  IF NOT FOUND THEN RETURN; END IF;

  IF link.person_id IS NULL THEN
    INSERT INTO public.people (id, name, role, may_read_text, may_decide) VALUES (use_link.new_id, use_link.new_name, 'owner', true, true);
  ELSE
    -- A recovery: the old passkeys end, and whoever was signed in as this person has to sign in again
    UPDATE public.passkeys k SET revoked_at = now() WHERE k.person_id = link.person_id AND k.revoked_at IS NULL;
    DELETE FROM public.sessions s WHERE s.person_id = link.person_id;
  END IF;
  INSERT INTO public.passkeys (id, person_id, public_key, counter, transports)
    VALUES (use_link.key_id, coalesce(link.person_id, use_link.new_id), use_link.key_public, use_link.key_counter, use_link.key_transports);
  RETURN QUERY SELECT p.id, p.name, link.person_id IS NOT NULL FROM public.people p WHERE p.id = coalesce(link.person_id, use_link.new_id);
END $$;

-- ---- Limits on what is kept. The numbers are in src/server/caps.ts: `migrate` writes them here each time

CREATE TABLE caps (name text PRIMARY KEY, value int NOT NULL CHECK (value > 0));
CREATE FUNCTION cap(what text) RETURNS int LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE found int;
BEGIN
  SELECT c.value INTO STRICT found FROM public.caps c WHERE c.name = what; -- An error if it isn't there, never "no limit"
  RETURN found;
END $$;

-- How many each key brought in, by the day (UTC)
CREATE TABLE intake_days (day date NOT NULL, who text NOT NULL, what text NOT NULL, n int NOT NULL, PRIMARY KEY (day, who, what));
-- Above a limit, the whole step is taken back. The app answers 429 for CT429, and 401 for CT401
CREATE FUNCTION intake_count(who text, what text, many int) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE total int;
BEGIN
  INSERT INTO public.intake_days AS d (day, who, what, n) VALUES ((now() AT TIME ZONE 'UTC')::date, intake_count.who, intake_count.what, intake_count.many)
    ON CONFLICT (day, who, what) DO UPDATE SET n = d.n + intake_count.many RETURNING d.n INTO total;
  IF total > public.cap(intake_count.what) THEN RAISE EXCEPTION 'Too much for one day' USING ERRCODE = 'CT429'; END IF;
END $$;

-- ---- What the site and the nodes send

-- When the customer asked, by the site's clock. A real time, so that no list has to read one out of a text
ALTER TABLE site_requests ADD COLUMN created_at timestamptz;
CREATE FUNCTION time_or_null(words text) RETURNS timestamptz LANGUAGE plpgsql AS $$ BEGIN RETURN words::timestamptz; EXCEPTION WHEN others THEN RETURN NULL; END $$;
-- One that makes no sense stays empty
UPDATE site_requests r SET created_at = t.at FROM (SELECT request_id, time_or_null(contents->>'created_at') AS at FROM site_requests) t
  WHERE t.request_id = r.request_id AND t.at >= '2000-01-01Z' AND t.at < '2101-01-01Z';
DROP FUNCTION time_or_null;
CREATE INDEX ON site_requests (received_at DESC, request_id DESC);
CREATE INDEX ON site_deletes (delete_id) WHERE seen_at IS NULL;

-- The last thing each node said about its connection. Its events are deleted after a time, and this isn't
CREATE TABLE node_said_off (node_id text PRIMARY KEY REFERENCES nodes, off boolean NOT NULL, at timestamptz NOT NULL);
INSERT INTO node_said_off SELECT DISTINCT ON (node_id) node_id, coalesce(data->>'mode' = 'off', false), received_at
  FROM node_events WHERE type = 'connection_changed' ORDER BY node_id, received_at DESC, n DESC;
CREATE INDEX ON node_events (node_id, n);
CREATE INDEX ON node_events (received_at);

-- The app checks all of this too. Here once more, for whoever gets past it. Not for the rows that are there
ALTER TABLE node_events
  ADD CHECK (id ~ '^[0-9a-f]{32}$') NOT VALID,
  ADD CHECK (type IN ('started', 'run_failed', 'run_waiting', 'limit_near', 'limit_reached', 'service_unhealthy', 'service_healthy', 'connection_changed', 'changed')) NOT VALID,
  ADD CHECK (type <> 'connection_changed' OR coalesce(data->>'mode' IN ('full', 'read', 'off'), false)) NOT VALID,
  ADD CHECK (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 65536) NOT VALID,
  ADD CHECK (at >= '2000-01-01Z' AND at < '2101-01-01Z') NOT VALID;
ALTER TABLE site_requests
  ADD CHECK (octet_length(contents::text) <= 65536) NOT VALID, ADD CHECK (length(customer_id) <= 120) NOT VALID,
  ADD CHECK (created_at >= '2000-01-01Z' AND created_at < '2101-01-01Z') NOT VALID;
ALTER TABLE site_payments
  ADD CHECK (octet_length(contents::text) <= 65536) NOT VALID, ADD CHECK (length(customer_id) <= 120) NOT VALID,
  ADD CHECK (at >= '2000-01-01Z' AND at < '2101-01-01Z') NOT VALID;

-- From here on control_intake has no table at all. Each function does one thing, and checks what it can
DROP VIEW intake_nodes;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM control_intake;

-- One key, if the sender names it. There is no list
CREATE FUNCTION intake_site_key(kid text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT k.public_key FROM public.site_keys k WHERE k.kid = intake_site_key.kid AND k.retired_at IS NULL;
$$;
CREATE FUNCTION intake_node_key(node text, kid text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT k.public_key FROM public.node_event_keys k WHERE k.node_id = node AND k.kid = intake_node_key.kid AND k.retired_at IS NULL;
$$;

-- True the first time, false for a pass that was used before. Used ones go when they have ended for sure
CREATE FUNCTION intake_pass(iss text, jti text, ends_at timestamptz) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF length(intake_pass.iss) > 120 OR intake_pass.jti !~ '^[0-9a-f]{32}$' THEN RETURN false; END IF;
  DELETE FROM public.intake_passes WHERE ctid = ANY (ARRAY(SELECT p.ctid FROM public.intake_passes p WHERE p.ends_at < now() - interval '10 minutes' LIMIT 1000 FOR UPDATE SKIP LOCKED));
  INSERT INTO public.intake_passes (iss, jti, ends_at) VALUES (intake_pass.iss, intake_pass.jti, least(intake_pass.ends_at, now() + interval '10 minutes')) ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;

-- Only while the key holds, also if it was ended a moment ago
CREATE FUNCTION intake_site_check(kid text) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.site_keys k WHERE k.kid = intake_site_check.kid AND k.retired_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such key' USING ERRCODE = 'CT401'; END IF;
END $$;

-- These four answer: new, same (sent before), different (sent before with other contents), unknown (no such customer)
CREATE FUNCTION intake_request(kid text, id text, customer text, kind text, contents jsonb, sha text, created timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE old text;
BEGIN
  PERFORM public.intake_site_check(kid);
  INSERT INTO public.site_requests (request_id, customer_id, kind, contents, contents_sha256, created_at)
    VALUES (id, customer, intake_request.kind, intake_request.contents, sha, created) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT r.contents_sha256 INTO old FROM public.site_requests r WHERE r.request_id = id;
    RETURN CASE WHEN old = sha THEN 'same' ELSE 'different' END;
  END IF;
  IF (SELECT count(*) FROM public.site_requests r WHERE r.customer_id = customer) > public.cap('requests_of_a_customer') THEN
    RAISE EXCEPTION 'Too many requests of one customer' USING ERRCODE = 'CT429';
  END IF;
  PERFORM public.intake_count('site ' || kid, 'requests_a_day', 1);
  RETURN 'new';
END $$;

CREATE FUNCTION intake_state(id text) RETURNS TABLE (request_id text, state text, updated_at timestamptz, message text, node_url text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.request_id, r.state, r.updated_at, r.message, r.node_url FROM public.site_requests r WHERE r.request_id = id AND r.deleted_at IS NULL;
$$;

CREATE FUNCTION intake_payment(kid text, id text, customer text, contents jsonb, sha text, at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE old text;
BEGIN
  PERFORM public.intake_site_check(kid);
  SELECT p.contents_sha256 INTO old FROM public.site_payments p WHERE p.event_id = id;
  IF FOUND THEN RETURN CASE WHEN old = sha THEN 'same' ELSE 'different' END; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.site_requests r WHERE r.customer_id = customer) THEN RETURN 'unknown'; END IF;
  INSERT INTO public.site_payments (event_id, customer_id, contents, contents_sha256, at)
    VALUES (id, customer, intake_payment.contents, sha, intake_payment.at) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN -- The same one, at the same moment
    SELECT p.contents_sha256 INTO old FROM public.site_payments p WHERE p.event_id = id;
    RETURN CASE WHEN old = sha THEN 'same' ELSE 'different' END;
  END IF;
  IF (SELECT count(*) FROM public.site_payments p WHERE p.customer_id = customer) > public.cap('payments_of_a_customer') THEN
    RAISE EXCEPTION 'Too many payments of one customer' USING ERRCODE = 'CT429';
  END IF;
  PERFORM public.intake_count('site ' || kid, 'payments_a_day', 1);
  RETURN 'new';
END $$;

-- The trigger of 005 deletes, in the same step. Whoever has only this function has to know the customer's id, and can do it so many times a day
CREATE FUNCTION intake_delete(kid text, id text, customer text, request text, sha text, at timestamptz) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE old text;
BEGIN
  PERFORM public.intake_site_check(kid);
  INSERT INTO public.site_deletes (delete_id, contents_sha256, customer_id, request_id, at) VALUES (id, sha, customer, request, intake_delete.at) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT d.contents_sha256 INTO old FROM public.site_deletes d WHERE d.delete_id = id;
    RETURN CASE WHEN old = sha THEN 'same' ELSE 'different' END;
  END IF;
  PERFORM public.intake_count('site ' || kid, 'deletes_a_day', 1);
  RETURN 'new';
END $$;

-- Of one node: what is too old, and the oldest above the number that is kept. By when they came, as a node's clock may be wrong
CREATE FUNCTION node_events_trim(node text) RETURNS void LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM public.node_events e WHERE e.node_id = node AND (e.received_at < now() - make_interval(days => public.cap('days_of_events'))
    OR e.n <= (SELECT o.n FROM public.node_events o WHERE o.node_id = node ORDER BY o.n DESC OFFSET public.cap('events_of_a_node') LIMIT 1));
$$;

-- Keeps each event once. With the connection off, only word of the connection itself is taken: the latest word counts,
-- from Control's own question or from the node. By Control's clock
CREATE FUNCTION intake_events(node text, kid text, events jsonb, OUT taken int, OUT refused int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE event record; is_off boolean;
BEGIN
  taken := 0; refused := 0;
  -- One batch of a node at a time, and only while the key holds
  PERFORM 1 FROM public.node_event_keys k WHERE k.node_id = node AND k.kid = intake_events.kid AND k.retired_at IS NULL FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such key' USING ERRCODE = 'CT401'; END IF;
  IF jsonb_array_length(events) > 100 THEN RAISE EXCEPTION 'Too many events' USING ERRCODE = 'CT429'; END IF;
  SELECT word.off INTO is_off FROM (
    SELECT s.problem IS NOT NULL AS off, s.tried_at AS at FROM public.node_snapshots s
      WHERE s.node_id = node AND (s.problem = 'switched_off' OR (s.problem IS NULL AND s.seen_at IS NOT NULL))
    UNION ALL SELECT o.off, o.at FROM public.node_said_off o WHERE o.node_id = node
  ) word ORDER BY word.at DESC LIMIT 1;
  is_off := coalesce(is_off, false);

  FOR event IN SELECT e->>'id' AS id, e->>'type' AS type, e->'data' AS data, (e->>'at')::timestamptz AS at FROM jsonb_array_elements(events) WITH ORDINALITY AS list(e, place) ORDER BY place LOOP
    IF is_off AND event.type <> 'connection_changed' THEN refused := refused + 1; CONTINUE; END IF;
    INSERT INTO public.node_events (node_id, id, type, data, at) VALUES (node, event.id, event.type, event.data, event.at) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN CONTINUE; END IF;
    taken := taken + 1;
    IF event.type = 'connection_changed' THEN
      is_off := event.data->>'mode' = 'off';
      INSERT INTO public.node_said_off AS o (node_id, off, at) VALUES (node, is_off, now()) ON CONFLICT (node_id) DO UPDATE SET off = excluded.off, at = excluded.at;
    END IF;
  END LOOP;
  IF taken > 0 THEN
    PERFORM public.intake_count(format('node %s %s', node, kid), 'events_a_day', taken);
    PERFORM public.node_events_trim(node);
  END IF;
END $$;

-- Once a day, for the app: what is too old goes, also of nodes that say nothing more
CREATE FUNCTION intake_clean() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.intake_passes p WHERE p.ends_at < now() - interval '10 minutes';
  DELETE FROM public.intake_days d WHERE d.day < now() - interval '7 days';
  PERFORM public.node_events_trim(n.id) FROM public.nodes n;
END $$;
REVOKE ALL ON intake_passes FROM control_app;

GRANT EXECUTE ON FUNCTION person_turn, intake_clean TO control_app;
GRANT EXECUTE ON FUNCTION intake_site_key, intake_node_key, intake_pass, intake_request, intake_state, intake_payment, intake_delete, intake_events TO control_intake;
