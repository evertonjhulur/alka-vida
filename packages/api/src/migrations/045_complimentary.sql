-- =====================================================================
-- Complimentary water (Everton, 24 Nov 2026).
--
-- Until now an FOC customer was charged and then discounted 100%. Now:
--
--  * An allowance on the customer's account (set by an administrator):
--    so many cases/bottles of a product, or so much J$ value, per calendar
--    week (Mon-Sun) or calendar month. Unused allowance lapses.
--  * Order lines within the allowance are free automatically. Anything over
--    it is charged at the customer's normal price, and whoever enters the
--    order is told.
--  * Free water outside an allowance (samples, events, donations, goodwill)
--    is a "one-off": it needs a reason, and from office staff it waits for
--    an administrator under Needs a decision. Until approved it is charged.
--  * A free line is NOT a sale: it is priced at nothing. What it would have
--    cost the customer is kept beside it (value_per_*), for the
--    Complimentary report.
--
-- Kool FM (water for airtime) stays a real sale, settled by a non-cash
-- "Advertising offset" payment that is not money collected.
-- =====================================================================

CREATE TABLE complimentary_allowances (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   uuid NOT NULL REFERENCES customers(id),
  -- Units: so many of one product (cases, or bottles of the 5 gallon).
  -- Value: so many J$ of anything they buy, at their own price before GCT.
  basis         text NOT NULL CHECK (basis IN ('Units','Value')),
  product_id    uuid REFERENCES products(id),
  quantity      integer CHECK (quantity IS NULL OR quantity > 0),
  value_cents   bigint CHECK (value_cents IS NULL OR value_cents > 0),
  period        text NOT NULL CHECK (period IN ('Week','Month')),
  reason        text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  created_by_id uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((basis = 'Units' AND product_id IS NOT NULL AND quantity IS NOT NULL)
      OR (basis = 'Value' AND value_cents IS NOT NULL))
);
CREATE INDEX complimentary_allowances_customer_idx ON complimentary_allowances(customer_id) WHERE active;

ALTER TABLE order_line_items
  -- Free on this order (approved): priced at nothing.
  ADD COLUMN complimentary boolean NOT NULL DEFAULT false,
  -- Asked to be free by office staff, waiting for an administrator: still
  -- priced in full until approved.
  ADD COLUMN comp_pending boolean NOT NULL DEFAULT false,
  -- 'Allowance' (within the customer's allowance) or 'OneOff'.
  ADD COLUMN comp_kind text CHECK (comp_kind IN ('Allowance','OneOff')),
  ADD COLUMN allowance_id uuid REFERENCES complimentary_allowances(id),
  -- What it would have cost the customer (their price before GCT).
  ADD COLUMN value_per_case_cents bigint,
  ADD COLUMN value_per_bottle_cents bigint;
CREATE INDEX order_line_items_allowance_idx ON order_line_items(allowance_id) WHERE allowance_id IS NOT NULL;

ALTER TABLE customer_orders
  -- Why the one-off free water (shown to the approver and on the report).
  ADD COLUMN comp_reason text;

ALTER TABLE invoice_line_items
  ADD COLUMN complimentary boolean NOT NULL DEFAULT false,
  ADD COLUMN comp_kind text,
  ADD COLUMN comp_reason text,
  ADD COLUMN value_per_case_cents bigint,
  ADD COLUMN value_per_bottle_cents bigint;

ALTER TABLE approval_requests DROP CONSTRAINT approval_requests_request_type_check;
ALTER TABLE approval_requests ADD CONSTRAINT approval_requests_request_type_check
  CHECK (request_type IN ('Discount','CreditNote','StopCorrection','SameDayOrder','PaymentChange',
                          'SpecialDayOrder','Complimentary'));

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check
  CHECK (method IN ('Cash','Card','Bank Transfer','Cheque','Other','Advertising offset'));
