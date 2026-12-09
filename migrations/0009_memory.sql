-- Memoria de la cocina: one row, the short lines every new plan reads. The daily summary writes its lines; theirs are pinned.
CREATE TABLE memory (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  lines TEXT NOT NULL DEFAULT '[]',   -- JSON [{text, mine}] in display order; mine: they wrote or corrected it
  dropped TEXT NOT NULL DEFAULT '[]', -- JSON [text]: lines they deleted or corrected away; the summary never writes them again
  source TEXT,                        -- SHA-256 of the history the last summary read; the same history is not asked again
  updated_at TEXT,                    -- ISO, when the daily summary last wrote; their saves leave it
  rev INTEGER NOT NULL DEFAULT 0      -- every write is conditional on it: a save and the summary never overwrite each other
);
INSERT INTO memory (id) VALUES (1);
