-- A run writing a row's recipe holds it with recipe_claimed_at (ms): another ask for the row waits for it instead of paying again.
ALTER TABLE history ADD COLUMN recipe_claimed_at INTEGER;
