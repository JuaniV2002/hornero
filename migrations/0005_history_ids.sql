-- History ids are never reused: without AUTOINCREMENT, SQLite gives a deleted newest id to the next insert,
-- so a phone holding the old id (or daily.row_id) would point at another dish. SQLite cannot add AUTOINCREMENT
-- in place: rebuild the table, keeping every row, id and column as they are.
CREATE TABLE history_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dish TEXT NOT NULL,
  quantity TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL,
  favorite INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  dish_key TEXT NOT NULL DEFAULT '',
  quantity_key TEXT NOT NULL DEFAULT '',
  recipe TEXT,
  recipe_src TEXT
);
INSERT INTO history_new (id, dish, quantity, plan, favorite, note, created_at, dish_key, quantity_key, recipe, recipe_src)
  SELECT id, dish, quantity, plan, favorite, note, created_at, dish_key, quantity_key, recipe, recipe_src FROM history;
DROP TABLE history;
ALTER TABLE history_new RENAME TO history;
CREATE INDEX history_key ON history (dish_key, quantity_key);
-- A link to a row deleted before this migration could still meet its reused id once: drop it.
UPDATE daily SET row_id = NULL WHERE row_id NOT IN (SELECT id FROM history);
