-- Packs of recipes paid with Mercado Pago (src/pay.js). Expand only: the code before it never reads any of this.
-- One row per order acted on, so each is credited once and given back once. No personal data: whose card it was is not kept.
CREATE TABLE payments (
  id TEXT PRIMARY KEY,                  -- the order's, Mercado Pago's
  house_id INTEGER NOT NULL REFERENCES houses (id),
  recipes INTEGER NOT NULL,             -- credited; 0 when it was given back before it was ever credited
  reversed_at TEXT,                     -- refunded or charged back: never credited again
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE houses ADD COLUMN packs INTEGER NOT NULL DEFAULT 0 CHECK (packs >= 0); -- packs paid and not given back
