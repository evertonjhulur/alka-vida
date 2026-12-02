-- =====================================================================
-- Existing customers who sign up again (Everton, 2 Dec 2026).
--
-- Sharon Beckford, Atai Tenn and Yanik Redway were invited at their Yahoo
-- address, pressed "Continue with Google" with a Gmail address the app did
-- not know, and were given a second, empty account. Now a sign-up whose
-- phone is on exactly one existing customer with an email is not made:
-- a link goes to the email on file instead, and opening it puts the new
-- login (Google or email-and-password) on the existing account.
--
-- One row per link sent. The token is kept only as a hash.
-- =====================================================================

CREATE TABLE account_link_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     text NOT NULL UNIQUE,
  customer_id    uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  -- The login to put on the account: the address they signed up with, and
  -- either Google's id for them or the password they chose (hashed).
  email          text NOT NULL,
  name           text NOT NULL,
  google_sub     text,
  password_hash  text,
  sent_to        text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz
);

CREATE INDEX account_link_requests_customer ON account_link_requests (customer_id, created_at DESC);
