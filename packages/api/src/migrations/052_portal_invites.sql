-- =====================================================================
-- Inviting existing customers to their accounts online (Everton, 30 Nov
-- 2026: "Alka Vida makes it even easier! Online Ordering is here!!").
--
-- One row per invitation the office schedules. The app sends it at send_at
-- (checked every minute), making the customer's login if they have none and
-- a personal set-password link that lasts 14 days. The row keeps what
-- happened, so the office can see who was invited, when, and who is in.
-- =====================================================================

CREATE TABLE portal_invites (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  send_at       timestamptz NOT NULL,
  sent_at       timestamptz,
  sent_to       text,
  expires_at    timestamptz,
  failed        text,
  cancelled_at  timestamptz,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX portal_invites_due ON portal_invites (send_at)
  WHERE sent_at IS NULL AND cancelled_at IS NULL AND failed IS NULL;
CREATE INDEX portal_invites_customer ON portal_invites (customer_id, created_at DESC);
