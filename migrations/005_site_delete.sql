-- Site contract 1.3: the site says what to delete. What stays of a request is its id and its state, so that the id can't come back as something new.
ALTER TABLE site_requests ALTER COLUMN contents DROP NOT NULL, ALTER COLUMN customer_id DROP NOT NULL, ADD COLUMN deleted_at timestamptz,
  ADD CHECK ((contents IS NULL) = (deleted_at IS NOT NULL));
GRANT SELECT (deleted_at) ON site_requests TO control_intake;

-- Asking is all that the intake can do. The database does the rest, in the same step (below)
CREATE TABLE site_deletes (
  delete_id text PRIMARY KEY CHECK (delete_id ~ '^[0-9a-f]{32}$'),
  contents_sha256 text NOT NULL,
  customer_id text, -- Emptied at once
  request_id text, -- Null: everything of the customer
  at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  client_id text REFERENCES clients, -- The customer had become this client, so somebody has to know
  seen_at timestamptz
);
CREATE INDEX ON site_deletes (received_at) WHERE client_id IS NOT NULL AND seen_at IS NULL;
GRANT INSERT (delete_id, contents_sha256, customer_id, request_id, at), SELECT (delete_id, contents_sha256) ON site_deletes TO control_intake;
GRANT SELECT, UPDATE (seen_at) ON site_deletes TO control_app;

-- The app's user no longer deletes these by itself
REVOKE DELETE ON site_requests, site_payments FROM control_app;

-- One request, or with `one` null everything. Of a customer who is a client, the link to the client stays, and nothing else
CREATE FUNCTION site_forget(who text, one text, OUT requests int, OUT payments int, OUT client text) LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE public.site_requests r SET contents = NULL, contents_sha256 = '', message = '', node_url = NULL, updated_at = now(), deleted_at = now()
    WHERE r.customer_id = who AND r.deleted_at IS NULL AND (one IS NULL OR r.request_id = one);
  GET DIAGNOSTICS requests = ROW_COUNT;
  -- After the update: somebody may just have made this customer a client, and that holds the row
  SELECT c.client_id INTO client FROM public.site_customers c WHERE c.customer_id = who;
  payments := 0;
  IF one IS NOT NULL THEN RETURN; END IF;
  DELETE FROM public.site_payments p WHERE p.customer_id = who;
  GET DIAGNOSTICS payments = ROW_COUNT;
  IF client IS NULL THEN UPDATE public.site_requests r SET customer_id = NULL WHERE r.customer_id = who; END IF;
END $$;
REVOKE ALL ON FUNCTION site_forget FROM PUBLIC;

-- After the insert, so that a repeat, which inserts nothing, does nothing
CREATE FUNCTION site_delete_do() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE done record;
BEGIN
  SELECT * INTO done FROM public.site_forget(NEW.customer_id, NEW.request_id);
  UPDATE public.site_deletes d SET customer_id = NULL, client_id = CASE WHEN done.requests + done.payments > 0 THEN done.client END WHERE d.delete_id = NEW.delete_id;
  IF done.requests + done.payments > 0 THEN
    INSERT INTO public.record (person, kind, client_id, what, outcome) VALUES ('Public site', 'site.deleted', done.client,
      CASE WHEN NEW.request_id IS NOT NULL THEN 'Deleted what came with request ' || NEW.request_id
        ELSE format('Deleted everything that the site sent about a customer. Requests: %s, payments: %s', done.requests, done.payments) END, 'ok');
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION site_delete_do FROM PUBLIC;
CREATE TRIGGER site_delete_do AFTER INSERT ON site_deletes FOR EACH ROW EXECUTE FUNCTION site_delete_do();

-- When the site last sent anything about a customer
CREATE VIEW site_last_sent AS
SELECT customer_id, max(at) AS at FROM (
  SELECT customer_id, greatest(received_at, deleted_at) AS at FROM site_requests WHERE customer_id IS NOT NULL
  UNION ALL SELECT customer_id, received_at FROM site_payments
) sent GROUP BY customer_id;
GRANT SELECT ON site_last_sent TO control_app;

-- The safety net, for what the site never asks to delete. Returns how many customers
CREATE FUNCTION site_forget_old() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE old text; n int := 0;
BEGIN
  FOR old IN SELECT s.customer_id FROM public.site_last_sent s
    WHERE s.at < now() - interval '27 months' AND NOT EXISTS (SELECT 1 FROM public.site_customers c WHERE c.customer_id = s.customer_id) LOOP
    PERFORM public.site_forget(old, NULL);
    n := n + 1;
  END LOOP;
  IF n > 0 THEN
    INSERT INTO public.record (person, kind, what, outcome) VALUES ('Control', 'site.deleted', format('Deleted what the site sent about customers it said nothing about for 27 months. Customers: %s', n), 'ok');
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION site_forget_old FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_forget_old TO control_app;
