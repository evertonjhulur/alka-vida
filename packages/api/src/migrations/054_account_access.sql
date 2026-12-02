-- =====================================================================
-- Sub-accounts, phase 1 (Everton, 2 Dec 2026): several people on one
-- customer account, and one person on several accounts.
--
-- One row per person (login) per account they can open. The level says what
-- they may do there:
--   Full   - orders, invoices, statements, payments, profile;
--   Orders - place orders and see order history; no money matters.
-- is_main marks the main contact: the login in customers.user_id, which
-- stays as it was (invitations, Forgot password and Google sign-in all set
-- it), kept in step here by a trigger. On a company account the main contact
-- may add colleagues; the office may add people to any account.
-- Removing someone keeps the row (removed_at), and their past orders stay on
-- the account.
-- =====================================================================

CREATE TABLE account_access (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level        text NOT NULL DEFAULT 'Full' CHECK (level IN ('Full', 'Orders')),
  is_main      boolean NOT NULL DEFAULT false,
  added_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at     timestamptz NOT NULL DEFAULT now(),
  removed_at   timestamptz,
  removed_by   uuid REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX account_access_live ON account_access (customer_id, user_id) WHERE removed_at IS NULL;
CREATE INDEX account_access_user ON account_access (user_id) WHERE removed_at IS NULL;

-- Everyone who can sign in today keeps exactly what they have.
INSERT INTO account_access (customer_id, user_id, level, is_main, added_at)
SELECT id, user_id, 'Full', true, COALESCE(signed_up_at, created_at, now())
FROM customers WHERE user_id IS NOT NULL;

-- customers.user_id stays the main contact's login: whenever it changes, the
-- access rows follow.
CREATE FUNCTION account_access_follow_main() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.user_id IS NOT NULL AND OLD.user_id IS DISTINCT FROM NEW.user_id THEN
    UPDATE account_access SET removed_at = now()
     WHERE customer_id = NEW.id AND user_id = OLD.user_id AND is_main AND removed_at IS NULL;
  END IF;
  IF NEW.user_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.user_id IS DISTINCT FROM NEW.user_id) THEN
    UPDATE account_access SET is_main = false
     WHERE customer_id = NEW.id AND is_main AND removed_at IS NULL AND user_id <> NEW.user_id;
    UPDATE account_access SET is_main = true, level = 'Full'
     WHERE customer_id = NEW.id AND user_id = NEW.user_id AND removed_at IS NULL;
    IF NOT FOUND THEN
      INSERT INTO account_access (customer_id, user_id, level, is_main) VALUES (NEW.id, NEW.user_id, 'Full', true);
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER customers_user_id_access
  AFTER INSERT OR UPDATE OF user_id ON customers
  FOR EACH ROW EXECUTE FUNCTION account_access_follow_main();
