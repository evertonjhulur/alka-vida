-- =====================================================================
-- A voided invoice owes nothing (Everton, 3 Dec 2026, CSRA Jamaica).
-- OB-15674 and OB-14472 were voided on 1 Dec but the ledger still showed
-- their full amount as their balance, so the customer's Take a payment form
-- listed them as owed and money could be put against them. The ledger's
-- balance for a Cancelled invoice is now 0; everything else is unchanged.
-- =====================================================================

CREATE OR REPLACE VIEW invoice_ledger AS
SELECT
  i.id                AS invoice_id,
  i.customer_id,
  i.invoice_number,
  i.invoice_date,
  i.due_date,
  i.grand_total_cents,
  i.is_credit_note,
  i.lifecycle,
  COALESCE(p.paid_cents, 0) AS amount_paid_cents,
  -- A voided invoice owes nothing (3 Dec 2026).
  CASE WHEN i.lifecycle = 'Cancelled' THEN 0
       ELSE i.grand_total_cents - COALESCE(p.paid_cents, 0) END AS balance_cents,
  CASE
    WHEN i.lifecycle = 'Cancelled' THEN 'Cancelled'
    WHEN i.is_credit_note          THEN 'Credit Note'
    WHEN COALESCE(p.paid_cents, 0) >= i.grand_total_cents THEN 'Paid'
    WHEN COALESCE(p.paid_cents, 0) > 0 THEN 'Partial'
    WHEN i.due_date IS NOT NULL AND i.due_date < business_today() THEN 'Overdue'
    WHEN i.lifecycle = 'Sent' THEN 'Sent'
    ELSE 'Open'
  END AS status,
  c.name AS customer_name
FROM invoices i
JOIN customers c ON c.id = i.customer_id
LEFT JOIN (
  SELECT invoice_id, SUM(amount_cents) AS paid_cents
  FROM (
    SELECT invoice_id, amount_cents
    FROM payments
    WHERE status = 'Confirmed' AND invoice_id IS NOT NULL
    UNION ALL
    -- Credit applied TO an invoice settles it like a payment would ...
    SELECT a.invoice_id, a.amount_cents
    FROM credit_applications a
    JOIN invoices cn ON cn.id = a.credit_note_id AND cn.lifecycle <> 'Cancelled'
    JOIN invoices inv ON inv.id = a.invoice_id AND inv.lifecycle <> 'Cancelled'
    UNION ALL
    -- ... and uses up that much of the credit note.
    SELECT a.credit_note_id, -a.amount_cents
    FROM credit_applications a
    JOIN invoices cn ON cn.id = a.credit_note_id AND cn.lifecycle <> 'Cancelled'
    JOIN invoices inv ON inv.id = a.invoice_id AND inv.lifecycle <> 'Cancelled'
  ) settled
  GROUP BY invoice_id
) p ON p.invoice_id = i.id;
