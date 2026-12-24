-- What the first security look found.

-- A lost passkey can be shut out. Only the owner user can do that, and nobody can take it back
ALTER TABLE passkeys ADD COLUMN revoked_at timestamptz;

-- The app can't make a person or a passkey by itself, and can't open a used link again
REVOKE INSERT ON people, passkeys FROM control_app;
REVOKE UPDATE (used_at) ON links FROM control_app;

-- The only way in for a new passkey: a link from the command line that is unused and hasn't ended. It's used up in the same statement.
-- It takes the token, not its hash: the app's user can read the hashes. No row back means that the link is no good.
CREATE FUNCTION use_link(token text, new_id text, new_name text, key_id text, key_public bytea, key_counter bigint, key_transports text[])
RETURNS TABLE (id text, name text, recovered boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE link public.links;
BEGIN
  PERFORM pg_advisory_xact_lock(4300, 2); -- Two setup links can't both make a first owner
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
REVOKE ALL ON FUNCTION use_link FROM PUBLIC;
GRANT EXECUTE ON FUNCTION use_link TO control_app;

-- A passkey that is asked again is for one thing, such as "action:<id>", and counts once. sessions.passkey_at isn't read any more
ALTER TABLE challenges ADD COLUMN about text;
CREATE TABLE passkey_uses (
  session_hash text NOT NULL REFERENCES sessions ON DELETE CASCADE,
  about text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_hash, about)
);
GRANT SELECT, INSERT, DELETE, UPDATE (at) ON passkey_uses TO control_app;
REVOKE UPDATE (passkey_at) ON sessions FROM control_app;

-- For the brake: what did this person confirm in the last minutes?
CREATE INDEX ON actions (person_id, confirmed_at);
