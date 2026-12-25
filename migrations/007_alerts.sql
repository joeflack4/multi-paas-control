-- Alerts (issue 20): made from what nodes and the site last said. Worked out here, so that the intake, which has no table,
-- gets them made as what was sent arrives. The rules in words are in docs/alerts.md.

CREATE TABLE alerts (
  n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id text NOT NULL REFERENCES clients,
  node_id text REFERENCES nodes, -- Null for one about the client, such as a payment
  kind text NOT NULL CHECK (kind IN ('down', 'failures', 'limit', 'approval', 'payment')),
  what text NOT NULL DEFAULT '' CHECK (what IN ('', 'usd_per_day', 'usd_per_day_per_company')), -- Which limit
  level text NOT NULL CHECK (level IN ('bad', 'warning')),
  sure text NOT NULL CHECK (sure IN ('answered', 'reported', 'no_answer', 'may_wait', 'site')),
  -- Numbers and known words only, never anything that a node or a customer wrote
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object' AND octet_length(facts::text) <= 500),
  since timestamptz NOT NULL,
  known_at timestamptz NOT NULL, -- The newest word that says it's so
  opened_at timestamptz NOT NULL DEFAULT now(),
  came_back int NOT NULL DEFAULT 0,
  closed_at timestamptz,
  closed_why text CHECK (closed_why IN ('healthy', 'switched_off', 'client_paused', 'client_ended', 'fewer_failures', 'below_limit', 'new_day', 'not_waiting', 'paid', 'no_plan',
    'answered', 'heard', 'unlinked', 'deleted', 'none_unhealthy')),
  seen_at timestamptz,
  seen_by text CHECK (length(seen_by) <= 120),
  CHECK ((closed_at IS NULL) = (closed_why IS NULL))
);
-- One alert for one problem, whoever works them out, and however many do at once
CREATE UNIQUE INDEX alerts_one_open ON alerts (client_id, node_id, kind, what) NULLS NOT DISTINCT WHERE closed_at IS NULL;
CREATE INDEX ON alerts (client_id, closed_at);
CREATE INDEX ON node_events (node_id, type, happened_at);
CREATE INDEX ON node_events (node_id, received_at);
-- The app reads them and says who saw one. Only the functions below open and close them
REVOKE ALL ON alerts FROM PUBLIC;
GRANT SELECT, UPDATE (seen_at, seen_by) ON alerts TO control_app;
-- To say on an alert that a node is switched off, so it can't be checked
GRANT SELECT ON node_said_off TO control_app;

-- One at a time for each node and each client, until the transaction ends. So nobody works from what is older than another saw.
-- A table that only the owner can lock, not an advisory lock (006)
CREATE TABLE alert_turns (subject text PRIMARY KEY);

CREATE FUNCTION alert_turn(subject text) RETURNS void LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.alert_turns (subject) VALUES (alert_turn.subject) ON CONFLICT (subject) DO UPDATE SET subject = excluded.subject;
$$;

-- What isn't what it should be counts as not known: a kept answer from an older Control, or a number that makes no sense, such as
-- 1e308, which would not fit in the facts. No count or cost here is below 0 or above a million million
CREATE FUNCTION alert_num(value jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(value) = 'number' THEN CASE WHEN value::numeric BETWEEN 0 AND 1000000000000 THEN round(value::numeric, 6) END END;
$$;
CREATE FUNCTION alert_time(value text) RETURNS timestamptz LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN value::timestamptz;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;

-- What to do about one problem. `open`: it's there. `still`: not enough for a new one, and not over. `over`: a word that says it's over,
-- which counts only if it's newer than the word that said it's there. `drop`: it no longer counts, whatever is known.
-- `deleted`: what said it was deleted, so nothing that came from it is kept
CREATE FUNCTION alert_put(client text, node text, kind text, what text, verdict text, level text, sure text, facts jsonb, since timestamptz, known timestamptz, why text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_variable
DECLARE old public.alerts;
BEGIN
  SELECT a.* INTO old FROM public.alerts a
    WHERE a.client_id = client AND a.node_id IS NOT DISTINCT FROM node AND a.kind = kind AND a.what = what AND a.closed_at IS NULL;
  IF verdict = 'deleted' THEN
    DELETE FROM public.alerts a WHERE a.client_id = client AND a.node_id IS NULL AND a.kind = kind AND a.closed_at IS NOT NULL;
    UPDATE public.alerts a SET closed_at = now(), closed_why = 'deleted', level = 'warning', facts = '{}', since = now(), known_at = now(), opened_at = now() WHERE a.n = old.n;
    RETURN;
  END IF;
  IF verdict IN ('over', 'drop') THEN
    IF old.n IS NOT NULL AND (verdict = 'drop' OR known >= old.known_at) THEN
      UPDATE public.alerts a SET closed_at = now(), closed_why = why WHERE a.n = old.n;
    END IF;
    RETURN;
  END IF;
  IF old.n IS NOT NULL THEN
    -- Who saw a warning hasn't seen that it got worse
    UPDATE public.alerts a SET level = level, sure = sure, facts = facts, known_at = known,
        seen_at = CASE WHEN a.level = 'bad' OR level = 'warning' THEN a.seen_at END, seen_by = CASE WHEN a.level = 'bad' OR level = 'warning' THEN a.seen_by END
      WHERE a.n = old.n AND (a.level, a.sure, a.facts, a.known_at) IS DISTINCT FROM (level, sure, facts, known);
    RETURN;
  END IF;
  IF verdict <> 'open' THEN RETURN; END IF;
  -- One that comes back within half an hour is the same one, so that a problem that flickers makes one alert, not a stream
  -- Nobody has seen that it came back
  UPDATE public.alerts a SET closed_at = NULL, closed_why = NULL, came_back = a.came_back + 1, level = level, sure = sure, facts = facts, known_at = known, seen_at = NULL, seen_by = NULL
    WHERE a.n = (SELECT b.n FROM public.alerts b
      WHERE b.client_id = client AND b.node_id IS NOT DISTINCT FROM node AND b.kind = kind AND b.what = what AND b.closed_at > now() - interval '30 minutes'
        AND b.closed_why <> 'deleted'
        -- Yesterday's limit is another problem than today's
        AND (b.kind <> 'limit' OR b.known_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
      ORDER BY b.closed_at DESC LIMIT 1);
  IF FOUND THEN RETURN; END IF;
  INSERT INTO public.alerts (client_id, node_id, kind, what, level, sure, facts, since, known_at)
    VALUES (client, node, kind, what, level, sure, facts, since, known) ON CONFLICT DO NOTHING;
END $$;

-- Everything about one node. Asks no node: it reads the last answer and what the node reported since
CREATE FUNCTION alerts_check_node(node text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  client text; client_state text;
  snap public.node_snapshots;
  status jsonb; seen timestamptz; after timestamptz; answering boolean; is_off boolean;
  today timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  down_count int; down_at timestamptz; said_count int; unsure_count int;
  failed numeric; runs numeric; event_count int; event_first timestamptz; event_last timestamptz;
  what text; used numeric; top numeric; answered_level text; said record; level text; open_known timestamptz;
  waiting numeric; oldest timestamptz; kind text;
  heard_at timestamptz; cause text; unknown_before int;
BEGIN
  SELECT n.client_id, c.state INTO client, client_state FROM public.nodes n JOIN public.clients c ON c.id = n.client_id WHERE n.id = node;
  IF client IS NULL THEN RETURN; END IF;
  PERFORM public.alert_turn('node ' || node);
  DELETE FROM public.alerts a WHERE a.node_id = node AND a.closed_at < now() - interval '90 days';

  IF client_state = 'ended' THEN
    FOR kind, what IN SELECT a.kind, a.what FROM public.alerts a WHERE a.node_id = node AND a.closed_at IS NULL LOOP
      PERFORM public.alert_put(client, node, kind, what, 'drop', NULL, NULL, NULL, NULL, NULL, 'client_ended');
    END LOOP;
    RETURN;
  END IF;

  SELECT s.* INTO snap FROM public.node_snapshots s WHERE s.node_id = node;
  status := snap.status;
  seen := snap.seen_at;
  -- What the node said after its last answer. By its own clock, which may be behind Control's: the answer says what time it had
  after := coalesce(least(seen, public.alert_time(status->>'now')), '-infinity');
  answering := snap.problem IS NULL; -- The last try got an answer, or there was none
  -- The newest word about the connection, from Control's own question or from the node, as the intake has it
  SELECT word.off INTO is_off FROM (
    SELECT s.problem IS NOT NULL AS off, s.tried_at AS at FROM public.node_snapshots s
      WHERE s.node_id = node AND (s.problem = 'switched_off' OR (s.problem IS NULL AND s.seen_at IS NOT NULL))
    UNION ALL SELECT o.off, o.at FROM public.node_said_off o WHERE o.node_id = node
  ) word ORDER BY word.at DESC LIMIT 1;
  -- Switched off on purpose isn't down. Nothing more is known, so nothing else opens or closes
  IF coalesce(is_off, false) THEN
    PERFORM public.alert_put(client, node, 'down', '', 'drop', NULL, NULL, NULL, NULL, NULL, 'switched_off');
    RETURN;
  END IF;

  -- ---- Down: no answer, an answer that can't be used, a fault, or a service that isn't healthy

  -- An event that came after the try that got no answer: the node runs. By Control's clock
  IF snap.problem = 'unreachable' THEN
    SELECT max(e.received_at) INTO heard_at FROM public.node_events e WHERE e.node_id = node AND e.received_at > snap.tried_at;
  END IF;
  -- `unknown`: how many services weren't known while nothing else was wrong with them, so that one that is never known doesn't keep it open
  SELECT a.facts->>'cause', (a.facts->>'unknown')::int INTO cause, unknown_before FROM public.alerts a WHERE a.node_id = node AND a.kind = 'down' AND a.closed_at IS NULL;

  IF client_state = 'paused' THEN
    PERFORM public.alert_put(client, node, 'down', '', 'drop', NULL, NULL, NULL, NULL, NULL, 'client_paused');
  ELSIF snap.problem IN ('node_fault', 'wrong_pass', 'bad_answer', 'not_found') OR (snap.problem = 'unreachable' AND heard_at IS NULL) THEN
    PERFORM public.alert_put(client, node, 'down', '', 'open', 'bad', CASE WHEN snap.problem = 'unreachable' THEN 'no_answer' ELSE 'answered' END,
      jsonb_build_object('cause', CASE snap.problem WHEN 'unreachable' THEN 'no_answer' WHEN 'node_fault' THEN 'fault' ELSE snap.problem END), snap.tried_at, snap.tried_at, NULL);
  ELSE
    -- Each service as the last answer had it, unless the node has said something newer about it
    WITH said AS (
      SELECT DISTINCT ON (coalesce(e.data->>'service', '')) coalesce(e.data->>'service', '') AS name,
        CASE e.type WHEN 'service_healthy' THEN 'healthy' ELSE 'unhealthy' END AS health, e.happened_at AS at
      FROM public.node_events e WHERE e.node_id = node AND e.type IN ('service_healthy', 'service_unhealthy') AND e.happened_at > after
      ORDER BY coalesce(e.data->>'service', ''), e.happened_at DESC, e.n DESC
    ), answered AS (
      SELECT s->>'name' AS name, s->>'health' AS health
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(status->'services') = 'array' THEN status->'services' ELSE '[]' END) s
    ), now_is AS (
      SELECT coalesce(said.health, answered.health) AS health, said.at AS said_at FROM answered FULL JOIN said USING (name)
    )
    SELECT count(*) FILTER (WHERE health = 'unhealthy'), max(coalesce(said_at, seen)) FILTER (WHERE health = 'unhealthy'),
      count(said_at), count(*) FILTER (WHERE health IS DISTINCT FROM 'healthy' AND health IS DISTINCT FROM 'unhealthy')
      INTO down_count, down_at, said_count, unsure_count FROM now_is;
    IF down_count > 0 THEN
      PERFORM public.alert_put(client, node, 'down', '', 'open', 'bad', CASE WHEN down_at IS NOT DISTINCT FROM seen THEN 'answered' ELSE 'reported' END,
        jsonb_build_object('cause', 'service', 'services', down_count, 'unknown', least(unknown_before, unsure_count)), down_at, down_at, NULL);
    ELSIF heard_at IS NOT NULL AND cause = 'no_answer' THEN
      PERFORM public.alert_put(client, node, 'down', '', 'over', NULL, NULL, NULL, NULL, heard_at, 'heard');
    ELSIF (answering OR heard_at IS NOT NULL) AND unsure_count <= coalesce(unknown_before, 0) AND (status IS NOT NULL OR said_count > 0) THEN
      -- Over: nothing is unhealthy, and no more is unknown than before
      SELECT greatest(seen, heard_at, max(e.happened_at)) INTO down_at FROM public.node_events e WHERE e.node_id = node AND e.type = 'service_healthy' AND e.happened_at > after;
      PERFORM public.alert_put(client, node, 'down', '', 'over', NULL, NULL, NULL, NULL, down_at, CASE WHEN unsure_count = 0 THEN 'healthy' ELSE 'none_unhealthy' END);
    ELSIF answering AND cause IN ('service', 'unsure') THEN
      -- Not over, as not every service is known. But no service is said to be down any more
      PERFORM public.alert_put(client, node, 'down', '', 'still', 'warning', 'answered', jsonb_build_object('cause', 'unsure', 'services', unsure_count, 'unknown', unknown_before), seen, seen, NULL);
    ELSIF answering AND status IS NOT NULL THEN
      -- "No answer" or a fault: the node answers now, whatever it knows about its services
      PERFORM public.alert_put(client, node, 'down', '', 'over', NULL, NULL, NULL, NULL, seen, 'answered');
    END IF;
  END IF;

  -- ---- Many failures: at least 5 and a quarter of the runs of the last 24 hours, or 5 that the node reported in the last hour

  SELECT count(DISTINCT coalesce(e.data->>'run', e.id)), min(e.happened_at), max(e.happened_at) INTO event_count, event_first, event_last
    FROM public.node_events e WHERE e.node_id = node AND e.type = 'run_failed' AND e.happened_at > greatest(after, now() - interval '1 hour');
  failed := public.alert_num(status->'counts'->'failed_24h');
  runs := public.alert_num(status->'counts'->'runs_24h');
  IF event_count >= 5 THEN
    PERFORM public.alert_put(client, node, 'failures', '', 'open', 'bad', 'reported', jsonb_build_object('failed', event_count), event_first, event_last, NULL);
  ELSIF failed >= 5 AND failed * 4 >= runs THEN
    PERFORM public.alert_put(client, node, 'failures', '', 'open', 'bad', 'answered', jsonb_build_object('failed', failed, 'runs', runs), seen, seen, NULL);
  ELSIF answering AND (failed < 3 OR failed * 10 < runs) THEN
    PERFORM public.alert_put(client, node, 'failures', '', 'over', NULL, NULL, NULL, NULL, seen, 'fewer_failures');
  ELSIF answering AND failed IS NOT NULL THEN
    -- Fewer than opens one, but not few: an open one stays open, with what is so now
    PERFORM public.alert_put(client, node, 'failures', '', 'still', 'bad', 'answered', jsonb_build_object('failed', failed, 'runs', runs), seen, seen, NULL);
  END IF;

  -- ---- A limit of the day, near (80 %) or reached. A day is a UTC day, as at the node

  FOREACH what IN ARRAY ARRAY['usd_per_day', 'usd_per_day_per_company'] LOOP
    used := NULL; top := NULL; answered_level := NULL; level := NULL;
    -- Only the whole node's limit is in an answer
    IF what = 'usd_per_day' AND seen >= today THEN
      used := public.alert_num(status->'today'->'usd');
      top := public.alert_num(status->'today'->'usd_limit');
      answered_level := CASE WHEN used >= top THEN 'reached' WHEN used >= 0.8 * top THEN 'near' END;
    END IF;
    SELECT min(e.happened_at) AS first, bool_or(e.type = 'limit_reached') AS reached,
      (array_agg(e.happened_at ORDER BY (e.type = 'limit_reached') DESC, e.happened_at DESC, e.n DESC))[1] AS at,
      (array_agg(e.data ORDER BY (e.type = 'limit_reached') DESC, e.happened_at DESC, e.n DESC))[1] AS data
      INTO said FROM public.node_events e
      WHERE e.node_id = node AND e.type IN ('limit_near', 'limit_reached') AND e.data->>'limit' = what AND e.happened_at >= today
        AND e.happened_at > CASE WHEN what = 'usd_per_day' THEN after ELSE '-infinity' END;
    level := CASE WHEN said.reached OR answered_level = 'reached' THEN 'reached' WHEN said.at IS NOT NULL OR answered_level = 'near' THEN 'near' END;
    IF level IS NOT NULL THEN
      PERFORM public.alert_put(client, node, 'limit', what, 'open', CASE level WHEN 'reached' THEN 'bad' ELSE 'warning' END,
        CASE WHEN said.at IS NULL THEN 'answered' ELSE 'reported' END,
        jsonb_strip_nulls(jsonb_build_object('state', level,
          'used', CASE WHEN said.at IS NULL THEN used ELSE public.alert_num(said.data->'used') END,
          'limit', CASE WHEN said.at IS NULL THEN top ELSE public.alert_num(said.data->'value') END)),
        coalesce(said.first, seen), coalesce(said.at, seen), NULL);
    ELSIF answering AND answered_level IS NULL AND used < 0.8 * top THEN
      PERFORM public.alert_put(client, node, 'limit', what, 'over', NULL, NULL, NULL, NULL, seen, 'below_limit');
    ELSIF answering THEN
      -- The count of a day starts again at zero: that is known without asking. But not of a node that can't be reached
      SELECT a.known_at INTO open_known FROM public.alerts a WHERE a.node_id = node AND a.kind = 'limit' AND a.what = what AND a.closed_at IS NULL;
      IF open_known < today THEN
        PERFORM public.alert_put(client, node, 'limit', what, 'over', NULL, NULL, NULL, NULL, now(), 'new_day');
      END IF;
    END IF;
  END LOOP;

  -- ---- A run that has waited an hour or more for a person

  waiting := public.alert_num(status->'counts'->'waiting');
  oldest := public.alert_time(status->'counts'->>'oldest_waiting_at');
  -- Said by the node since its last answer, and not ended since, as far as it said. One pass over the events: a join of each
  -- waiting with each failed run would take too long for a node that sends many
  SELECT count(*), min(r.first), max(r.last) INTO event_count, event_first, event_last FROM (
    SELECT min(e.happened_at) FILTER (WHERE e.type = 'run_waiting' AND e.happened_at <= now() - interval '1 hour') AS first,
      max(e.happened_at) FILTER (WHERE e.type = 'run_waiting' AND e.happened_at <= now() - interval '1 hour') AS last,
      max(e.happened_at) FILTER (WHERE e.type = 'run_failed') AS failed
    FROM public.node_events e WHERE e.node_id = node AND e.type IN ('run_waiting', 'run_failed') AND e.happened_at > after
    GROUP BY coalesce(e.data->>'run', e.id)
  ) r WHERE r.last IS NOT NULL AND (r.failed IS NULL OR r.failed < r.last);
  IF waiting > 0 AND oldest <= now() - interval '1 hour' THEN
    -- Sure only if it had waited that long when the node answered. It may have been decided since
    PERFORM public.alert_put(client, node, 'approval', '', 'open', 'warning', CASE WHEN oldest <= after - interval '1 hour' THEN 'answered' ELSE 'may_wait' END,
      jsonb_build_object('waiting', waiting), oldest, seen, NULL);
  ELSIF event_count > 0 THEN
    -- A node sends no event when a run is decided
    PERFORM public.alert_put(client, node, 'approval', '', 'open', 'warning', 'may_wait', jsonb_build_object('waiting', event_count), event_first, event_last, NULL);
  ELSIF answering AND (waiting = 0 OR oldest > now() - interval '1 hour') THEN
    PERFORM public.alert_put(client, node, 'approval', '', 'over', NULL, NULL, NULL, NULL, seen, 'not_waiting');
  END IF;
END $$;

-- A payment that failed: the newest word about each customer of the site who became this client
CREATE FUNCTION alerts_check_client(client text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE client_state text; words record; old public.alerts; deleted boolean := false;
BEGIN
  SELECT c.state INTO client_state FROM public.clients c WHERE c.id = client;
  IF client_state IS NULL THEN RETURN; END IF;
  PERFORM public.alert_turn('client ' || client);
  DELETE FROM public.alerts a WHERE a.client_id = client AND a.node_id IS NULL AND a.closed_at < now() - interval '90 days';
  IF client_state = 'ended' THEN
    PERFORM public.alert_put(client, NULL, 'payment', '', 'drop', NULL, NULL, NULL, NULL, NULL, 'client_ended');
    RETURN;
  END IF;

  WITH newest AS (
    SELECT p.* FROM public.site_customers c CROSS JOIN LATERAL (
      SELECT said.status, said.mode, said.at FROM (
        SELECT s.contents->'payment'->>'status' AS status, s.contents->'payment'->>'mode' AS mode, s.happened_at AS at, s.n
          FROM public.site_payments s WHERE s.customer_id = c.customer_id
        UNION ALL
        SELECT r.contents->'payment'->>'status', r.contents->'payment'->>'mode', least(r.created_at, r.received_at), 0
          FROM public.site_requests r WHERE r.customer_id = c.customer_id AND r.deleted_at IS NULL AND jsonb_typeof(r.contents->'payment') = 'object'
      ) said ORDER BY said.at DESC, said.n DESC LIMIT 1
    ) p WHERE c.client_id = client
  )
  SELECT count(*) AS n, count(*) FILTER (WHERE status = 'failed') AS failed, bool_or(status = 'failed' AND mode = 'live') AS live,
    min(at) FILTER (WHERE status = 'failed') AS failed_at, max(at) FILTER (WHERE status = 'failed') AS failed_last, max(at) AS at, (array_agg(status ORDER BY at DESC))[1] AS status
    INTO words FROM newest;
  -- After a deletion, nothing of the alerts that closed before it is kept, as they may have come from what was deleted
  DELETE FROM public.alerts a WHERE a.client_id = client AND a.node_id IS NULL AND a.closed_why <> 'deleted'
    AND EXISTS (SELECT 1 FROM public.site_deletes d WHERE d.client_id = client AND d.received_at >= a.closed_at);
  SELECT a.* INTO old FROM public.alerts a WHERE a.client_id = client AND a.node_id IS NULL AND a.kind = 'payment' AND a.closed_at IS NULL;
  IF old.n IS NOT NULL THEN
    deleted := EXISTS (SELECT 1 FROM public.site_deletes d WHERE d.client_id = client AND d.received_at >= old.opened_at);
  END IF;
  IF words.failed > 0 THEN
    PERFORM public.alert_put(client, NULL, 'payment', '', 'open', CASE WHEN words.live THEN 'bad' ELSE 'warning' END, 'site',
      jsonb_build_object('real', words.live), words.failed_at, words.failed_last, NULL);
    -- Since when may have come from what was deleted
    IF deleted THEN UPDATE public.alerts a SET since = words.failed_at, opened_at = now() WHERE a.n = old.n; END IF;
  ELSIF old.n IS NULL THEN
    RETURN;
  -- The word that said it failed isn't here any more: the site had it deleted, or its customer is another client's now.
  -- Looked at first: another customer's payment doesn't make this one work again
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.site_customers c JOIN public.site_payments s USING (customer_id)
      WHERE c.client_id = client AND s.happened_at = old.known_at AND s.contents->'payment'->>'status' = 'failed'
    UNION ALL SELECT 1 FROM public.site_customers c JOIN public.site_requests r USING (customer_id)
      WHERE c.client_id = client AND r.deleted_at IS NULL AND least(r.created_at, r.received_at) = old.known_at AND r.contents->'payment'->>'status' = 'failed'
  ) THEN
    PERFORM public.alert_put(client, NULL, 'payment', '', CASE WHEN deleted THEN 'deleted' ELSE 'drop' END, NULL, NULL, NULL, NULL, NULL, CASE WHEN NOT deleted THEN 'unlinked' END);
  ELSIF words.at >= old.known_at THEN
    PERFORM public.alert_put(client, NULL, 'payment', '', 'over', NULL, NULL, NULL, NULL, words.at,
      CASE WHEN words.status IN ('paid', 'trial') THEN 'paid' ELSE 'no_plan' END);
  END IF;
END $$;

-- ---- Checks that never undo what was being stored. A turn that somebody holds is waited for only shortly, and whatever is left
-- out is worked out at the next look. `query_canceled` isn't among `others`

CREATE FUNCTION alerts_try_node(node text) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
BEGIN
  PERFORM public.alerts_check_node(node);
EXCEPTION WHEN query_canceled OR others THEN RAISE WARNING 'alerts: a node could not be checked (%)', SQLSTATE;
END $$;
CREATE FUNCTION alerts_try_client(client text) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp SET lock_timeout = '2s' AS $$
BEGIN
  PERFORM public.alerts_check_client(client);
EXCEPTION WHEN query_canceled OR others THEN RAISE WARNING 'alerts: a client could not be checked (%)', SQLSTATE;
END $$;

-- ---- As what was sent arrives

CREATE FUNCTION alerts_of_customer() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM public.alerts_try_client(c.client_id) FROM public.site_customers c WHERE c.customer_id = NEW.customer_id;
  RETURN NULL;
END $$;
-- A customer that is linked to another client: both are looked at, always in the same order
CREATE FUNCTION alerts_of_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE one text;
BEGIN
  FOR one IN SELECT DISTINCT x FROM unnest(ARRAY[NEW.client_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.client_id END]) x WHERE x IS NOT NULL ORDER BY x LOOP
    PERFORM public.alerts_try_client(one);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER alerts_of_payment AFTER INSERT ON site_payments FOR EACH ROW EXECUTE FUNCTION alerts_of_customer();
CREATE TRIGGER alerts_of_request AFTER INSERT ON site_requests FOR EACH ROW EXECUTE FUNCTION alerts_of_customer();
CREATE TRIGGER alerts_of_link AFTER INSERT OR UPDATE ON site_customers FOR EACH ROW EXECUTE FUNCTION alerts_of_link();
-- Triggers run in the order of their names: this one after the one that deletes (005)
-- A deletion has written its line in the record by now, and whoever marks an alert as seen or links a customer may hold what this
-- needs while waiting for the record. So it gives way long before the database would call it a deadlock and fail one of the two
CREATE FUNCTION alerts_of_delete() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp SET lock_timeout = '200ms' AS $$
DECLARE one text;
BEGIN
  FOR one IN SELECT c.client_id FROM public.site_customers c WHERE c.customer_id = NEW.customer_id LOOP
    BEGIN
      PERFORM public.alerts_check_client(one);
    EXCEPTION WHEN query_canceled OR others THEN RAISE WARNING 'alerts: a client could not be checked (%)', SQLSTATE;
    END;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER site_delete_then_alerts AFTER INSERT ON site_deletes FOR EACH ROW EXECUTE FUNCTION alerts_of_delete();

-- As in 006, and at the end the node's alerts are worked out, in the same step
CREATE OR REPLACE FUNCTION intake_events(node text, kid text, events jsonb, OUT taken int, OUT refused int)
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
    PERFORM public.alerts_try_node(node);
  END IF;
END $$;

REVOKE ALL ON FUNCTION alert_turn, alert_num, alert_time, alert_put, alerts_check_node, alerts_check_client, alerts_try_node, alerts_try_client,
  alerts_of_customer, alerts_of_link, alerts_of_delete FROM PUBLIC;
GRANT EXECUTE ON FUNCTION alerts_check_node, alerts_check_client TO control_app;
