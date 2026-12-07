-- =====================================================================
-- Statements by location (Everton, 7 Dec 2026, sub-accounts phase 2).
--
-- Broken Plate (Barbican Road, Alti, Eggs And…) pays as one company today
-- and will pay by location later. An account kept by location gets:
--   * one combined statement: the company's balance, each location's
--     balance, and each location's invoices and payments under its own
--     heading (the head-office copy);
--   * a statement for one location only, which can go to that location's
--     own email address;
--   * weekly / monthly invoices raised per location, so an invoice never
--     spans two locations.
-- Off for every account until the office ticks it.
-- =====================================================================

ALTER TABLE customers ADD COLUMN IF NOT EXISTS statements_by_location boolean NOT NULL DEFAULT false;

-- Where that location's own statement goes (blank: the account's email).
ALTER TABLE customer_addresses ADD COLUMN IF NOT EXISTS statement_email text;
