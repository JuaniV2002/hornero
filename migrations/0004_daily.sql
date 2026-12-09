-- Idea of the day and "Ideas para ahora" (docs/design-features.md 6 to 8): one row per day, made by one model call.
CREATE TABLE daily (
  day TEXT PRIMARY KEY,         -- Argentine date (YYYY-MM-DD) of the 6:00 that opens the day
  data TEXT,                    -- JSON { idea: { dish, plan, recipe, recipe_src }, slots }; NULL while a run asks the model
  row_id INTEGER,               -- Cuaderno row of the idea: picked from Recetas, or once saved
  claimed_at INTEGER NOT NULL   -- ms; a claim with no data this old is from a run that died
);
