-- =====================================================================
-- "Show on the website" per product (Everton, 2 Dec 2026): "we also sell to
-- a small group of ppl 5 gallon purified water ... I also dont want it on
-- the website." Until now the website listed every active Alka Vida water
-- product. A product with this off is still sold by the office and on the
-- customer portal; ticking it later puts it on the website.
-- Every product so far stays on (the default).
-- =====================================================================

ALTER TABLE products ADD COLUMN on_website boolean NOT NULL DEFAULT true;
