-- A run that failed keeps its claim with failed_at (ms): no new model call for that day until a cooldown passes.
ALTER TABLE daily ADD COLUMN failed_at INTEGER;
