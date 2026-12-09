-- Unicode-safe cache keys: SQLite lower() only folds ASCII ("Ñoquis" != "ñoquis"), so the Worker
-- stores keys normalized in JS. Existing rows get lower() as a best-effort backfill.
ALTER TABLE history ADD COLUMN dish_key TEXT NOT NULL DEFAULT '';
ALTER TABLE history ADD COLUMN quantity_key TEXT NOT NULL DEFAULT '';
UPDATE history SET dish_key = lower(dish), quantity_key = lower(quantity);
CREATE INDEX history_key ON history (dish_key, quantity_key);
