-- Every row belongs to a house: phones of one house share recipes, memory, settings, avisos and one timer.
-- Expand only: the code before this migration keeps working on the migrated database. It writes rows for house 1 (the
-- default), and keeps its own daily, memory and settings tables, copied here and dropped by a later migration.
CREATE TABLE houses (
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- from 1; 0 is never a house (house_daily)
  personal INTEGER NOT NULL DEFAULT 0,  -- 1: its own idea of the day and the daily memory summary; 0: the idea all the others share
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO houses (id, personal) VALUES (1, 1);

ALTER TABLE history ADD COLUMN house_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX history_house_key ON history (house_id, dish_key, quantity_key);
CREATE INDEX history_house_created ON history (house_id, created_at);

-- The endpoint stays the key: a phone is in one house, and moves when it subscribes from another.
ALTER TABLE push_subs ADD COLUMN house_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX push_subs_house ON push_subs (house_id);

-- The tables whose key meant "the house": same columns, keyed per house. No default house: a write that forgets it fails.
-- house_id 0 holds the idea the houses that are not personal share. Such a house's own row has no data, only its link and push mark.
CREATE TABLE house_daily (
  house_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  data TEXT,
  row_id INTEGER,
  claimed_at INTEGER NOT NULL,
  failed_at INTEGER,
  pushed_at INTEGER,
  PRIMARY KEY (house_id, day)
);
INSERT INTO house_daily (house_id, day, data, row_id, claimed_at, failed_at, pushed_at)
  SELECT 1, day, data, row_id, claimed_at, failed_at, pushed_at FROM daily;

CREATE TABLE house_settings (
  house_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (house_id, name)
);
INSERT INTO house_settings (house_id, name, value) SELECT 1, name, value FROM settings;

-- A house with no row yet has an empty memory.
CREATE TABLE house_memory (
  house_id INTEGER PRIMARY KEY,
  lines TEXT NOT NULL DEFAULT '[]',
  dropped TEXT NOT NULL DEFAULT '[]',
  source TEXT,
  updated_at TEXT,
  rev INTEGER NOT NULL DEFAULT 0
);
INSERT INTO house_memory (house_id, lines, dropped, source, updated_at, rev)
  SELECT 1, lines, dropped, source, updated_at, rev FROM memory;
