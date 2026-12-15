-- How much AI each house can use (src/index.js `refuseCall`, `suggest`). Expand only: the code before it never reads these columns.
-- A personal house (the household) is never refused, whatever these say.
ALTER TABLE houses ADD COLUMN recipes_left INTEGER NOT NULL DEFAULT 2 CHECK (recipes_left >= 0); -- recipes the assistant can still make for it: 2 free
ALTER TABLE houses ADD COLUMN calls_day TEXT;                          -- day (dayOf) that `calls` counts
ALTER TABLE houses ADD COLUMN calls INTEGER NOT NULL DEFAULT 0;        -- model requests charged to it that day, failed ones too
